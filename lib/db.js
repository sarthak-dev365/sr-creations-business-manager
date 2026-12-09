'use strict';

// Data access layer. One module, two possible backends (see lib/sql.js):
// a local SQLite file, or Postgres for the hosted build. Every function here
// is async; call sites await them. The SQL is written in SQLite's dialect and
// translated for Postgres by the driver.
//
// Money is integer paise everywhere. Timestamps are IST wall-clock strings
// ('YYYY-MM-DD HH:MM:SS'), which sort and compare correctly as text in both
// databases and keep the app's "everything is IST" rule intact.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const U = require('./util');
const sql = require('./sql');

const db = {
  prepare: (statement) => sql.prepare(statement),
  exec: (statement) => sql.exec(statement),
};

const DATA_DIR = sql.DATA_DIR;
const DB_PATH = sql.DB_PATH;
const UPLOAD_DIR = DATA_DIR ? path.join(DATA_DIR, 'uploads') : null;
if (UPLOAD_DIR) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const SCHEMA_FILE = sql.kind === 'postgres' ? 'schema.pg.sql' : 'schema.sqlite.sql';
const SCHEMA_VERSION = 1;

/* ---------------------------------------------------------------- settings */

const DEFAULT_SETTINGS = {
  company_name: 'SR Creations',
  company_tagline: 'Presentation design studio',
  company_email: '',
  company_phone: '',
  company_address: '',
  company_gstin: '',
  company_website: '',
  invoice_notes: 'Thank you for your business. Please quote the invoice number with your payment.',
  invoice_terms: 'Payment due within 7 days of the invoice date.',
  default_gst_rate: '0',
  upi_id: '',
  upi_payee_name: 'SR Creations',
  invoice_prefix: 'INV',
  receipt_prefix: 'RCPT',
  client_prefix: 'SRC-CL',
  order_prefix: 'SRC-ORD',
};

// Settings are read all over the HTML templates, so they are cached in memory
// and served synchronously. The cache is filled at boot and kept current by
// setSetting(), which is the only writer.
const settingsCache = new Map();

function getSetting(key, fallback = null) {
  if (settingsCache.has(key)) {
    const value = settingsCache.get(key);
    if (value !== null && value !== undefined) return value;
  }
  return key in DEFAULT_SETTINGS ? DEFAULT_SETTINGS[key] : fallback;
}

function allSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const [key, value] of settingsCache) out[key] = value;
  return out;
}

async function setSetting(key, value) {
  const text = value === null || value === undefined ? '' : String(value);
  await db
    .prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, text);
  settingsCache.set(key, text);
}

async function refreshSettings() {
  const rows = await db.prepare('SELECT key, value FROM settings').all();
  settingsCache.clear();
  for (const row of rows) settingsCache.set(row.key, row.value);
}

/* -------------------------------------------------------------------- boot */

const ready = (async () => {
  const ddl = fs.readFileSync(path.join(__dirname, SCHEMA_FILE), 'utf8');
  await db.exec(ddl);
  await db
    .prepare('INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES(?, ?)')
    .run(SCHEMA_VERSION, U.istStamp());
  await refreshSettings();
  return { backend: sql.kind, schemaVersion: SCHEMA_VERSION };
})();

/* ---------------------------------------------------------------- counters */

// Postgres will not accept the unqualified column in the SET clause of an
// upsert (it is ambiguous), and SQLite will not accept a qualified one. Same
// statement, two spellings.
const NEXT_SEQ_SQL =
  sql.kind === 'postgres'
    ? 'INSERT INTO counters(key, value) VALUES(?, 1) ON CONFLICT(key) DO UPDATE SET value = counters.value + 1 RETURNING value'
    : 'INSERT INTO counters(key, value) VALUES(?, 1) ON CONFLICT(key) DO UPDATE SET value = value + 1 RETURNING value';

async function nextSeq(key) {
  const row = await db.prepare(NEXT_SEQ_SQL).get(key);
  return Number(row.value);
}

async function nextClientCode() {
  const n = await nextSeq('client');
  return `${getSetting('client_prefix')}-${String(n).padStart(4, '0')}`;
}

async function nextOrderCode(dateStr) {
  const year = String(dateStr || U.istDate()).slice(0, 4);
  const n = await nextSeq(`order:${year}`);
  return `${getSetting('order_prefix')}-${year}-${String(n).padStart(4, '0')}`;
}

async function nextInvoiceNumber(dateStr) {
  const year = String(dateStr || U.istDate()).slice(0, 4);
  const n = await nextSeq(`invoice:${year}`);
  return `${getSetting('invoice_prefix')}-${year}-${String(n).padStart(4, '0')}`;
}

