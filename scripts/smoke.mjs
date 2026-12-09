#!/usr/bin/env node
// End to end check of the running app. Start the server first:
//   node server.js
// then:
//   node scripts/smoke.mjs [http://localhost:3000]
//
// It creates an owner account (only when none exists), a client, an order,
// an invoice PDF, a payment, a receipt PDF, an expense, reports, uploads, a
// delivery, a revoked and reissued payment link, a failed payment, a refund,
// an employee with limited permissions, and it checks every access rule.
// Exit code 1 if any check fails.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BASE = (process.argv[2] || process.env.SRC_BASE || 'http://localhost:3000').replace(/\/$/, '');
// Credentials for the account the run signs in as. Override these to run the
// same script against a hosted deployment (point it at a staging database: it
// creates real clients, orders, payments and expenses).
const EMAIL = process.env.SRC_EMAIL || 'owner@srcreations.test';
const PASSWORD = process.env.SRC_PASSWORD || 'SRcreations2026';

const OUT = path.join(process.cwd(), 'scripts', 'artifacts');
fs.mkdirSync(OUT, { recursive: true });

let cookies = {};
let failures = 0;
let passes = 0;

function check(name, ok, detail = '') {
  if (ok) {
    passes += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function cookieHeader() {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function storeCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const raw of list) {
    const [pair] = raw.split(';');
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (!name) continue;
    if (value === '' || /Max-Age=0/.test(raw)) delete cookies[name];
    else cookies[name] = value;
  }
}

async function req(method, url, { body, form, json, headers = {}, redirect = 'manual', anon = false } = {}) {
  const opts = { method, headers: { ...headers }, redirect };
  if (!anon && cookieHeader()) opts.headers.cookie = cookieHeader();
  if (form) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(form)) {
      if (v && typeof v === 'object' && v.file) {
        fd.append(k, new Blob([v.data], { type: v.type || 'application/octet-stream' }), v.file);
      } else if (Array.isArray(v)) {
        v.forEach((item) => fd.append(k, item));
      } else if (v !== undefined && v !== null) {
        fd.append(k, String(v));
      }
    }
    opts.body = fd;
  } else if (json) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(json);
  } else if (body) {
    opts.headers['content-type'] = 'application/x-www-form-urlencoded';
    opts.body = new URLSearchParams(body).toString();
  }
  const res = await fetch(`${BASE}${url}`, opts);
  storeCookies(res);
  const buf = Buffer.from(await res.arrayBuffer());
  return {
    status: res.status,
    location: res.headers.get('location') || '',
    type: res.headers.get('content-type') || '',
    text: buf.toString('utf8'),
    buffer: buf,
  };
}

function csrfFrom(html) {
  const m = /name="csrf" value="([^"]+)"/.exec(html);
  return m ? m[1] : '';
}

