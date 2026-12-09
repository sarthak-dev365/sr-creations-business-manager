'use strict';

// Invoices, payments and receipts.

const D = require('../lib/db');
const U = require('../lib/util');
const UI = require('../lib/ui');
const R = require('../lib/respond');
const Pay = require('../lib/payments');
const Pdf = require('../lib/pdf');
const QR = require('../lib/qr');

const { esc } = U;

async function invoiceView(invoiceId) {
  const inv = (await D.db
    .prepare(
      `SELECT i.*, o.code AS order_code, o.title AS order_title, o.slides, o.package, o.description, o.delivery_date,
              o.id AS order_id, o.payment_token, o.status AS order_status,
              c.name AS client_name, c.mobile, c.email, c.billing_address, c.code AS client_code
       FROM invoices i JOIN orders o ON o.id = i.order_id JOIN clients c ON c.id = i.client_id
       WHERE i.id = ?`
    )
    .get(invoiceId));
  if (!inv) return null;
  inv.money = (await D.orderMoney(inv.order_id));
  inv.status = inv.money.due <= 0 ? 'Paid' : inv.money.paid > 0 ? 'Partly paid' : 'Unpaid';
  return inv;
}

function invoiceDoc(inv, { baseUrl, publicToken } = {}) {
  const s = D.allSettings();
  const qr = QR.qrInfo();
  const qty = Math.max(1, Number(inv.slides) || 1);
  const rate = Math.round(Number(inv.subtotal_paise) / qty);
  const statusTone = inv.status === 'Paid' ? 'green' : inv.status === 'Partly paid' ? 'amber' : 'red';
  return `<article class="doc" id="invoice-doc">
    <header class="doc-head">
      <div class="doc-brand">
        <span class="brand-mark">SR</span>
        <div>
          <h2>${esc(s.company_name)}</h2>
          <small>${esc(s.company_tagline || 'Presentation design studio')}</small>
        </div>
      </div>
      <div class="doc-meta">
        <div class="label">Tax invoice</div>
        <div class="num">${esc(inv.number)}</div>
        <div class="date">Invoice date ${U.fmtDate(inv.invoice_date)}</div>
      </div>
    </header>
    <div class="doc-body">
      <div class="doc-parties">
        <div>
          <div class="doc-label">Billed to</div>
          <div class="strong">${esc(inv.client_name)}</div>
          <div class="small muted">${esc(inv.client_code)}${inv.mobile ? ` · ${esc(inv.mobile)}` : ''}${
    inv.email ? ` · ${esc(inv.email)}` : ''
  }</div>
          ${inv.billing_address ? `<div class="small muted">${esc(inv.billing_address)}</div>` : ''}
        </div>
        <div>
          <div class="doc-label">Details</div>
          <div class="small"><span class="muted">Order ID</span> · <span class="mono">${esc(inv.order_code)}</span></div>
          <div class="small"><span class="muted">Due date</span> · ${inv.due_date ? U.fmtDate(inv.due_date) : 'On receipt'}</div>
          <div class="small"><span class="muted">Payment status</span> · <span class="badge badge-${statusTone}">${esc(inv.status)}</span></div>
          ${
            s.company_gstin
              ? `<div class="small"><span class="muted">GSTIN</span> · <span class="mono">${esc(s.company_gstin)}</span></div>`
              : ''
          }
        </div>
      </div>
      <table>
        <thead><tr><th>Service description</th><th class="right">Qty</th><th class="right">Rate</th><th class="right">Amount</th></tr></thead>
        <tbody>
          <tr>
            <td>
              <strong>${esc(inv.order_title)}</strong>
              <div class="small muted">${inv.package ? `${esc(inv.package)} · ` : ''}${qty} slides${
    inv.delivery_date ? ` · delivery ${U.fmtDate(inv.delivery_date)}` : ''
  }</div>
              ${inv.description ? `<div class="small muted">${esc(String(inv.description).slice(0, 240))}</div>` : ''}
            </td>
            <td class="right num">${qty}</td>
            <td class="right num">${U.money(rate)}</td>
            <td class="right num">${U.money(inv.subtotal_paise)}</td>
          </tr>
        </tbody>
      </table>
      <div class="doc-totals">
        <div><span>Subtotal</span><span class="num">${U.money(inv.subtotal_paise)}</span></div>
        <div><span>Discount</span><span class="num">- ${U.money(inv.discount_paise)}</span></div>
        <div><span>GST (${Number(inv.gst_rate)}%)</span><span class="num">${U.money(inv.gst_paise)}</span></div>
        <div class="grand"><span>Total</span><span class="num">${U.money(inv.total_paise)}</span></div>
        <div><span>Amount paid</span><span class="num paid">${U.money(inv.money.paid)}</span></div>
        <div><span>Balance due</span><span class="num ${inv.money.due > 0 ? 'due' : 'paid'}">${U.money(
    Math.max(inv.money.due, 0)
  )}</span></div>
      </div>
      <div class="doc-pay">
        ${
          qr.decoded || qr.bytes
            ? `<img src="/qr/upi-qr-original.jpg" alt="SR Creations UPI QR code" width="108" height="100">`
            : ''
        }
        <div>
          <div class="doc-label">Pay this invoice</div>
          ${qr.decoded ? `<div class="mono strong">${esc(qr.upiId)}</div>` : ''}
          <div class="small muted">Scan the QR with any UPI app, or pay by bank transfer quoting ${esc(inv.number)}.</div>
          ${
            publicToken
              ? `<div class="small"><a class="row-link" href="${esc(`${baseUrl}/pay/${publicToken}`)}">Open the payment page</a></div>`
              : ''
          }
        </div>
      </div>
      ${inv.notes ? `<p class="small muted mt-2">${esc(inv.notes)}</p>` : ''}
      ${s.invoice_terms ? `<p class="small muted mt-1">${esc(s.invoice_terms)}</p>` : ''}
    </div>
    <footer class="doc-foot">
      <span>${esc(s.company_name)}${s.company_phone ? ` · ${esc(s.company_phone)}` : ''}${
    s.company_email ? ` · ${esc(s.company_email)}` : ''
  }</span>
      <span>${esc(inv.number)} · ${U.fmtDate(inv.invoice_date)}</span>
    </footer>
  </article>`;
}