async function nextReceiptNumber(dateStr) {
  const year = String(dateStr || U.istDate()).slice(0, 4);
  const n = await nextSeq(`receipt:${year}`);
  return `${getSetting('receipt_prefix')}-${year}-${String(n).padStart(4, '0')}`;
}

/* ----------------------------------------------------------------- helpers */

function tx(fn) {
  return sql.tx(fn);
}

async function logActivity({
  adminId = null,
  actor = 'system',
  action,
  entity = null,
  entityId = null,
  detail = null,
  ip = null,
}) {
  await db
    .prepare(
      `INSERT INTO activity_log(ts, admin_id, actor, action, entity, entity_id, detail, ip)
       VALUES(?,?,?,?,?,?,?,?)`
    )
    .run(U.istStamp(), adminId, actor, action, entity, entityId === null ? null : String(entityId), detail, ip);
}

/* -------------------------------------------------------------- aggregates */

/** Money in / out / due for one order. */
async function orderMoney(orderId) {
  const paidRow = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN kind='payment' AND status='success' THEN amount_paise ELSE 0 END),0) AS paid,
         COALESCE(SUM(CASE WHEN kind='refund'  AND status='success' THEN amount_paise ELSE 0 END),0) AS refunded
       FROM payments WHERE order_id = ?`
    )
    .get(orderId);
  const order = await db.prepare('SELECT total_paise, discount_paise, gst_rate FROM orders WHERE id = ?').get(orderId);
  const invoice = await db.prepare('SELECT total_paise FROM invoices WHERE order_id = ?').get(orderId);
  const total = invoice ? Number(invoice.total_paise) : Number(order ? order.total_paise : 0);
  const paid = Number(paidRow.paid) - Number(paidRow.refunded);
  return { total, paid, refunded: Number(paidRow.refunded), due: total - paid };
}

async function clientMoney(clientId) {
  const invoiceRow = await db
    .prepare('SELECT COALESCE(SUM(total_paise),0) AS t FROM invoices WHERE client_id = ?')
    .get(clientId);
  const paidRow = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind='payment' AND status='success' THEN amount_paise ELSE 0 END),0)
            - COALESCE(SUM(CASE WHEN kind='refund' AND status='success' THEN amount_paise ELSE 0 END),0) AS p
       FROM payments WHERE client_id = ?`
    )
    .get(clientId);
  const total = Number(invoiceRow.t);
  const paid = Number(paidRow.p);
  return { total, paid, due: total - paid };
}

async function totalsForRange(fromDate, toDate) {
  const from = `${fromDate} 00:00:00`;
  const to = `${toDate} 23:59:59`;
  const incomeRow = await db
    .prepare(
      `SELECT COALESCE(SUM(amount_paise),0) AS s FROM payments
       WHERE kind='payment' AND status='success' AND paid_at BETWEEN ? AND ?`
    )
    .get(from, to);
  const refundRow = await db
    .prepare(
      `SELECT COALESCE(SUM(amount_paise),0) AS s FROM payments
       WHERE kind='refund' AND status='success' AND paid_at BETWEEN ? AND ?`
    )
    .get(from, to);
  const expenseRow = await db
    .prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses WHERE spent_at BETWEEN ? AND ?')
    .get(from, to);
  const income = Number(incomeRow.s);
  const refunds = Number(refundRow.s);
  const expenses = Number(expenseRow.s);
  return { income, refunds, expenses, net: income - refunds - expenses };
}

