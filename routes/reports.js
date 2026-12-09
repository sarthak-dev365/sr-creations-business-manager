'use strict';

// Expenses, accounting, reports and exports, audit trail, settings, team.

const fs = require('node:fs');
const path = require('node:path');
const D = require('../lib/db');
const U = require('../lib/util');
const UI = require('../lib/ui');
const P = require('../lib/perm');
const R = require('../lib/respond');
const Storage = require('../lib/storage');
const Pdf = require('../lib/pdf');
const QR = require('../lib/qr');
const GW = require('../lib/gateway');
const A = require('../lib/auth');

const { esc } = U;

/* --------------------------------------------------------------- periods */

function periodFromQuery(ctx) {
  const to = U.isDateStr(ctx.query.get('to')) ? ctx.query.get('to') : U.istDate();
  let from = U.isDateStr(ctx.query.get('from')) ? ctx.query.get('from') : '';
  if (!from) {
    const [y, m] = to.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1, 1));
    d.setUTCMonth(d.getUTCMonth() - 11);
    from = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
  }
  return { from, to };
}

/* -------------------------------------------------------------- expenses */

const routes = [];

function expenseForm(ctx, expense = {}) {
  return `<form method="post" action="/admin/expenses" enctype="multipart/form-data" data-direct-upload data-purpose="expense-document">
    ${UI.csrfInput(ctx.csrf)}
    <div class="form-grid">
      ${UI.select({ label: 'Category', name: 'category', value: expense.category || U.EXPENSE_CATEGORIES[0], options: U.EXPENSE_CATEGORIES, required: true })}
      ${UI.field({ label: 'Amount', name: 'amount', value: expense.amount_paise ? U.moneyPlain(expense.amount_paise) : '', required: true, attrs: 'inputmode="decimal"', placeholder: '2500' })}
      <div class="span-2">${UI.field({ label: 'Description', name: 'description', value: expense.description || '', required: true, placeholder: 'Adobe subscription, March' })}</div>
      ${UI.field({ label: 'Date', name: 'spent_at', type: 'date', value: expense.spent_at || U.istDate(), required: true })}
      ${UI.select({ label: 'Payment method', name: 'method', value: expense.method || 'upi', options: U.PAYMENT_METHODS })}
      ${UI.field({ label: 'Reference', name: 'reference', value: expense.reference || '', placeholder: 'Bill number or UTR' })}
      <div class="field">
        <span class="field-label">Supporting document</span>
        <input class="input" type="file" name="document" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx,.csv,.txt">
        <span class="field-hint">Bill, receipt or screenshot. Stored privately with the expense.</span>
        <input type="hidden" name="document_key" value="">
        <input type="hidden" name="document_name" value="">
        <input type="hidden" name="document_mime" value="">
        <input type="hidden" name="document_size" value="">
      </div>
    </div>
    <div class="form-actions"><button class="btn btn-primary" type="submit">Add expense</button></div>
  </form>`;
}

