'use strict';

// Small helpers shared by the server, the views and the PDF builders.
// All money is stored as integer paise. All timestamps are stored as
// IST wall-clock strings ("YYYY-MM-DD HH:MM:SS") so they sort and display
// the way the business sees them.

const crypto = require('node:crypto');

const TZ = 'Asia/Kolkata';
const TZ_OFFSET_MS = 5.5 * 60 * 60 * 1000;

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || null;
  }
}

/* ------------------------------------------------------------------ dates */

function istParts(d = new Date()) {
  const shifted = new Date(d.getTime() + TZ_OFFSET_MS);
  return {
    y: shifted.getUTCFullYear(),
    m: shifted.getUTCMonth() + 1,
    d: shifted.getUTCDate(),
    hh: shifted.getUTCHours(),
    mm: shifted.getUTCMinutes(),
    ss: shifted.getUTCSeconds(),
    dow: shifted.getUTCDay(),
  };
}

const p2 = (n) => String(n).padStart(2, '0');

/** "2026-12-09" */
function istDate(d = new Date()) {
  const p = istParts(d);
  return `${p.y}-${p2(p.m)}-${p2(p.d)}`;
}

/** "2026-12-09 22:15:03" */
function istStamp(d = new Date()) {
  const p = istParts(d);
  return `${p.y}-${p2(p.m)}-${p2(p.d)} ${p2(p.hh)}:${p2(p.mm)}:${p2(p.ss)}`;
}

function istMonth(d = new Date()) {
  const p = istParts(d);
  return `${p.y}-${p2(p.m)}`;
}

function istYear(d = new Date()) {
  return istParts(d).y;
}

/** add days to a YYYY-MM-DD string */
function addDays(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const t = Date.UTC(y, m - 1, d) + days * 86400000;
  const dt = new Date(t);
  return `${dt.getUTCFullYear()}-${p2(dt.getUTCMonth() + 1)}-${p2(dt.getUTCDate())}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2026-12-09" -> "09 Dec 2026" */
function fmtDate(dateStr) {
  if (!dateStr) return '—';
  const s = String(dateStr).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return s;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** "2026-12" -> "Dec 2026" */
function fmtMonth(monthStr) {
  if (!monthStr) return '—';
  const m = /^(\d{4})-(\d{2})$/.exec(String(monthStr));
  if (!m) return String(monthStr);
  return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/** "2026-12-09 22:15:03" -> "09 Dec 2026, 10:15 pm" */
function fmtStamp(stamp) {
  if (!stamp) return '—';
  const s = String(stamp);
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(s);
  if (!m) return s;
  let hh = Number(m[4]);
  const suffix = hh >= 12 ? 'pm' : 'am';
  hh = hh % 12 || 12;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1]} ${m[1]}, ${hh}:${m[5]} ${suffix}`;
}

function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

/* ------------------------------------------------------------------ money */

/** 1234567 paise -> "1,23,456.00" (Indian digit grouping) */
function moneyPlain(paise) {
  const n = Math.round(Number(paise) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const rupees = Math.floor(abs / 100);
  const paisePart = p2(abs % 100);
  const s = String(rupees);
  let grouped;
  if (s.length <= 3) {
    grouped = s;
  } else {
    const last3 = s.slice(-3);
    let rest = s.slice(0, -3);
    rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${rest},${last3}`;
  }
  return `${sign}${grouped}.${paisePart}`;
}

/** 1234567 paise -> "₹1,23,456.00" */
function money(paise) {
  const n = Math.round(Number(paise) || 0);
  return `${n < 0 ? '-' : ''}₹${moneyPlain(Math.abs(n))}`;
}

/** "1,23,456.50" | "₹1250" | "1250.5" -> integer paise. Throws on junk. */
function parseMoney(input, fieldName = 'amount') {
  if (input === null || input === undefined) return 0;
  const raw = String(input).trim().replace(/[₹,\s]/g, '');
  if (raw === '') return 0;
  if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) {
    throw new HttpError(400, `${fieldName} must be a number, e.g. 12500 or 12500.50`);
  }
  return Math.round(Number(raw) * 100);
}

/* ------------------------------------------------------------------ text */

function esc(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function str(value, max = 500) {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}

function require_(fields) {
  for (const [name, value] of Object.entries(fields)) {
    if (!String(value || '').trim()) throw new HttpError(400, `${name} is required`);
  }
}

function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim());
}

/** keep digits, +, and normalise to a 10-15 digit string */
function cleanMobile(s) {
  const raw = String(s || '').trim();
  const plus = raw.startsWith('+');
  const digits = raw.replace(/[^\d]/g, '');
  if (!digits) return '';
  return (plus ? '+' : '') + digits.slice(0, 15);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function bytesLabel(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function toCsv(rows) {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            const s = cell === null || cell === undefined ? '' : String(cell);
            return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(',')
      )
      .join('\r\n') + '\r\n'
  );
}

function safeFileName(name) {
  return String(name || 'file')
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'file';
}

function qs(params) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/* -------------------------------------------------------------- constants */

const ORDER_STATUSES = [
  'New Order',
  'Payment Pending',
  'Payment Received',
  'Work in Progress',
  'Under Review',
  'Completed',
  'Delivered',
  'Cancelled',
];

const OPEN_STATUSES = ORDER_STATUSES.filter((s) => s !== 'Delivered' && s !== 'Cancelled');
const COMPLETED_STATUSES = ['Completed', 'Delivered'];

const LEAD_SOURCES = ['WhatsApp', 'Referral', 'Direct Contact', 'Other'];
const LEAD_STATUSES = ['new', 'contacted', 'quoted', 'won', 'lost'];

const PAYMENT_METHODS = [
  ['upi', 'UPI / QR'],
  ['reservepay', 'ReservePay'],
  ['bank_transfer', 'Bank transfer'],
  ['cash', 'Cash'],
  ['other', 'Other'],
];

const ROLES = ['owner', 'admin', 'employee'];

const MODULES = [
  ['dashboard', 'Dashboard'],
  ['clients', 'Clients'],
  ['leads', 'Leads'],
  ['orders', 'PPT orders'],
  ['invoices', 'Invoices'],
  ['payments', 'Payments'],
  ['expenses', 'Expenses'],
  ['accounting', 'Accounting & reports'],
  ['activity', 'Activity log'],
  ['settings', 'Business settings'],
  ['team', 'Team & permissions'],
];

const EXPENSE_CATEGORIES = [
  'Software & tools',
  'Stock & assets',
  'Marketing',
  'Freelancer / subcontract',
  'Internet & phone',
  'Travel',
  'Office',
  'Taxes & fees',
  'Other',
];

module.exports = {
  TZ,
  HttpError,
  istDate,
  istStamp,
  istMonth,
  istYear,
  addDays,
  fmtDate,
  fmtMonth,
  fmtStamp,
  isDateStr,
  money,
  moneyPlain,
  parseMoney,
  esc,
  str,
  require_,
  isEmail,
  cleanMobile,
  randomToken,
  sha256,
  bytesLabel,
  toCsv,
  safeFileName,
  qs,
  ORDER_STATUSES,
  OPEN_STATUSES,
  COMPLETED_STATUSES,
  LEAD_SOURCES,
  LEAD_STATUSES,
  PAYMENT_METHODS,
  EXPENSE_CATEGORIES,
  ROLES,
  MODULES,
};