async function dashboardStats() {
  const today = U.istDate();
  const month = U.istMonth();
  const year = String(U.istYear());
  const revenueRow = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
       FROM payments WHERE status='success'`
    )
    .get();
  const invoicedRow = await db.prepare('SELECT COALESCE(SUM(total_paise),0) AS s FROM invoices').get();
  const refundedRow = await db
    .prepare("SELECT COALESCE(SUM(amount_paise),0) AS s FROM payments WHERE kind='refund' AND status='success'")
    .get();
  const expensesRow = await db.prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses').get();
  const clientsRow = await db.prepare('SELECT COUNT(*) AS c FROM clients').get();
  const ordersRow = await db.prepare('SELECT COUNT(*) AS c FROM orders').get();
  const completedRow = await db
    .prepare("SELECT COUNT(*) AS c FROM orders WHERE status IN ('Completed','Delivered')")
    .get();
  const openRow = await db
    .prepare("SELECT COUNT(*) AS c FROM orders WHERE status NOT IN ('Completed','Delivered','Cancelled')")
    .get();
  const todayRow = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
       FROM payments WHERE status='success' AND paid_at LIKE ?`
    )
    .get(`${today}%`);
  const monthRow = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
       FROM payments WHERE status='success' AND paid_at LIKE ?`
    )
    .get(`${month}%`);
  const yearRow = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
       FROM payments WHERE status='success' AND paid_at LIKE ?`
    )
    .get(`${year}%`);
  const monthExpensesRow = await db
    .prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses WHERE spent_at LIKE ?')
    .get(`${month}%`);

  const revenueAll = Number(revenueRow.s);
  const invoiced = Number(invoicedRow.s);
  const expenses = Number(expensesRow.s);
  return {
    revenueAll,
    invoiced,
    refunded: Number(refundedRow.s),
    expenses,
    netProfit: revenueAll - expenses,
    pending: Math.max(invoiced - revenueAll, 0),
    clients: Number(clientsRow.c),
    orders: Number(ordersRow.c),
    completed: Number(completedRow.c),
    openOrders: Number(openRow.c),
    todayRevenue: Number(todayRow.s),
    monthRevenue: Number(monthRow.s),
    yearRevenue: Number(yearRow.s),
    monthExpenses: Number(monthExpensesRow.s),
  };
}

/** last N months of income / expense / net, oldest first */
async function monthlySeries(months = 12) {
  const out = [];
  const now = new Date();
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 30.44 * 86400000);
    const key = U.istMonth(d);
    const incRow = await db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
         FROM payments WHERE status='success' AND paid_at LIKE ?`
      )
      .get(`${key}%`);
    const expRow = await db
      .prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses WHERE spent_at LIKE ?')
      .get(`${key}%`);
    const inc = Number(incRow.s);
    const exp = Number(expRow.s);
    out.push({ month: key, income: inc, expenses: exp, net: inc - exp });
  }
  // de-duplicate months that the 30.44-day walk may repeat
  const seen = new Map();
  for (const row of out) seen.set(row.month, row);
  return [...seen.values()];
}

async function leadSourceReport() {
  const rows = await db
    .prepare(
      `SELECT c.lead_source AS source,
              COUNT(DISTINCT c.id) AS clients,
              COUNT(DISTINCT o.id) AS orders,
              COALESCE(SUM(CASE WHEN p.kind='payment' AND p.status='success' THEN p.amount_paise ELSE 0 END),0) AS revenue
       FROM clients c
       LEFT JOIN orders o ON o.client_id = c.id
       LEFT JOIN payments p ON p.order_id = o.id
       GROUP BY c.lead_source
       ORDER BY revenue DESC, clients DESC`
    )
    .all();
  const leads = await db.prepare('SELECT source, COUNT(*) AS c FROM leads GROUP BY source').all();
  const leadMap = new Map(leads.map((l) => [l.source, Number(l.c)]));
  return rows.map((r) => ({
    source: r.source,
    clients: Number(r.clients),
    orders: Number(r.orders),
    revenue: Number(r.revenue),
    leads: leadMap.get(r.source) || 0,
  }));
}

async function dbFileSize() {
  try {
    return await sql.size();
  } catch (_) {
    return 0;
  }
}

/**
 * Consistent snapshot copy of the database, for the owner's backup download.
 * Only meaningful for the local SQLite build: a hosted Postgres database is
 * backed up by the provider (Supabase takes daily backups), so this throws a
 * plain-language error there instead of pretending to work.
 */
async function backupTo(destPath) {
  if (sql.kind !== 'sqlite') {
    throw new Error(
      'This installation uses a hosted Postgres database, so backups are handled by the database provider. Use your Supabase project backups instead of a file download.'
    );
  }
  await db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  fs.copyFileSync(DB_PATH, destPath);
  return destPath;
}

async function hasAdmins() {
  const row = await db.prepare('SELECT COUNT(*) AS c FROM admins').get();
  return Number(row.c) > 0;
}

module.exports = {
  ready,
  kind: sql.kind,
  db,
  DB_PATH,
  DATA_DIR,
  UPLOAD_DIR,
  getSetting,
  setSetting,
  allSettings,
  refreshSettings,
  nextSeq,
  nextClientCode,
  nextOrderCode,
  nextInvoiceNumber,
  nextReceiptNumber,
  tx,
  logActivity,
  orderMoney,
  clientMoney,
  totalsForRange,
  dashboardStats,
  monthlySeries,
  leadSourceReport,
  dbFileSize,
  backupTo,
  hasAdmins,
  newToken: () => crypto.randomBytes(32).toString('base64url'),
};