const routes = [];

/* -------------------------------------------------------------- invoices */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/invoices$/,
  auth: true,
  perm: 'invoices',
  handler: async (ctx) => {
    const q = U.str(ctx.query.get('q'), 80);
    const args = [];
    let clause = '';
    if (q) {
      clause = ' WHERE i.number LIKE ? OR o.code LIKE ? OR c.name LIKE ?';
      args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    const rows = (await D.db
      .prepare(
        `SELECT i.*, o.code AS order_code, o.id AS order_id, c.name AS client_name,
           COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id = i.order_id),0) AS paid
         FROM invoices i JOIN orders o ON o.id = i.order_id JOIN clients c ON c.id = i.client_id
         ${clause} ORDER BY i.id DESC LIMIT 200`
      )
      .all(...args));
    const invoiced = rows.reduce((sum, r) => sum + Number(r.total_paise), 0);
    const collected = rows.reduce((sum, r) => sum + Number(r.paid), 0);

    const body = `<div class="stats">
      ${UI.stat({ label: 'Invoices', value: String(rows.length), hint: 'Matching this view', icon: 'invoices' })}
      ${UI.stat({ label: 'Invoiced', value: U.money(invoiced), hint: 'Total on these invoices', icon: 'accounting' })}
      ${UI.stat({ label: 'Collected', value: U.money(collected), hint: 'Against these invoices', icon: 'payments', tone: 'green' })}
      ${UI.stat({ label: 'Outstanding', value: U.money(Math.max(invoiced - collected, 0)), hint: 'Still to collect', icon: 'clock', tone: 'amber' })}
    </div>
    <div class="toolbar">
      <form class="search-form" method="get" action="/admin/invoices">
        <input class="input" name="q" value="${esc(q)}" placeholder="Search invoice number, order or client">
        <button class="btn btn-secondary" type="submit">${UI.icon('search')} Search</button>
      </form>
    </div>
    ${UI.card({
      title: 'All invoices',
      subtitle: 'Newest first · every invoice is stored in the database',
      body: UI.table({
        columns: [{ label: 'Invoice' }, { label: 'Client' }, { label: 'Order' }, { label: 'Date' }, { label: 'Total', align: 'right' }, { label: 'Balance', align: 'right' }, { label: 'Status' }, { label: '' }],
        rows: rows.map((r) => {
          const due = Math.max(Number(r.total_paise) - Number(r.paid), 0);
          return [
            `<a class="row-link mono" href="/admin/invoices/${r.id}">${esc(r.number)}</a>`,
            `<a href="/admin/clients/${r.client_id}">${esc(r.client_name)}</a>`,
            `<a class="mono small" href="/admin/orders/${r.order_id}">${esc(r.order_code)}</a>`,
            `<span class="small muted">${U.fmtDate(r.invoice_date)}</span>`,
            `<span class="num">${U.money(r.total_paise)}</span>`,
            `<span class="num">${U.money(due)}</span>`,
            due <= 0 ? UI.badge('Paid', 'green') : Number(r.paid) > 0 ? UI.badge('Part paid', 'amber') : UI.badge('Unpaid', 'red'),
            `<a class="btn btn-quiet btn-sm" href="/admin/invoices/${r.id}/pdf">PDF</a>`,
          ];
        }),
        empty: 'No invoices yet. Invoices are created with every order.',
      }),
    })}`;
    return R.html(
      UI.layout({
        title: 'Invoices',
        subtitle: 'Generated automatically, downloadable as PDF',
        active: 'invoices',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/invoices\/(?<id>\d+)$/,
  auth: true,
  perm: 'invoices',
  handler: async (ctx) => {
    const inv = (await invoiceView(Number(ctx.params.id)));
    if (!inv) throw new U.HttpError(404, 'Invoice not found');
    const print = ctx.query.get('print') === '1';
    const doc = invoiceDoc(inv, { baseUrl: ctx.baseUrl, publicToken: inv.payment_token });

    if (print) {
      return R.html(
        `<div style="max-width:900px;margin:0 auto;padding:18px">${doc}
          <div class="no-print" style="margin-top:14px;display:flex;gap:8px">
            <button class="btn btn-primary" type="button" data-print>Print this invoice</button>
            <a class="btn btn-secondary" href="/admin/invoices/${inv.id}/pdf">Download PDF</a>
          </div>
        </div>
        <script src="/static/app.js" defer></script>`
      );
    }

    const body = `<div class="toolbar">
        <a class="btn btn-secondary btn-sm" href="/admin/orders/${inv.order_id}">Back to order</a>
        <a class="btn btn-primary btn-sm" href="/admin/invoices/${inv.id}/pdf">${UI.icon('download')} Download PDF</a>
        <a class="btn btn-secondary btn-sm" href="/admin/invoices/${inv.id}?print=1" target="_blank" rel="noopener">Print</a>
        <a class="btn btn-secondary btn-sm" target="_blank" rel="noopener" href="${esc(
          UI.waLink(
            inv.mobile,
            `Hello ${inv.client_name}, invoice ${inv.number} for ${inv.order_title} (${inv.order_code}). Total ${U.money(
              inv.total_paise
            )}, balance ${U.money(Math.max(inv.money.due, 0))}. Payment page: ${ctx.baseUrl}/pay/${inv.payment_token}`
          )
        )}">${UI.icon('whatsapp')} Share on WhatsApp</a>
      </div>
      ${doc}
      ${UI.card({
        title: 'Adjust this invoice',
        subtitle: 'Discount, GST, due date and notes',
        cls: 'mt-2',
        body: `<form method="post" action="/admin/invoices/${inv.id}">
          ${UI.csrfInput(ctx.csrf)}
          <div class="form-grid">
            ${UI.field({ label: 'Service amount', name: 'rate', value: U.moneyPlain(inv.subtotal_paise), attrs: 'inputmode="decimal"' })}
            ${UI.field({ label: 'Discount', name: 'discount', value: U.moneyPlain(inv.discount_paise), attrs: 'inputmode="decimal"' })}
            ${UI.field({ label: 'GST %', name: 'gst_rate', type: 'number', step: '0.01', min: 0, value: inv.gst_rate })}
            ${UI.field({ label: 'Due date', name: 'due_date', type: 'date', value: inv.due_date || '' })}
            <div class="span-2">${UI.textarea({ label: 'Invoice notes', name: 'notes', value: inv.notes || '', rows: 2 })}</div>
          </div>
          <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit">Save invoice</button>
          <span class="form-note">Amount paid so far: ${U.money(inv.money.paid)}</span></div>
        </form>`,
      })}`;
    return R.html(
      UI.layout({
        title: `Invoice ${inv.number}`,
        subtitle: `${inv.client_name} · ${inv.order_code}`,
        active: 'invoices',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/invoices\/(?<id>\d+)\/pdf$/,
  auth: true,
  perm: 'invoices',
  handler: async (ctx) => {
    const inv = (await invoiceView(Number(ctx.params.id)));
    if (!inv) throw new U.HttpError(404, 'Invoice not found');
    const buffer = await Pdf.invoicePdf(inv.id);
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'invoice.pdf_downloaded',
      entity: 'invoice',
      entityId: inv.id,
      detail: inv.number,
      ip: ctx.ip,
    }));
    return R.file(buffer, `${inv.number}.pdf`, 'application/pdf', { inline: ctx.query.get('inline') === '1' });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/invoices\/(?<id>\d+)$/,
  auth: true,
  perm: 'invoices',
  handler: async (ctx) => {
    const inv = (await invoiceView(Number(ctx.params.id)));
    if (!inv) throw new U.HttpError(404, 'Invoice not found');
    try {
      const rate = U.parseMoney(ctx.fields.rate, 'Service amount');
      const discount = U.parseMoney(ctx.fields.discount, 'Discount');
      const gstRate = Math.max(0, Math.min(100, Number(ctx.fields.gst_rate) || 0));
      if (rate <= 0) throw new U.HttpError(400, 'The service amount must be more than zero.');
      if (discount > rate) throw new U.HttpError(400, 'The discount cannot be more than the service amount.');
      const gst = Math.round(((rate - discount) * gstRate) / 100);
      const total = rate - discount + gst;
      if (total < inv.money.paid) {
        throw new U.HttpError(400, `The client has already paid ${U.money(inv.money.paid)}. The total cannot be less than that.`);
      }
      (await D.tx(async () => {
        (await D.db
          .prepare(
            'UPDATE invoices SET subtotal_paise=?, discount_paise=?, gst_rate=?, gst_paise=?, total_paise=?, due_date=?, notes=? WHERE id=?'
          )
          .run(
            rate,
            discount,
            gstRate,
            gst,
            total,
            U.isDateStr(ctx.fields.due_date) ? ctx.fields.due_date : inv.due_date,
            U.str(ctx.fields.notes, 800),
            inv.id
          ));
        (await D.db
          .prepare('UPDATE orders SET total_paise=?, discount_paise=?, gst_rate=?, updated_at=? WHERE id=?')
          .run(total, discount, gstRate, U.istStamp(), inv.order_id));
      }));
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'invoice.updated',
        entity: 'invoice',
        entityId: inv.id,
        detail: `${inv.number} · total ${U.money(total)}`,
        ip: ctx.ip,
      }));
      return R.redirect(`/admin/invoices/${inv.id}`, { type: 'ok', message: 'Invoice updated.' });
    } catch (err) {
      return R.redirect(`/admin/invoices/${inv.id}`, { type: 'error', message: err.message });
    }
  },
});

/* -------------------------------------------------------------- payments */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/payments$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const status = U.str(ctx.query.get('status'), 20);
    const args = [];
    let clause = '';
    if (status) {
      clause = ' WHERE p.status = ?';
      args.push(status);
    }
    const rows = (await D.db
      .prepare(
        `SELECT p.*, o.code AS order_code, c.name AS client_name, r.id AS receipt_id, r.number AS receipt_number
         FROM payments p JOIN orders o ON o.id = p.order_id JOIN clients c ON c.id = p.client_id
         LEFT JOIN receipts r ON r.payment_id = p.id
         ${clause} ORDER BY p.paid_at DESC, p.id DESC LIMIT 300`
      )
      .all(...args));
    const totals = (await D.db
      .prepare(
        `SELECT
          COALESCE(SUM(CASE WHEN kind='payment' AND status='success' THEN amount_paise ELSE 0 END),0) AS received,
          COALESCE(SUM(CASE WHEN kind='refund' AND status='success' THEN amount_paise ELSE 0 END),0) AS refunded,
          COALESCE(SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END),0) AS failed
         FROM payments`
      )
      .get());

    const body = `<div class="stats">
      ${UI.stat({ label: 'Received', value: U.money(totals.received), hint: 'All successful payments', icon: 'payments', tone: 'green' })}
      ${UI.stat({ label: 'Refunded', value: U.money(totals.refunded), hint: 'Money returned to clients', icon: 'expenses', tone: 'red' })}
      ${UI.stat({ label: 'Net received', value: U.money(Number(totals.received) - Number(totals.refunded)), hint: 'Received minus refunds', icon: 'accounting', tone: 'gold' })}
      ${UI.stat({ label: 'Failed attempts', value: String(totals.failed), hint: 'Kept for the record', icon: 'activity' })}
    </div>
    <div class="toolbar">
      <div class="chip-row">
        <a class="chip ${!status ? 'is-active' : ''}" href="/admin/payments">All</a>
        ${['success', 'failed', 'pending']
          .map((s) => `<a class="chip ${status === s ? 'is-active' : ''}" href="/admin/payments?status=${s}">${s}</a>`)
          .join('')}
      </div>
      <a class="btn btn-primary" href="/admin/payments/new">${UI.icon('plus')} Record payment</a>
    </div>
    ${UI.card({
      title: 'Payment records',
      subtitle: 'Successful, failed and refunded entries',
      body: UI.table({
        columns: [{ label: 'Date' }, { label: 'Client' }, { label: 'Order' }, { label: 'Type' }, { label: 'Method' }, { label: 'Reference' }, { label: 'Amount', align: 'right' }, { label: 'Receipt' }],
        rows: rows.map((p) => [
          `<span class="small">${U.fmtStamp(p.paid_at)}</span>`,
          `<a href="/admin/clients/${p.client_id}">${esc(p.client_name)}</a>`,
          `<a class="mono small" href="/admin/orders/${p.order_id}">${esc(p.order_code)}</a>`,
          p.kind === 'refund'
            ? UI.badge('Refund', 'red')
            : p.status === 'success'
            ? UI.badge('Payment', 'green')
            : UI.badge(p.status, p.status === 'failed' ? 'red' : 'amber'),
          esc(p.method),
          `<span class="mono small">${esc(p.reference || p.gateway_txn_id || '—')}</span>`,
          `<span class="num">${p.kind === 'refund' ? '-' : ''}${U.money(p.amount_paise)}</span>`,
          p.receipt_id ? `<a class="btn btn-quiet btn-sm" href="/admin/receipts/${p.receipt_id}/pdf">PDF</a>` : '<span class="muted small">—</span>',
        ]),
        empty: 'No payments recorded yet.',
      }),
    })}`;
    return R.html(
      UI.layout({
        title: 'Payments',
        subtitle: 'Manual entries, gateway webhooks, refunds and failures',
        active: 'payments',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/payments\/new$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const orderId = Number(ctx.query.get('order_id') || 0);
    const orders = (await D.db
      .prepare(
        `SELECT o.id, o.code, o.title, c.name AS client_name,
                COALESCE(i.total_paise, o.total_paise) AS total,
                COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id=o.id),0) AS paid
         FROM orders o JOIN clients c ON c.id = o.client_id LEFT JOIN invoices i ON i.order_id = o.id
         WHERE o.status <> 'Cancelled' ORDER BY o.id DESC`
      )
      .all());
    const selected = orders.find((o) => o.id === orderId);
    const due = selected ? Math.max(Number(selected.total) - Number(selected.paid), 0) : 0;

    const body = UI.card({
      title: 'Record a payment',
      subtitle: 'Manual entry needs the real transaction reference. Nothing here can be confirmed by the client.',
      body: `<form method="post" action="/admin/payments">
        ${UI.csrfInput(ctx.csrf)}
        <div class="form-grid">
          <label class="field span-2">
            <span class="field-label">Order <em>*</em></span>
            <select class="input" name="order_id" required>
              <option value="">Choose an order</option>
              ${orders
                .map(
                  (o) =>
                    `<option value="${o.id}" ${o.id === orderId ? 'selected' : ''}>${esc(o.code)} · ${esc(o.client_name)} · ${esc(
                      o.title
                    )} · due ${U.moneyPlain(Math.max(Number(o.total) - Number(o.paid), 0))}</option>`
                )
                .join('')}
            </select>
          </label>
          ${UI.field({ label: 'Amount received', name: 'amount', value: due ? U.moneyPlain(due) : '', required: true, attrs: 'inputmode="decimal"', hint: due ? `Balance due on that order is ${U.money(due)}.` : '' })}
          ${UI.select({ label: 'Entry type', name: 'kind', value: 'payment', options: [['payment', 'Payment received'], ['refund', 'Refund to client']] })}
          ${UI.select({ label: 'Payment method', name: 'method', value: 'upi', options: U.PAYMENT_METHODS })}
          ${UI.select({ label: 'Status', name: 'status', value: 'success', options: [['success', 'Successful'], ['pending', 'Pending'], ['failed', 'Failed']] })}
          ${UI.field({ label: 'Payment date', name: 'paid_at', type: 'date', value: U.istDate() })}
          ${UI.field({ label: 'Reference / UTR', name: 'reference', required: true, placeholder: 'e.g. 4312XXXXXXXX or UPI ref', hint: 'From your bank statement or the UPI app. Required for manual entries.' })}
          ${UI.field({ label: 'Gateway transaction ID', name: 'gateway_txn_id', placeholder: 'Only if this came from the gateway' })}
          <div class="span-2">${UI.textarea({ label: 'Notes', name: 'notes', rows: 2 })}</div>
        </div>
        <div class="form-actions">
          <button class="btn btn-primary" type="submit">Save payment</button>
          <span class="form-note">A receipt PDF is generated for every successful payment.</span>
        </div>
      </form>`,
    });
    return R.html(
      UI.layout({
        title: 'Record payment',
        subtitle: 'Adds to the order, the invoice, the client history and revenue',
        active: 'payments',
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
  pattern: /^\/admin\/payments$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const f = ctx.fields;
    try {
      const orderId = Number(f.order_id);
      if (!orderId) throw new U.HttpError(400, 'Choose the order this payment belongs to.');
      const amount = U.parseMoney(f.amount, 'Amount');
      const kind = f.kind === 'refund' ? 'refund' : 'payment';
      if (kind === 'refund') {
        const net = (await D.orderMoney(orderId)).paid;
        if (amount > net) throw new U.HttpError(400, `Only ${U.money(net)} has been received on this order, so the refund cannot be more.`);
      }
      const result = (await Pay.recordPayment({
        orderId,
        amountPaise: amount,
        kind,
        method: f.method || 'upi',
        reference: U.str(f.reference, 120),
        gatewayTxnId: U.str(f.gateway_txn_id, 120) || null,
        status: ['success', 'pending', 'failed'].includes(f.status) ? f.status : 'success',
        paidAt: U.isDateStr(f.paid_at) ? f.paid_at : U.istDate(),
        notes: U.str(f.notes, 800),
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        source: 'manual',
        ip: ctx.ip,
      }));
      const message =
        result.receiptNumber
          ? `${kind === 'refund' ? 'Refund' : 'Payment'} of ${U.money(amount)} recorded. Receipt ${result.receiptNumber} generated.`
          : `Entry recorded with status ${f.status}. No receipt is generated for unsuccessful payments.`;
      return R.redirect(`/admin/orders/${orderId}`, { type: 'ok', message });
    } catch (err) {
      return R.redirect('/admin/payments/new', { type: 'error', message: err.message });
    }
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/payments\/(?<id>\d+)\/refund$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const payment = (await D.db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(ctx.params.id)));
    if (!payment) throw new U.HttpError(404, 'Payment not found');
    try {
      const amount = U.parseMoney(ctx.fields.amount, 'Refund amount');
      const net = (await D.orderMoney(payment.order_id)).paid;
      if (amount > net) throw new U.HttpError(400, `Only ${U.money(net)} is available to refund on this order.`);
      const result = (await Pay.recordPayment({
        orderId: payment.order_id,
        amountPaise: amount,
        kind: 'refund',
        method: payment.method,
        reference: `Refund of payment #${payment.id}`,
        status: 'success',
        paidAt: U.istDate(),
        notes: `Refund against payment #${payment.id}${payment.reference ? ` (${payment.reference})` : ''}`,
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        source: 'manual',
        ip: ctx.ip,
      }));
      return R.redirect(`/admin/orders/${payment.order_id}`, {
        type: 'ok',
        message: `Refund of ${U.money(amount)} recorded, receipt ${result.receiptNumber}.`,
      });
    } catch (err) {
      return R.redirect(`/admin/orders/${payment.order_id}`, { type: 'error', message: err.message });
    }
  },
});

/* -------------------------------------------------------------- receipts */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/receipts$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const rows = (await D.db
      .prepare(
        `SELECT r.id, r.number, r.created_at, p.amount_paise, p.kind, p.method, p.reference, p.status,
                o.code AS order_code, o.id AS order_id, c.name AS client_name
         FROM receipts r JOIN payments p ON p.id = r.payment_id
         JOIN orders o ON o.id = p.order_id JOIN clients c ON c.id = p.client_id
         ORDER BY r.id DESC LIMIT 300`
      )
      .all());
    const body = UI.card({
      title: 'Receipts',
      subtitle: 'Generated automatically for every successful payment and refund',
      body: UI.table({
        columns: [{ label: 'Receipt' }, { label: 'Client' }, { label: 'Order' }, { label: 'Date' }, { label: 'Amount', align: 'right' }, { label: '' }],
        rows: rows.map((r) => [
          `<span class="mono">${esc(r.number)}</span>`,
          esc(r.client_name),
          `<a class="mono small" href="/admin/orders/${r.order_id}">${esc(r.order_code)}</a>`,
          `<span class="small muted">${U.fmtDate(r.created_at)}</span>`,
          `<span class="num">${r.kind === 'refund' ? '-' : ''}${U.money(r.amount_paise)}</span>`,
          `<a class="btn btn-quiet btn-sm" href="/admin/receipts/${r.id}/pdf">PDF</a>`,
        ]),
        empty: 'No receipts yet. They appear when you record a payment.',
      }),
    });
    return R.html(
      UI.layout({
        title: 'Receipts',
        subtitle: 'Every receipt in the database',
        active: 'payments',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/receipts\/(?<id>\d+)\/pdf$/,
  auth: true,
  perm: 'payments',
  handler: async (ctx) => {
    const rec = (await D.db.prepare('SELECT * FROM receipts WHERE id = ?').get(Number(ctx.params.id)));
    if (!rec) throw new U.HttpError(404, 'Receipt not found');
    const buffer = await Pdf.receiptPdf(rec.id);
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'receipt.pdf_downloaded',
      entity: 'receipt',
      entityId: rec.id,
      detail: rec.number,
      ip: ctx.ip,
    }));
    return R.file(buffer, `${rec.number}.pdf`, 'application/pdf');
  },
});

module.exports = routes;