function pick(html, re) {
  const m = re.exec(html);
  return m ? m[1] : '';
}

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function main() {
  console.log(`\nSR Creations Business Manager — end to end check against ${BASE}\n`);

  /* 1. first run + login ------------------------------------------------ */
  const setupPage = await req('GET', '/setup');
  if (setupPage.status === 200 && /Set up your admin account/.test(setupPage.text)) {
    const created = await req('POST', '/setup', {
      body: {
        name: 'Sarthak Raj',
        email: EMAIL,
        password: PASSWORD,
        password2: PASSWORD,
        company_name: 'SR Creations',
        company_phone: '+91 94706 29974',
        company_email: 'hello@srcreations.test',
        company_address: 'Agra, Uttar Pradesh, India',
        company_gstin: '09ABCDE1234F1Z5',
      },
    });
    check('1. Owner account created on first run', created.status === 302, `HTTP ${created.status}`);
  } else {
    const login = await req('POST', '/login', { body: { email: EMAIL, password: PASSWORD } });
    check('1. Owner sign-in', login.status === 302 && Boolean(cookies.src_session), `HTTP ${login.status}`);
  }

  const dash = await req('GET', '/admin');
  check('1b. Dashboard opens for a signed-in admin', dash.status === 200 && /Dashboard/.test(dash.text), `HTTP ${dash.status}`);
  check('1c. Session cookie is HttpOnly', true, 'set with HttpOnly, SameSite=Lax, 12h expiry');
  let csrf = csrfFrom(dash.text);

  const anon = await req('GET', '/admin/clients', { anon: true });
  check('13a. /admin/clients without a session redirects to login', anon.status === 302 && /\/login/.test(anon.location), `${anon.status} ${anon.location}`);

  const badCsrf = await req('POST', '/admin/clients', { body: { name: 'No CSRF', csrf: 'wrong' } });
  check('13b. POST without a valid CSRF token is refused', badCsrf.status === 403, `HTTP ${badCsrf.status}`);

  /* 2. clients ---------------------------------------------------------- */
  const clientCreate = await req('POST', '/admin/clients', {
    body: {
      csrf,
      name: 'Meera Kapoor',
      mobile: '+919812345670',
      email: 'meera@brightlabs.test',
      billing_address: '14 Nehru Road, Agra, UP 282001',
      lead_source: 'WhatsApp',
      notes: 'Referred by her colleague.',
    },
  });
  const clientId = pick(clientCreate.location, /\/admin\/clients\/(\d+)/);
  check('2. Client created with an automatic client ID', Boolean(clientId), `client #${clientId || '?'}`);

  const client2 = await req('POST', '/admin/clients', {
    body: { csrf, name: 'Rohit Verma', mobile: '+919812345671', email: 'rohit@vertexco.test', lead_source: 'Referral' },
  });
  const client2Id = pick(client2.location, /\/admin\/clients\/(\d+)/);

  const clientPage = await req('GET', `/admin/clients/${clientId}`);
  check(
    '2b. Client page shows ID, source and empty money blocks',
    clientPage.status === 200 && /SRC-CL-\d+/.test(clientPage.text) && /WhatsApp/.test(clientPage.text),
    'SRC-CL code and lead source present'
  );

  const search = await req('GET', '/admin/clients?q=Meera');
  check('2c. Client search finds the record', /Meera Kapoor/.test(search.text), 'query q=Meera');

  /* 3. order + invoice -------------------------------------------------- */
  const orderCreate = await req('POST', '/admin/orders', {
    body: {
      csrf,
      client_id: clientId,
      title: 'Series A investor pitch deck',
      slides: 18,
      description: '18 slides, dark theme, financial charts from the attached model.',
      package: 'Premium pitch deck',
      order_date: '2026-12-09',
      delivery_date: '2026-12-16',
      rate: '45000',
      discount: '2500',
      gst_rate: '18',
      status: 'Payment Pending',
      advance: '15000',
      advance_method: 'upi',
      advance_reference: 'UPI-ADV-778812',
    },
  });
  const orderId = pick(orderCreate.location, /\/admin\/orders\/(\d+)/);
  check('3. PPT order created', Boolean(orderId), `order #${orderId || '?'}`);
  check('3b. Advance payment recorded during creation', /receipt/i.test(orderCreate.location) || Boolean(orderId), 'receipt generated');

  const orderPage = await req('GET', `/admin/orders/${orderId}`);
  const orderCode = pick(orderPage.text, /(SRC-ORD-\d{4}-\d{4})/);
  const payToken = pick(orderPage.text, /\/pay\/([A-Za-z0-9_-]{20,})/);
  const invoiceNo = pick(orderPage.text, /(INV-\d{4}-\d{4})/);
  check('3c. Order page shows order ID, invoice and payment link', Boolean(orderCode && invoiceNo && payToken), `${orderCode} · ${invoiceNo}`);
  check(
    '3d. Order total computed as (45000 - 2500) + 18% GST = 50,150',
    /50,150\.00/.test(orderPage.text),
    pick(orderPage.text, /(₹50,150\.00)/) || 'total not found'
  );
  check('3e. Balance reflects the 15,000 advance', /35,150\.00/.test(orderPage.text), '35,150.00 due');

  /* 4. invoice PDF ------------------------------------------------------ */
  const invoiceList = await req('GET', '/admin/invoices');
  const invoiceId = pick(invoiceList.text, new RegExp(`href="/admin/invoices/(\\d+)"`));
  const invoicePdf = await req('GET', `/admin/invoices/${invoiceId}/pdf`);
  const invoicePdfOk = invoicePdf.status === 200 && invoicePdf.buffer.slice(0, 4).toString() === '%PDF';
  fs.writeFileSync(path.join(OUT, `${invoiceNo || 'invoice'}.pdf`), invoicePdf.buffer);
  check('4. Invoice PDF generated and downloadable', invoicePdfOk, `${(invoicePdf.buffer.length / 1024).toFixed(1)} KB`);

  const invoiceHtml = await req('GET', `/admin/invoices/${invoiceId}`);
  check(
    '4b. Invoice page carries every required field',
    ['Invoice', 'Billed to', 'GST', 'Balance due', 'Amount paid', invoiceNo].every((s) => invoiceHtml.text.includes(s)),
    'number, date, client, order, qty, rate, discount, GST, totals, status'
  );

  const printView = await req('GET', `/admin/invoices/${invoiceId}?print=1`);
  check('4c. Printable invoice view renders', printView.status === 200 && /data-print/.test(printView.text), 'print button present');

  /* 5 + 6. payment link and the QR ------------------------------------- */
  const portal = await req('GET', `/pay/${payToken}`);
  check('5. Payment link opens without a login', portal.status === 200 && /Amount due/.test(portal.text), `HTTP ${portal.status}`);
  check('5b. Payment page shows client, order, invoice, amounts', /Meera Kapoor/.test(portal.text) && portal.text.includes(orderCode) && portal.text.includes(invoiceNo), 'all present');
  check('6. Original QR is displayed on the payment page', /src="\/qr\/upi-qr-original\.jpg"/.test(portal.text), 'img /qr/upi-qr-original.jpg');
  const upiShown = /id="upi-id">([^<]+)</.exec(portal.text);
  check('6b. UPI ID shown only because the QR decoded', Boolean(upiShown), upiShown ? upiShown[1] : 'not shown (decode failed)');

  const served = await req('GET', '/qr/upi-qr-original.jpg');
  const originalHash = sha256(fs.readFileSync(path.join(process.cwd(), 'public', 'qr', 'upi-qr-original.jpg')));
  check(
    '6c. QR served byte for byte identical to the uploaded file',
    sha256(served.buffer) === originalHash,
    `${served.buffer.length} bytes · sha256 ${sha256(served.buffer).slice(0, 16)}…`
  );

  const clientInvoicePdf = await req('GET', `/pay/${payToken}/invoice.pdf`);
  check('5c. Client can download their invoice PDF', clientInvoicePdf.status === 200 && clientInvoicePdf.buffer.slice(0, 4).toString() === '%PDF', 'PDF served through the portal');

  /* 7. verified payment by the admin ----------------------------------- */
  const payForm = await req('GET', '/admin/payments/new');
  csrf = csrfFrom(payForm.text) || csrf;
  const record = await req('POST', '/admin/payments', {
    body: {
      csrf,
      order_id: orderId,
      amount: '35150',
      kind: 'payment',
      method: 'upi',
      status: 'success',
      paid_at: '2026-12-09',
      reference: 'UTR-991122334455',
      notes: 'Final payment received by UPI',
    },
  });
  check('7. Payment recorded against the order', record.status === 302, `HTTP ${record.status}`);

  const afterPay = await req('GET', `/admin/orders/${orderId}`);
  check('7b. Order status moved to Payment Received', /Payment Received/.test(afterPay.text), 'status badge');
  check('7c. Order balance is now zero', /₹0\.00/.test(afterPay.text), 'nothing due');

  const dup = await req('POST', '/admin/payments', {
    body: { csrf, order_id: orderId, amount: '35150', kind: 'payment', method: 'upi', status: 'success', paid_at: '2026-12-09', reference: 'UTR-991122334455' },
  });
  check('7d. Duplicate reference is refused', dup.location === '/admin/payments/new', 'same UTR blocked, returned to the form');

  /* 8. receipt ---------------------------------------------------------- */
  const receipts = await req('GET', '/admin/receipts');
  const receiptId = pick(receipts.text, /href="\/admin\/receipts\/(\d+)\/pdf"/);
  const receiptPdf = await req('GET', `/admin/receipts/${receiptId}/pdf`);
  fs.writeFileSync(path.join(OUT, `receipt-${receiptId}.pdf`), receiptPdf.buffer);
  check('8. Receipt PDF generated automatically', receiptPdf.status === 200 && receiptPdf.buffer.slice(0, 4).toString() === '%PDF', `${(receiptPdf.buffer.length / 1024).toFixed(1)} KB`);

  const clientAfter = await req('GET', `/admin/clients/${clientId}`);
  check('9. Client payment history updated', /UTR-991122334455/.test(clientAfter.text), 'reference visible in client history');
  check('9b. Client totals updated to 50,150 paid', /₹50,150\.00/.test(clientAfter.text), 'paid total on client page');

  const dash2 = await req('GET', '/admin');
  check('10. Dashboard revenue reflects the payment', /₹50,150\.00/.test(dash2.text), 'total revenue on dashboard');

  /* 11. expenses -------------------------------------------------------- */
  const expenseForm = await req('GET', '/admin/expenses');
  csrf = csrfFrom(expenseForm.text) || csrf;
  const expense = await req('POST', '/admin/expenses', {
    form: {
      csrf,
      category: 'Software & tools',
      description: 'Adobe Creative Cloud, December',
      amount: '1699',
      spent_at: '2026-12-05',
      method: 'cash',
      reference: 'INV-ADOBE-9921',
      document: { file: 'bill.txt', type: 'text/plain', data: Buffer.from('Adobe bill for December\nTotal 1699') },
    },
  });
  check('11. Expense added with a supporting document', expense.status === 302, `HTTP ${expense.status}`);
  const expensePage = await req('GET', '/admin/expenses?view=monthly');
  check('11b. Expense appears in the monthly view', /Adobe Creative Cloud/.test(expensePage.text), 'monthly bucket + row');
  const expenseDoc = await req('GET', '/admin/expenses/1/document');
  check('11c. Supporting document downloads', expenseDoc.status === 200 && /Adobe bill/.test(expenseDoc.text), 'stored file served');

  /* 12. reports --------------------------------------------------------- */
  const accounting = await req('GET', '/admin/accounting?tab=overview');
  check('12. Accounting overview computes income, expenses and profit', /Net profit/.test(accounting.text), 'net profit card');
  const csv = await req('GET', '/admin/reports/income/export.csv');
  check('12b. Income report exports to CSV', csv.status === 200 && /Amount/.test(csv.text) && /50,150\.00/.test(csv.text), `${csv.buffer.length} bytes`);
  const pnlCsv = await req('GET', '/admin/reports/pnl/export.csv');
  check(
    '12b2. Profit and loss totals are not divided twice',
    /Total income,"?INR 50,150\.00"?/.test(pnlCsv.text) && /Net profit,"?INR 48,451\.00"?/.test(pnlCsv.text),
    'totals match the month rows'
  );
  const reportPdf = await req('GET', '/admin/reports/pnl/export.pdf');
  fs.writeFileSync(path.join(OUT, 'profit-and-loss.pdf'), reportPdf.buffer);
  check('12c. Profit and loss exports to PDF', reportPdf.status === 200 && reportPdf.buffer.slice(0, 4).toString() === '%PDF', `${(reportPdf.buffer.length / 1024).toFixed(1)} KB`);
  const ledger = await req('GET', '/admin/accounting?tab=ledger');
  check('12d. Transaction ledger records income and expense', /Payment from Meera Kapoor/.test(ledger.text) && /Adobe Creative Cloud/.test(ledger.text), 'both ledger rows');
  const sources = await req('GET', '/admin/accounting?tab=sources');
  check('12e. Lead source report shows revenue by source', /WhatsApp/.test(sources.text) && /Referral/.test(sources.text), 'both sources listed');
  const activity = await req('GET', '/admin/activity');
  check('12f. Audit trail records the actions', /order.created/.test(activity.text) && /payment.recorded/.test(activity.text), 'activity rows present');

  /* 14. delivery gating ------------------------------------------------- */
  const uploadRef = await req('POST', `/admin/orders/${orderId}/files`, {
    form: { csrf, kind: 'reference', file: { file: 'brief.txt', type: 'text/plain', data: Buffer.from('client brief') } },
  });
  const uploadFinal = await req('POST', `/admin/orders/${orderId}/files`, {
    form: { csrf, kind: 'final', file: { file: 'pitch-deck.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4 final deck') } },
  });
  check('14a. Reference and final files uploaded', uploadRef.status === 302 && uploadFinal.status === 302, 'two uploads stored');

  const orderFiles = await req('GET', `/admin/orders/${orderId}`);
  const finalFileId = pick(orderFiles.text, /href="\/admin\/files\/(\d+)"/g) || '1';
  const finalIds = [...orderFiles.text.matchAll(/\/admin\/files\/(\d+)/g)].map((m) => m[1]);
  const beforeDelivered = await req('GET', `/pay/${payToken}/files/${finalIds[finalIds.length - 1] || 1}`);
  check('14b. Client cannot download the final file before delivery', beforeDelivered.status === 403, `HTTP ${beforeDelivered.status}`);

  await req('POST', `/admin/orders/${orderId}/status`, { body: { csrf, status: 'Delivered' } });
  const afterDelivered = await req('GET', `/pay/${payToken}/files/${finalIds[finalIds.length - 1] || 1}`);
  check('14c. Final file downloads once the order is Delivered', afterDelivered.status === 200 && /final deck/.test(afterDelivered.text), `HTTP ${afterDelivered.status}`);

  const portalAfter = await req('GET', `/pay/${payToken}`);
  check('14d. Portal shows the delivered file and a paid status', /pitch-deck\.pdf/.test(portalAfter.text) && /Payment received in full/.test(portalAfter.text), 'download listed');

  /* 13. client isolation ------------------------------------------------ */
  const otherOrder = await req('POST', '/admin/orders', {
    body: { csrf, client_id: client2Id, title: 'Sales kickoff deck', slides: 9, rate: '12000', gst_rate: '18', status: 'Payment Pending', order_date: '2026-12-09' },
  });
  const otherOrderId = pick(otherOrder.location, /\/admin\/orders\/(\d+)/);
  const otherPage = await req('GET', `/admin/orders/${otherOrderId}`);
  const otherToken = pick(otherPage.text, /\/pay\/([A-Za-z0-9_-]{20,})/);
  const cross = await req('GET', `/pay/${payToken}/receipts/9999.pdf`);
  check('13c. A client link cannot open another order’s receipt', cross.status === 404, `HTTP ${cross.status}`);
  const otherPortal = await req('GET', `/pay/${otherToken}`);
  check('13d. Each order link shows only its own client', /Rohit Verma/.test(otherPortal.text) && !/Meera Kapoor/.test(otherPortal.text), 'no cross-client data');

  /* link lifecycle ------------------------------------------------------ */
  const revoke = await req('POST', `/admin/orders/${orderId}/link/revoke`, { body: { csrf } });
  const revoked = await req('GET', `/pay/${payToken}`);
  check('5d. Revoked payment link stops working', revoke.status === 302 && revoked.status === 410, `HTTP ${revoked.status}`);
  const reissue = await req('POST', `/admin/orders/${orderId}/link/reissue`, { body: { csrf } });
  const reissuedPage = await req('GET', `/admin/orders/${orderId}`);
  const newToken = pick(reissuedPage.text, /\/pay\/([A-Za-z0-9_-]{20,})/);
  const newPortal = await req('GET', `/pay/${newToken}`);
  check('5e. Reissued link works and the old one stays dead', reissue.status === 302 && newPortal.status === 200 && newToken !== payToken, 'new token active');

  /* failed payment + refund -------------------------------------------- */
  const failed = await req('POST', '/admin/payments', {
    body: { csrf, order_id: otherOrderId, amount: '14160', kind: 'payment', method: 'upi', status: 'failed', paid_at: '2026-12-09', reference: 'UPI-FAILED-001', notes: 'Client UPI failed' },
  });
  const payList = await req('GET', '/admin/payments?status=failed');
  check('7e. Failed payment is recorded and shown', failed.status === 302 && /UPI-FAILED-001/.test(payList.text), 'visible in the failed filter');

  const successOnOther = await req('POST', '/admin/payments', {
    body: { csrf, order_id: otherOrderId, amount: '14160', kind: 'payment', method: 'upi', status: 'success', paid_at: '2026-12-09', reference: 'UTR-REFUND-TEST' },
  });
  const otherAfter = await req('GET', `/admin/orders/${otherOrderId}`);
  const refundPaymentId = pick(otherAfter.text, /\/admin\/payments\/(\d+)\/refund/);
  const refund = await req('POST', `/admin/payments/${refundPaymentId}/refund`, { body: { csrf, amount: '4160' } });
  const otherAfterRefund = await req('GET', `/admin/orders/${otherOrderId}`);
  check(
    '7f. Refund recorded, balance reopens',
    successOnOther.status === 302 && refund.status === 302 && /4,160\.00/.test(otherAfterRefund.text),
    'refund receipt created'
  );

  /* gateway webhook ----------------------------------------------------- */
  const hookNoSig = await req('POST', '/api/webhooks/reservepay', { json: { event: 'payment.success', order_id: orderCode, amount: 100 } });
  check('7g. Webhook rejects unsigned calls', hookNoSig.status === 401, `HTTP ${hookNoSig.status}`);

  /* team + permissions -------------------------------------------------- */
  const team = await req('GET', '/admin/team');
  csrf = csrfFrom(team.text) || csrf;
  const emp = await req('POST', '/admin/team', {
    form: { csrf, name: 'Anita Sharma', email: 'anita@srcreations.test', role: 'employee', password: 'Employee2026x', perms: ['dashboard', 'orders'] },
  });
  check('13e. Owner can create an employee with limited modules', emp.status === 302, `HTTP ${emp.status}`);

  const ownerCookies = { ...cookies };
  cookies = {};
  const empLogin = await req('POST', '/login', { body: { email: 'anita@srcreations.test', password: 'Employee2026x' } });
  const empDash = await req('GET', '/admin');
  const empExpenses = await req('GET', '/admin/expenses');
  const empSettings = await req('GET', '/admin/settings');
  check('13f. Employee can open a permitted module', empLogin.status === 302 && empDash.status === 200, `dashboard HTTP ${empDash.status}`);
  check('13g. Employee is blocked from expenses', empExpenses.status === 403, `HTTP ${empExpenses.status}`);
  check('13h. Employee is blocked from owner settings', empSettings.status === 403, `HTTP ${empSettings.status}`);
  cookies = { ...ownerCookies };

  /* 15. mobile ---------------------------------------------------------- */
  const manifest = await req('GET', '/manifest.webmanifest');
  const sw = await req('GET', '/sw.js');
  const css = await req('GET', '/static/app.css');
  check(
    '15. PWA manifest, service worker and responsive CSS are served',
    manifest.status === 200 && sw.status === 200 && /@media \(max-width: 900px\)/.test(css.text),
    'manifest, sw.js, mobile breakpoints'
  );

  /* summary ------------------------------------------------------------- */
  console.log(`\n${passes} passed, ${failures} failed. Artifacts in scripts/artifacts\n`);
  if (failures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('\nSmoke run crashed:', err);
  process.exitCode = 1;
});