routes.push({
  method: 'GET',
  pattern: /^\/admin\/expenses$/,
  auth: true,
  perm: 'expenses',
  handler: async (ctx) => {
    const view = ['daily', 'monthly', 'yearly'].includes(ctx.query.get('view')) ? ctx.query.get('view') : 'daily';
    const { from, to } = periodFromQuery(ctx);
    const fmt = view === 'yearly' ? "substr(spent_at,1,4)" : view === 'monthly' ? 'substr(spent_at,1,7)' : 'spent_at';
    const buckets = (await D.db
      .prepare(`SELECT ${fmt} AS bucket, SUM(amount_paise) AS total, COUNT(*) AS n FROM expenses WHERE spent_at BETWEEN ? AND ? GROUP BY bucket ORDER BY bucket DESC`)
      .all(from, to));
    const rows = (await D.db
      .prepare('SELECT * FROM expenses WHERE spent_at BETWEEN ? AND ? ORDER BY spent_at DESC, id DESC LIMIT 200')
      .all(from, to));
    const total = rows.reduce((sum, r) => sum + Number(r.amount_paise), 0);
    const byCategory = (await D.db
      .prepare('SELECT category, SUM(amount_paise) AS total FROM expenses WHERE spent_at BETWEEN ? AND ? GROUP BY category ORDER BY total DESC')
      .all(from, to));

    const body = `<div class="stats">
      ${UI.stat({ label: 'Expenses in range', value: U.money(total), hint: `${rows.length} entries`, icon: 'expenses', tone: 'red' })}
      ${UI.stat({ label: 'This month', value: U.money((await D.db.prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses WHERE spent_at LIKE ?').get(`${U.istMonth()}%`)).s), hint: U.fmtMonth(U.istMonth()), icon: 'accounting' })}
      ${UI.stat({ label: 'This year', value: U.money((await D.db.prepare('SELECT COALESCE(SUM(amount_paise),0) AS s FROM expenses WHERE spent_at LIKE ?').get(`${U.istYear()}%`)).s), hint: String(U.istYear()), icon: 'accounting' })}
      ${UI.stat({ label: 'Biggest category', value: byCategory.length ? esc(byCategory[0].category) : '—', hint: byCategory.length ? U.money(byCategory[0].total) : 'No expenses yet', icon: 'expenses' })}
    </div>
    <div class="toolbar">
      <div class="chip-row">
        ${['daily', 'monthly', 'yearly'].map((v) => `<a class="chip ${view === v ? 'is-active' : ''}" href="/admin/expenses?view=${v}">${v}</a>`).join('')}
      </div>
      <form class="search-form" method="get" action="/admin/expenses">
        <input type="hidden" name="view" value="${view}">
        <input class="input" type="date" name="from" value="${esc(from)}">
        <input class="input" type="date" name="to" value="${esc(to)}">
        <button class="btn btn-secondary" type="submit">Apply</button>
      </form>
    </div>
    <div class="grid grid-main">
      ${UI.card({
        title: 'Expense records',
        subtitle: `${U.fmtDate(from)} to ${U.fmtDate(to)}`,
        body: UI.table({
          columns: [{ label: 'Date' }, { label: 'Category' }, { label: 'Description' }, { label: 'Method' }, { label: 'Amount', align: 'right' }, { label: '' }],
          rows: rows.map((r) => [
            `<span class="small">${U.fmtDate(r.spent_at)}</span>`,
            `<span class="badge badge-muted">${esc(r.category)}</span>`,
            `${esc(r.description)}${r.reference ? `<span class="cell-sub">Ref ${esc(r.reference)}</span>` : ''}`,
            esc(r.method || '—'),
            `<span class="num">${U.money(r.amount_paise)}</span>`,
            `<span class="inline-actions">
              ${r.document_stored ? `<a class="btn btn-quiet btn-sm" href="/admin/expenses/${r.id}/document">Doc</a>` : ''}
              ${
                P.canDelete(ctx.admin)
                  ? `<form method="post" action="/admin/expenses/${r.id}/delete">${UI.csrfInput(ctx.csrf)}
                     <button class="btn btn-quiet btn-sm" type="submit" data-confirm="Delete this expense?">Delete</button></form>`
                  : ''
              }
            </span>`,
          ]),
          empty: 'No expenses in this range.',
        }),
      })}
      ${UI.card({
        title: 'Add an expense',
        subtitle: 'Rent, tools, freelancers, anything that costs money',
        body: expenseForm(ctx),
      })}
    </div>
    <div class="grid grid-main mt-2">
      ${UI.card({
        title: `${view.charAt(0).toUpperCase()}${view.slice(1)} totals`,
        body: UI.table({
          columns: [{ label: view === 'daily' ? 'Day' : view === 'monthly' ? 'Month' : 'Year' }, { label: 'Entries', align: 'right' }, { label: 'Total', align: 'right' }],
          rows: buckets.map((b) => [
            view === 'daily' ? U.fmtDate(b.bucket) : view === 'monthly' ? U.fmtMonth(b.bucket) : String(b.bucket),
            `<span class="num">${b.n}</span>`,
            `<span class="num">${U.money(b.total)}</span>`,
          ]),
          empty: 'Nothing recorded in this range.',
        }),
      })}
      ${UI.card({
        title: 'By category',
        body: UI.table({
          columns: [{ label: 'Category' }, { label: 'Total', align: 'right' }],
          rows: byCategory.map((c) => [esc(c.category), `<span class="num">${U.money(c.total)}</span>`]),
          empty: 'No expenses yet.',
        }),
      })}
    </div>`;
    return R.html(
      UI.layout({
        title: 'Expenses',
        subtitle: 'Daily, monthly and yearly views',
        active: 'expenses',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/expenses$/,
  auth: true,
  perm: 'expenses',
  handler: async (ctx) => {
    try {
      const f = ctx.fields;
      const amount = U.parseMoney(f.amount, 'Amount');
      const description = U.str(f.description, 300);
      if (amount <= 0) throw new U.HttpError(400, 'Enter the expense amount.');
      if (!description) throw new U.HttpError(400, 'Describe the expense.');
      let doc = { name: null, stored: null, mime: null, size: null };
      const directKey = U.str(f.document_key, 300);
      const upload = ctx.files.find((x) => x.field === 'document');
      if (directKey) {
        if (!(await Storage.exists(directKey))) throw new U.HttpError(400, 'The document did not reach storage. Try again.');
        doc = {
          name: U.str(f.document_name, 200) || 'document',
          stored: directKey,
          mime: U.str(f.document_mime, 120) || 'application/octet-stream',
          size: Math.max(0, Number(f.document_size) || 0),
        };
      } else if (upload) {
        const stored = Storage.makeKey({ prefix: 'expense-document', filename: upload.filename, scope: 'expenses' });
        await Storage.put(stored, upload.data, upload.mime);
        doc = { name: upload.filename, stored, mime: upload.mime, size: upload.size };
      }
      const info = (await D.db
        .prepare(
          `INSERT INTO expenses(category, description, amount_paise, spent_at, method, reference, document_name,
                                document_stored, document_mime, document_size, notes, created_by, created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          U.EXPENSE_CATEGORIES.includes(f.category) ? f.category : 'Other',
          description,
          amount,
          U.isDateStr(f.spent_at) ? f.spent_at : U.istDate(),
          U.str(f.method, 40) || 'upi',
          U.str(f.reference, 120),
          doc.name,
          doc.stored,
          doc.mime,
          doc.size,
          U.str(f.notes, 600),
          ctx.admin.id,
          U.istStamp()
        ));
      const id = Number(info.lastInsertRowid);
      (await D.db
        .prepare(
          'INSERT INTO transactions(ts, kind, amount_paise, ref_type, ref_id, description, created_by) VALUES(?,?,?,?,?,?,?)'
        )
        .run(`${U.isDateStr(f.spent_at) ? f.spent_at : U.istDate()} 12:00:00`, 'expense', amount, 'expense', id, description, ctx.admin.id));
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'expense.created',
        entity: 'expense',
        entityId: id,
        detail: `${U.money(amount)} · ${description}`,
        ip: ctx.ip,
      }));
      return R.redirect('/admin/expenses', { type: 'ok', message: `Expense of ${U.money(amount)} added.` });
    } catch (err) {
      return R.redirect('/admin/expenses', { type: 'error', message: err.message });
    }
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/expenses\/(?<id>\d+)\/document$/,
  auth: true,
  perm: 'expenses',
  handler: async (ctx) => {
    const e = (await D.db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(ctx.params.id)));
    if (!e || !e.document_stored) throw new U.HttpError(404, 'No document on that expense');
    if (Storage.MODE === 'supabase') {
      return R.redirect(await Storage.signedUrl(e.document_stored, 300, e.document_name || 'document'));
    }
    if (!(await Storage.exists(e.document_stored))) throw new U.HttpError(404, 'That document is missing from storage.');
    return R.file(await Storage.read(e.document_stored), e.document_name || 'document', e.document_mime || 'application/octet-stream');
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/expenses\/(?<id>\d+)\/delete$/,
  auth: true,
  perm: 'expenses',
  handler: async (ctx) => {
    if (!P.canDelete(ctx.admin)) return R.redirect('/admin/expenses', { type: 'error', message: 'Your role cannot delete expenses.' });
    const e = (await D.db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(ctx.params.id)));
    if (!e) throw new U.HttpError(404, 'Expense not found');
    if (e.document_stored) {
      try {
        await Storage.remove(e.document_stored);
      } catch (_) {
        /* ignore */
      }
    }
    (await D.db.prepare('DELETE FROM expenses WHERE id = ?').run(e.id));
    (await D.db.prepare("DELETE FROM transactions WHERE ref_type = 'expense' AND ref_id = ?").run(e.id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'expense.deleted',
      entity: 'expense',
      entityId: e.id,
      detail: `${U.money(e.amount_paise)} · ${e.description}`,
      ip: ctx.ip,
    }));
    return R.redirect('/admin/expenses', { type: 'ok', message: 'Expense deleted.' });
  },
});

/* ------------------------------------------------------------- reporting */

async function buildReport(type, from, to) {
  const fromTs = `${from} 00:00:00`;
  const toTs = `${to} 23:59:59`;
  const base = { title: '', subtitle: `${U.fmtDate(from)} to ${U.fmtDate(to)}`, columns: [], rows: [], totals: [] };

  if (type === 'income') {
    const rows = (await D.db
      .prepare(
        `SELECT p.paid_at, p.amount_paise, p.method, p.reference, o.code AS order_code, c.name AS client_name
         FROM payments p JOIN orders o ON o.id = p.order_id JOIN clients c ON c.id = p.client_id
         WHERE p.kind='payment' AND p.status='success' AND p.paid_at BETWEEN ? AND ? ORDER BY p.paid_at`
      )
      .all(fromTs, toTs));
    const total = rows.reduce((s, r) => s + Number(r.amount_paise), 0);
    return {
      ...base,
      title: 'Income report',
      columns: [
        { label: 'Date', width: 90 },
        { label: 'Client', width: 150 },
        { label: 'Order', width: 110 },
        { label: 'Method', width: 80 },
        { label: 'Reference', width: 130 },
        { label: 'Amount', width: 90, align: 'right' },
      ],
      rows: rows.map((r) => [U.fmtDate(r.paid_at), r.client_name, r.order_code, r.method, r.reference || '', U.moneyPlain(r.amount_paise)]),
      totals: [
        ['Payments counted', String(rows.length)],
        ['Total income', `INR ${U.moneyPlain(total)}`],
      ],
    };
  }

  if (type === 'expenses') {
    const rows = (await D.db
      .prepare('SELECT * FROM expenses WHERE spent_at BETWEEN ? AND ? ORDER BY spent_at')
      .all(from, to));
    const total = rows.reduce((s, r) => s + Number(r.amount_paise), 0);
    return {
      ...base,
      title: 'Expense report',
      columns: [
        { label: 'Date', width: 85 },
        { label: 'Category', width: 130 },
        { label: 'Description', width: 190 },
        { label: 'Method', width: 80 },
        { label: 'Reference', width: 120 },
        { label: 'Amount', width: 90, align: 'right' },
      ],
      rows: rows.map((r) => [U.fmtDate(r.spent_at), r.category, r.description, r.method || '', r.reference || '', U.moneyPlain(r.amount_paise)]),
      totals: [
        ['Entries', String(rows.length)],
        ['Total expenses', `INR ${U.moneyPlain(total)}`],
      ],
    };
  }

  if (type === 'revenue' || type === 'monthly' || type === 'pnl') {
    const income = (await D.db
      .prepare(
        `SELECT substr(paid_at,1,7) AS m, COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
         FROM payments WHERE status='success' AND paid_at BETWEEN ? AND ? GROUP BY m ORDER BY m`
      )
      .all(fromTs, toTs));
    const expenses = (await D.db
      .prepare('SELECT substr(spent_at,1,7) AS m, SUM(amount_paise) AS s FROM expenses WHERE spent_at BETWEEN ? AND ? GROUP BY m ORDER BY m')
      .all(from, to));
    const months = [...new Set([...income.map((r) => r.m), ...expenses.map((r) => r.m)])].sort();
    const incMap = new Map(income.map((r) => [r.m, Number(r.s)]));
    const expMap = new Map(expenses.map((r) => [r.m, Number(r.s)]));
    // totals are summed in paise, never from the formatted strings
    let totalInc = 0;
    let totalExp = 0;
    const rows = months.map((m) => {
      const inc = incMap.get(m) || 0;
      const exp = expMap.get(m) || 0;
      totalInc += inc;
      totalExp += exp;
      return [U.fmtMonth(m), U.moneyPlain(inc), U.moneyPlain(exp), U.moneyPlain(inc - exp)];
    });
    const titleMap = { revenue: 'Revenue report', monthly: 'Monthly financial report', pnl: 'Profit and loss statement' };
    return {
      ...base,
      title: titleMap[type],
      columns: [
        { label: 'Month', width: 140 },
        { label: 'Income', width: 130, align: 'right' },
        { label: 'Expenses', width: 130, align: 'right' },
        { label: 'Net', width: 130, align: 'right' },
      ],
      rows,
      totals: [
        ['Total income', `INR ${U.moneyPlain(totalInc)}`],
        ['Total expenses', `INR ${U.moneyPlain(totalExp)}`],
        ['Net profit', `INR ${U.moneyPlain(totalInc - totalExp)}`],
      ],
    };
  }

  if (type === 'annual') {
    const income = (await D.db
      .prepare(
        `SELECT substr(paid_at,1,4) AS y, COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s
         FROM payments WHERE status='success' GROUP BY y ORDER BY y`
      )
      .all());
    const expenses = (await D.db.prepare('SELECT substr(spent_at,1,4) AS y, SUM(amount_paise) AS s FROM expenses GROUP BY y ORDER BY y').all());
    const years = [...new Set([...income.map((r) => r.y), ...expenses.map((r) => r.y)])].sort();
    const incMap = new Map(income.map((r) => [r.y, Number(r.s)]));
    const expMap = new Map(expenses.map((r) => [r.y, Number(r.s)]));
    return {
      ...base,
      title: 'Annual report',
      subtitle: 'All years on record',
      columns: [
        { label: 'Year', width: 140 },
        { label: 'Income', width: 130, align: 'right' },
        { label: 'Expenses', width: 130, align: 'right' },
        { label: 'Net', width: 130, align: 'right' },
      ],
      rows: years.map((y) => {
        const inc = incMap.get(y) || 0;
        const exp = expMap.get(y) || 0;
        return [y, U.moneyPlain(inc), U.moneyPlain(exp), U.moneyPlain(inc - exp)];
      }),
      totals: [['Years', String(years.length)]],
    };
  }

  if (type === 'pending') {
    const rows = (await D.db
      .prepare(
        `SELECT o.code, c.name AS client_name, o.status,
                COALESCE(i.total_paise, o.total_paise) AS total,
                COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id=o.id),0) AS paid
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN invoices i ON i.order_id = o.id
         WHERE o.status <> 'Cancelled' ORDER BY o.id`
      )
      .all())
      .map((r) => ({ ...r, due: Number(r.total) - Number(r.paid) }))
      .filter((r) => r.due > 0);
    const total = rows.reduce((s, r) => s + r.due, 0);
    return {
      ...base,
      title: 'Pending payment report',
      subtitle: `As of ${U.fmtDate(to)}`,
      columns: [
        { label: 'Order', width: 110 },
        { label: 'Client', width: 160 },
        { label: 'Status', width: 110 },
        { label: 'Total', width: 100, align: 'right' },
        { label: 'Paid', width: 100, align: 'right' },
        { label: 'Due', width: 100, align: 'right' },
      ],
      rows: rows.map((r) => [r.code, r.client_name, r.status, U.moneyPlain(r.total), U.moneyPlain(r.paid), U.moneyPlain(r.due)]),
      totals: [
        ['Orders with balance', String(rows.length)],
        ['Total pending', `INR ${U.moneyPlain(total)}`],
      ],
    };
  }

  if (type === 'clients') {
    const rows = (await D.db
      .prepare(
        `SELECT c.code, c.name, c.mobile, c.lead_source, c.created_at,
          (SELECT COUNT(*) FROM orders o WHERE o.client_id = c.id) AS orders,
          (SELECT COALESCE(SUM(i.total_paise),0) FROM invoices i WHERE i.client_id = c.id) AS invoiced,
          (SELECT COALESCE(SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END),0) FROM payments p WHERE p.client_id = c.id) AS paid
         FROM clients c ORDER BY c.id`
      )
      .all());
    const invoiced = rows.reduce((s, r) => s + Number(r.invoiced), 0);
    const paid = rows.reduce((s, r) => s + Number(r.paid), 0);
    return {
      ...base,
      title: 'Client report',
      subtitle: `All ${rows.length} clients, as of ${U.fmtDate(to)}`,
      columns: [
        { label: 'Client ID', width: 90 },
        { label: 'Name', width: 140 },
        { label: 'Mobile', width: 105 },
        { label: 'Source', width: 95 },
        { label: 'Orders', width: 55, align: 'right' },
        { label: 'Invoiced', width: 90, align: 'right' },
        { label: 'Paid', width: 90, align: 'right' },
        { label: 'Due', width: 90, align: 'right' },
      ],
      rows: rows.map((r) => [
        r.code,
        r.name,
        r.mobile || '',
        r.lead_source,
        String(r.orders),
        U.moneyPlain(r.invoiced),
        U.moneyPlain(r.paid),
        U.moneyPlain(Math.max(Number(r.invoiced) - Number(r.paid), 0)),
      ]),
      totals: [
        ['Clients', String(rows.length)],
        ['Invoiced', `INR ${U.moneyPlain(invoiced)}`],
        ['Received', `INR ${U.moneyPlain(paid)}`],
        ['Outstanding', `INR ${U.moneyPlain(Math.max(invoiced - paid, 0))}`],
      ],
    };
  }

  if (type === 'orders') {
    const rows = (await D.db
      .prepare(
        `SELECT o.code, o.title, o.status, o.order_date, o.delivery_date, c.name AS client_name,
                COALESCE(i.total_paise, o.total_paise) AS total,
                COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id=o.id),0) AS paid
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN invoices i ON i.order_id = o.id
         WHERE o.order_date BETWEEN ? AND ? ORDER BY o.order_date`
      )
      .all(from, to));
    const total = rows.reduce((s, r) => s + Number(r.total), 0);
    return {
      ...base,
      title: 'Order report',
      columns: [
        { label: 'Order', width: 105 },
        { label: 'Title', width: 130 },
        { label: 'Client', width: 110 },
        { label: 'Status', width: 90 },
        { label: 'Total', width: 80, align: 'right' },
        { label: 'Paid', width: 80, align: 'right' },
        { label: 'Due', width: 80, align: 'right' },
      ],
      rows: rows.map((r) => [
        r.code,
        String(r.title).slice(0, 40),
        r.client_name,
        r.status,
        U.moneyPlain(r.total),
        U.moneyPlain(r.paid),
        U.moneyPlain(Math.max(Number(r.total) - Number(r.paid), 0)),
      ]),
      totals: [
        ['Orders', String(rows.length)],
        ['Order value', `INR ${U.moneyPlain(total)}`],
      ],
    };
  }

  if (type === 'sources') {
    const rows = (await D.leadSourceReport());
    return {
      ...base,
      title: 'Lead source report',
      subtitle: 'Which channel brings clients, orders and money',
      columns: [
        { label: 'Source', width: 140 },
        { label: 'Leads', width: 90, align: 'right' },
        { label: 'Clients', width: 90, align: 'right' },
        { label: 'Orders', width: 90, align: 'right' },
        { label: 'Revenue', width: 140, align: 'right' },
      ],
      rows: rows.map((r) => [r.source, String(r.leads), String(r.clients), String(r.orders), U.moneyPlain(r.revenue)]),
      totals: [['Sources tracked', String(rows.length)]],
    };
  }

  throw new U.HttpError(404, 'Unknown report');
}

const REPORT_TYPES = [
  ['income', 'Income', 'Every payment received in the period'],
  ['expenses', 'Expenses', 'Every expense in the period'],
  ['revenue', 'Revenue', 'Income against expenses, month by month'],
  ['monthly', 'Monthly financial', 'Monthly income, expenses and net'],
  ['pnl', 'Profit and loss', 'Income minus expenses per month'],
  ['annual', 'Annual', 'Year by year totals'],
  ['pending', 'Pending payments', 'Orders that still owe money'],
  ['clients', 'Clients', 'Every client with orders, invoiced, paid and due'],
  ['orders', 'Orders', 'Orders created in the period'],
  ['sources', 'Lead sources', 'Clients, orders and revenue by lead source'],
];

routes.push({
  method: 'GET',
  pattern: /^\/admin\/accounting$/,
  auth: true,
  perm: 'accounting',
  handler: async (ctx) => {
    const tab = ['overview', 'ledger', 'reports', 'sources'].includes(ctx.query.get('tab')) ? ctx.query.get('tab') : 'overview';
    const { from, to } = periodFromQuery(ctx);
    const totals = (await D.totalsForRange(from, to));
    const invoiced = (await D.db.prepare('SELECT COALESCE(SUM(total_paise),0) AS s FROM invoices').get()).s;
    const paidAll = (await D.db
      .prepare("SELECT COALESCE(SUM(CASE WHEN kind='payment' THEN amount_paise ELSE -amount_paise END),0) AS s FROM payments WHERE status='success'")
      .get()).s;

    const tabs = `<div class="tabs">
      <a class="tab ${tab === 'overview' ? 'is-active' : ''}" href="/admin/accounting?tab=overview">Overview</a>
      <a class="tab ${tab === 'ledger' ? 'is-active' : ''}" href="/admin/accounting?tab=ledger">Transaction ledger</a>
      <a class="tab ${tab === 'reports' ? 'is-active' : ''}" href="/admin/accounting?tab=reports">Reports & exports</a>
      <a class="tab ${tab === 'sources' ? 'is-active' : ''}" href="/admin/accounting?tab=sources">Lead sources</a>
    </div>`;

    const periodBar = `<div class="toolbar">
      <form class="search-form" method="get" action="/admin/accounting">
        <input type="hidden" name="tab" value="${tab}">
        <input class="input" type="date" name="from" value="${esc(from)}">
        <input class="input" type="date" name="to" value="${esc(to)}">
        <button class="btn btn-secondary" type="submit">Apply period</button>
      </form>
      <span class="form-note">Showing ${U.fmtDate(from)} to ${U.fmtDate(to)}</span>
    </div>`;

    let content = '';

    if (tab === 'overview') {
      const series = (await D.monthlySeries(12));
      const byCategory = (await D.db
        .prepare('SELECT category, SUM(amount_paise) AS total FROM expenses WHERE spent_at BETWEEN ? AND ? GROUP BY category ORDER BY total DESC')
        .all(from, to));
      const pnl = (await buildReport('pnl', from, to));
      content = `<div class="stats">
          ${UI.stat({ label: 'Income', value: U.money(totals.income), hint: 'Payments received in period', icon: 'payments', tone: 'green' })}
          ${UI.stat({ label: 'Expenses', value: U.money(totals.expenses), hint: 'Spent in period', icon: 'expenses', tone: 'red' })}
          ${UI.stat({ label: 'Refunds', value: U.money(totals.refunds), hint: 'Returned to clients', icon: 'activity' })}
          ${UI.stat({ label: 'Net profit', value: U.money(totals.net), hint: 'Income minus expenses and refunds', icon: 'accounting', tone: totals.net >= 0 ? 'green' : 'red' })}
          ${UI.stat({ label: 'Invoiced (all time)', value: U.money(invoiced), hint: 'Value of every invoice', icon: 'invoices' })}
          ${UI.stat({ label: 'Pending (all time)', value: U.money(Math.max(Number(invoiced) - Number(paidAll), 0)), hint: 'Invoiced minus received', icon: 'clock', tone: 'amber' })}
        </div>
        ${periodBar}
        <div class="grid grid-main">
          ${UI.card({ title: 'Revenue and expenses', subtitle: 'Last 12 months', body: UI.chart(series) })}
          ${UI.card({
            title: 'Expenses by category',
            subtitle: `${U.fmtDate(from)} to ${U.fmtDate(to)}`,
            body: UI.table({
              columns: [{ label: 'Category' }, { label: 'Total', align: 'right' }],
              rows: byCategory.map((c) => [esc(c.category), `<span class="num">${U.money(c.total)}</span>`]),
              empty: 'No expenses in this period.',
            }),
          })}
        </div>
        ${UI.card({
          title: 'Profit and loss',
          subtitle: 'Month by month',
          cls: 'mt-2',
          actions: `<a class="btn btn-secondary btn-sm" href="/admin/reports/pnl/export.csv?from=${from}&to=${to}">CSV</a>
                    <a class="btn btn-secondary btn-sm" href="/admin/reports/pnl/export.pdf?from=${from}&to=${to}">PDF</a>`,
          body: UI.table({
            columns: [{ label: 'Month' }, { label: 'Income', align: 'right' }, { label: 'Expenses', align: 'right' }, { label: 'Net', align: 'right' }],
            rows: pnl.rows.map((r) => [
              esc(r[0]),
              `<span class="num">${esc(r[1])}</span>`,
              `<span class="num">${esc(r[2])}</span>`,
              `<span class="num">${esc(r[3])}</span>`,
            ]),
            empty: 'Nothing recorded in this period.',
          }),
        })}`;
    }

    if (tab === 'ledger') {
      const kind = U.str(ctx.query.get('kind'), 20);
      const args = [];
      let clause = '';
      if (['income', 'expense', 'refund'].includes(kind)) {
        clause = ' WHERE kind = ?';
        args.push(kind);
      }
      const rows = (await D.db.prepare(`SELECT * FROM transactions${clause} ORDER BY ts DESC, id DESC LIMIT 300`).all(...args));
      content = `<div class="toolbar">
          <div class="chip-row">
            <a class="chip ${!kind ? 'is-active' : ''}" href="/admin/accounting?tab=ledger">All</a>
            ${['income', 'expense', 'refund'].map((k) => `<a class="chip ${kind === k ? 'is-active' : ''}" href="/admin/accounting?tab=ledger&kind=${k}">${k}</a>`).join('')}
          </div>
        </div>
        ${UI.card({
          title: 'Transaction ledger',
          subtitle: 'Every money movement, written once and never edited',
          body: UI.table({
            columns: [{ label: 'When' }, { label: 'Type' }, { label: 'Description' }, { label: 'Amount', align: 'right' }],
            rows: rows.map((t) => [
              `<span class="small">${U.fmtStamp(t.ts)}</span>`,
              UI.badge(t.kind, t.kind === 'income' ? 'green' : t.kind === 'expense' ? 'red' : 'amber'),
              esc(t.description),
              `<span class="num">${t.kind === 'expense' ? '-' : t.kind === 'refund' ? '-' : ''}${U.money(t.amount_paise)}</span>`,
            ]),
            empty: 'No transactions yet.',
          }),
        })}`;
    }

    if (tab === 'reports') {
      content = `${periodBar}
        ${UI.card({
          title: 'Reports',
          subtitle: 'Each report exports to CSV (opens in Excel) and PDF',
          body: `<div class="table-wrap"><table class="data">
            <thead><tr><th>Report</th><th>What it covers</th><th class="right">Export</th></tr></thead>
            <tbody>${REPORT_TYPES.map(
              ([key, label, desc]) => `<tr>
                <td class="cell-strong">${esc(label)}</td>
                <td class="muted small">${esc(desc)}</td>
                <td class="right"><span class="inline-actions" style="justify-content:flex-end">
                  <a class="btn btn-secondary btn-sm" href="/admin/reports/${key}/export.csv?from=${from}&to=${to}">CSV</a>
                  <a class="btn btn-secondary btn-sm" href="/admin/reports/${key}/export.pdf?from=${from}&to=${to}">PDF</a>
                </span></td>
              </tr>`
            ).join('')}</tbody>
          </table></div>`,
        })}`;
    }

    if (tab === 'sources') {
      const rows = (await D.leadSourceReport());
      const topClients = [...rows].sort((a, b) => b.clients - a.clients)[0];
      const topOrders = [...rows].sort((a, b) => b.orders - a.orders)[0];
      const topRevenue = [...rows].sort((a, b) => b.revenue - a.revenue)[0];
      content = `<div class="stats">
          ${UI.stat({ label: 'Most clients', value: topClients ? esc(topClients.source) : '—', hint: topClients ? `${topClients.clients} clients` : 'No clients yet', icon: 'clients', tone: 'gold' })}
          ${UI.stat({ label: 'Most orders', value: topOrders ? esc(topOrders.source) : '—', hint: topOrders ? `${topOrders.orders} orders` : 'No orders yet', icon: 'orders' })}
          ${UI.stat({ label: 'Most revenue', value: topRevenue ? esc(topRevenue.source) : '—', hint: topRevenue ? U.money(topRevenue.revenue) : 'No revenue yet', icon: 'accounting', tone: 'green' })}
        </div>
        ${UI.card({
          title: 'Lead source performance',
          subtitle: 'Clients, orders and revenue by where they came from',
          actions: `<a class="btn btn-secondary btn-sm" href="/admin/reports/sources/export.csv">CSV</a>
                    <a class="btn btn-secondary btn-sm" href="/admin/reports/sources/export.pdf">PDF</a>`,
          body: UI.table({
            columns: [{ label: 'Source' }, { label: 'Leads', align: 'right' }, { label: 'Clients', align: 'right' }, { label: 'Orders', align: 'right' }, { label: 'Revenue', align: 'right' }],
            rows: rows.map((r) => [
              `<span class="badge badge-gold">${esc(r.source)}</span>`,
              `<span class="num">${r.leads}</span>`,
              `<span class="num">${r.clients}</span>`,
              `<span class="num">${r.orders}</span>`,
              `<span class="num">${U.money(r.revenue)}</span>`,
            ]),
            empty: 'No clients yet.',
          }),
        })}`;
    }

    return R.html(
      UI.layout({
        title: 'Accounting',
        subtitle: 'Income, expenses, profit and the audit trail',
        active: 'accounting',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: tabs + content,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/reports\/(?<type>[a-z]+)\/export\.(?<format>csv|pdf)$/,
  auth: true,
  perm: 'accounting',
  handler: async (ctx) => {
    const { from, to } = periodFromQuery(ctx);
    const report = (await buildReport(ctx.params.type, from, to));
    const stamp = `${from}_to_${to}`;
    if (ctx.params.format === 'csv') {
      const csv = U.toCsv([report.columns.map((c) => c.label), ...report.rows, [], ...(report.totals || [])]);
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'report.exported',
        entity: 'report',
        entityId: ctx.params.type,
        detail: `CSV ${stamp}`,
        ip: ctx.ip,
      }));
      return R.file(Buffer.from(`\uFEFF${csv}`, 'utf8'), `${ctx.params.type}-report-${stamp}.csv`, 'text/csv; charset=utf-8');
    }
    const buffer = await Pdf.reportPdf({
      title: report.title,
      subtitle: report.subtitle,
      columns: report.columns,
      rows: report.rows,
      totals: report.totals,
    });
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'report.exported',
      entity: 'report',
      entityId: ctx.params.type,
      detail: `PDF ${stamp}`,
      ip: ctx.ip,
    }));
    return R.file(buffer, `${ctx.params.type}-report-${stamp}.pdf`, 'application/pdf');
  },
});

/* ------------------------------------------------------------ audit log */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/activity$/,
  auth: true,
  perm: 'activity',
  handler: async (ctx) => {
    const q = U.str(ctx.query.get('q'), 60);
    const args = [];
    let clause = '';
    if (q) {
      clause = ' WHERE action LIKE ? OR actor LIKE ? OR detail LIKE ?';
      args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const rows = (await D.db.prepare(`SELECT * FROM activity_log${clause} ORDER BY id DESC LIMIT 300`).all(...args));
    const body = `<div class="toolbar">
        <form class="search-form" method="get" action="/admin/activity">
          <input class="input" name="q" value="${esc(q)}" placeholder="Search action, user or detail">
          <button class="btn btn-secondary" type="submit">${UI.icon('search')} Search</button>
        </form>
      </div>
      ${UI.card({
        title: 'Audit trail',
        subtitle: 'Every sign-in and every change, newest first',
        body: UI.table({
          columns: [{ label: 'When' }, { label: 'Who' }, { label: 'Action' }, { label: 'Detail' }, { label: 'IP' }],
          rows: rows.map((r) => [
            `<span class="small">${U.fmtStamp(r.ts)}</span>`,
            esc(r.actor),
            `<span class="mono small">${esc(r.action)}</span>`,
            `<span class="small muted">${esc(r.detail || '')}</span>`,
            `<span class="mono small muted">${esc(r.ip || '')}</span>`,
          ]),
          empty: 'Nothing logged yet.',
        }),
      })}`;
    return R.html(
      UI.layout({
        title: 'Activity log',
        subtitle: 'The audit trail for this installation',
        active: 'activity',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

module.exports = { routes, buildReport, REPORT_TYPES, periodFromQuery };
