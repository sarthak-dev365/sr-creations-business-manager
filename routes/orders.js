'use strict';

// PPT orders: create, edit, status, uploaded files, payment link control.

const fs = require('node:fs');
const path = require('node:path');
const D = require('../lib/db');
const U = require('../lib/util');
const UI = require('../lib/ui');
const P = require('../lib/perm');
const R = require('../lib/respond');
const Storage = require('../lib/storage');
const Pay = require('../lib/payments');

const { esc } = U;

async function clientOptions(selected) {
  const rows = (await D.db.prepare('SELECT id, code, name, mobile FROM clients ORDER BY name COLLATE NOCASE').all());
  return rows.map(
    (c) =>
      `<option value="${c.id}" ${String(selected) === String(c.id) ? 'selected' : ''}>${esc(c.name)} · ${esc(c.code)}${
        c.mobile ? ` · ${esc(c.mobile)}` : ''
      }</option>`
  ).join('');
}

async function orderForm(ctx, order = {}, { isEdit = false } = {}) {
  const today = U.istDate();
  const s = D.allSettings();
  return `<form method="post" action="${isEdit ? `/admin/orders/${order.id}` : '/admin/orders'}" id="order-form">
    ${UI.csrfInput(ctx.csrf)}
    <div class="form-grid">
      <label class="field span-2">
        <span class="field-label">Client <em>*</em></span>
        <select class="input" name="client_id" required>
          <option value="">Choose a client</option>
          ${(await clientOptions(order.client_id))}
        </select>
        <span class="field-hint">Not listed? <a href="/admin/clients/new">Add the client first</a>.</span>
      </label>
      ${UI.field({ label: 'PPT title', name: 'title', value: order.title || '', required: true, placeholder: 'Investor pitch deck for Q1' })}
      ${UI.field({ label: 'Number of slides', name: 'slides', type: 'number', value: order.slides || 12, min: 1, required: true })}
      ${UI.field({ label: 'Service package', name: 'package', value: order.package || '', placeholder: 'Premium 12-slide deck' })}
      ${UI.field({ label: 'Delivery deadline', name: 'delivery_date', type: 'date', value: order.delivery_date || '' })}
      <div class="span-2">${UI.textarea({ label: 'Project description', name: 'description', value: order.description || '', rows: 3, placeholder: 'What the client wants, brand notes, references' })}</div>
    </div>
    <fieldset class="mt-2">
      <legend>Amounts (INR)</legend>
      <div class="form-grid">
        ${UI.field({ label: 'Service amount', name: 'rate', value: isEdit ? U.moneyPlain(order.total_paise) : '', required: true, placeholder: '12500', attrs: 'data-calc="rate" inputmode="decimal"' })}
        ${UI.field({ label: 'Discount', name: 'discount', value: isEdit ? U.moneyPlain(order.discount_paise) : '', placeholder: '0', attrs: 'data-calc="discount" inputmode="decimal"' })}
        ${UI.field({ label: 'GST %', name: 'gst_rate', type: 'number', value: order.gst_rate !== undefined ? order.gst_rate : s.default_gst_rate, step: '0.01', min: 0, attrs: 'data-calc="gst"' })}
        <div class="field">
          <span class="field-label">Order total</span>
          <div class="input" id="order-total" style="background:#faf8f3;font-weight:600">₹0.00</div>
          <span class="field-hint">Service amount minus discount, plus GST. Invoices use this figure.</span>
        </div>
        ${UI.field({ label: 'Order date', name: 'order_date', type: 'date', value: order.order_date || today })}
        ${UI.select({
          label: 'Order status',
          name: 'status',
          value: order.status || 'Payment Pending',
          options: U.ORDER_STATUSES,
        })}
      </div>
    </fieldset>
    ${
      isEdit
        ? ''
        : `<fieldset>
      <legend>Advance received now (optional)</legend>
      <div class="form-grid">
        ${UI.field({ label: 'Advance amount', name: 'advance', placeholder: '0', attrs: 'inputmode="decimal"' })}
        ${UI.select({ label: 'Payment method', name: 'advance_method', value: 'upi', options: U.PAYMENT_METHODS })}
        <div class="span-2">${UI.field({
          label: 'Payment reference',
          name: 'advance_reference',
          placeholder: 'UTR or UPI reference',
          hint: 'Required when you enter an advance. It is stored on the payment and the receipt.',
        })}</div>
      </div>
    </fieldset>`
    }
    <div class="form-actions">
      <button class="btn btn-primary" type="submit">${isEdit ? 'Save order' : 'Create order and invoice'}</button>
      <a class="btn btn-quiet" href="${isEdit ? `/admin/orders/${order.id}` : '/admin/orders'}">Cancel</a>
      ${isEdit ? '' : '<span class="form-note">An invoice and a unique payment link are created automatically.</span>'}
    </div>
  </form>`;
}

const routes = [];

/* ------------------------------------------------------------------ list */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/orders$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const q = U.str(ctx.query.get('q'), 80);
    const status = U.str(ctx.query.get('status'), 40);
    const where = [];
    const args = [];
    if (q) {
      where.push('(o.title LIKE ? OR o.code LIKE ? OR c.name LIKE ?)');
      args.push(`%${q}%`, `%${q}%`, `%${q}%`);
    }
    if (status) {
      where.push('o.status = ?');
      args.push(status);
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const rows = (await D.db
      .prepare(
        `SELECT o.*, c.name AS client_name, c.mobile AS client_mobile,
           COALESCE(i.total_paise, o.total_paise) AS invoice_total,
           COALESCE((SELECT SUM(CASE WHEN p.status='success' THEN (CASE WHEN p.kind='payment' THEN p.amount_paise ELSE -p.amount_paise END) ELSE 0 END) FROM payments p WHERE p.order_id=o.id),0) AS paid
         FROM orders o JOIN clients c ON c.id = o.client_id
         LEFT JOIN invoices i ON i.order_id = o.id
         ${clause} ORDER BY o.id DESC LIMIT 200`
      )
      .all(...args));
    const counts = (await D.db.prepare('SELECT status, COUNT(*) AS c FROM orders GROUP BY status').all());
    const countMap = Object.fromEntries(counts.map((r) => [r.status, Number(r.c)]));
    const totalOpen = rows.filter((o) => !U.COMPLETED_STATUSES.includes(o.status) && o.status !== 'Cancelled').length;

    const body = `<div class="toolbar">
        <form class="search-form" method="get" action="/admin/orders">
          <input class="input" name="q" value="${esc(q)}" placeholder="Search order ID, title or client">
          <button class="btn btn-secondary" type="submit">${UI.icon('search')} Search</button>
        </form>
        <a class="btn btn-primary" href="/admin/orders/new">${UI.icon('plus')} New order</a>
      </div>
      <div class="chip-row mb-2">
        <a class="chip ${!status ? 'is-active' : ''}" href="/admin/orders">All (${rows.length})</a>
        ${U.ORDER_STATUSES.map(
          (s) =>
            `<a class="chip ${status === s ? 'is-active' : ''}" href="/admin/orders?status=${encodeURIComponent(s)}">${esc(s)} (${countMap[s] || 0})</a>`
        ).join('')}
      </div>
      ${UI.card({
        title: `${rows.length} order${rows.length === 1 ? '' : 's'}`,
        subtitle: `${totalOpen} still open`,
        body: UI.table({
          columns: [
            { label: 'Order' },
            { label: 'Client' },
            { label: 'Status' },
            { label: 'Slides', align: 'right' },
            { label: 'Total', align: 'right' },
            { label: 'Paid', align: 'right' },
            { label: 'Due', align: 'right' },
            { label: 'Deadline' },
          ],
          rows: rows.map((o) => {
            const total = Number(o.invoice_total || 0);
            const due = Math.max(total - Number(o.paid), 0);
            return [
              `<a class="row-link" href="/admin/orders/${o.id}">${esc(o.title)}</a><span class="cell-sub">${esc(o.code)}</span>`,
              `<a href="/admin/clients/${o.client_id}">${esc(o.client_name)}</a>`,
              UI.statusBadge(o.status),
              `<span class="num">${o.slides}</span>`,
              `<span class="num">${U.money(total)}</span>`,
              `<span class="num">${U.money(o.paid)}</span>`,
              `<span class="num">${due > 0 ? `<strong style="color:var(--red)">${U.money(due)}</strong>` : U.money(0)}</span>`,
              `<span class="small muted">${o.delivery_date ? U.fmtDate(o.delivery_date) : '—'}</span>`,
            ];
          }),
          empty: 'No orders yet. Create your first PPT order.',
        }),
      })}`;
    return R.html(
      UI.layout({
        title: 'PPT orders',
        subtitle: 'Every deck you are producing and what it has earned',
        active: 'orders',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body,
      })
    );
  },
});

/* ------------------------------------------------------------------- new */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/orders\/new$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const clientCount = Number((await D.db.prepare('SELECT COUNT(*) AS c FROM clients').get()).c);
    if (!clientCount) {
      return R.html(
        UI.layout({
          title: 'New PPT order',
          subtitle: 'Add a client first',
          active: 'orders',
          admin: ctx.admin,
          csrf: ctx.csrf,
          flash: ctx.flash,
          body: UI.emptyState({
            title: 'No clients yet',
            text: 'An order belongs to a client. Add your first client, then come back here.',
            action: '<a class="btn btn-primary mt-1" href="/admin/clients/new">Add a client</a>',
          }),
        })
      );
    }
    const clientId = Number(ctx.query.get('client_id') || 0) || '';
    return R.html(
      UI.layout({
        title: 'New PPT order',
        subtitle: 'Order ID, invoice and payment link are generated on save',
        active: 'orders',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: UI.card({ title: 'Order details', body: (await orderForm(ctx, { client_id: clientId })) }),
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const f = ctx.fields;
    const clientId = Number(f.client_id);
    try {
      const client = (await D.db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId));
      if (!client) throw new U.HttpError(400, 'Choose a client for this order.');
      const title = U.str(f.title, 160);
      U.require_({ 'PPT title': title });
      const slides = Math.max(1, Math.min(2000, Number(f.slides) || 1));
      const rate = U.parseMoney(f.rate, 'Service amount');
      const discount = U.parseMoney(f.discount, 'Discount');
      const gstRate = Math.max(0, Math.min(100, Number(f.gst_rate) || 0));
      if (rate <= 0) throw new U.HttpError(400, 'Enter the service amount.');
      if (discount > rate) throw new U.HttpError(400, 'The discount cannot be more than the service amount.');
      const taxable = rate - discount;
      const gst = Math.round((taxable * gstRate) / 100);
      const total = taxable + gst;
      const orderDate = U.isDateStr(f.order_date) ? f.order_date : U.istDate();
      const deliveryDate = U.isDateStr(f.delivery_date) ? f.delivery_date : null;
      const status = U.ORDER_STATUSES.includes(f.status) ? f.status : 'Payment Pending';
      const advance = U.parseMoney(f.advance, 'Advance amount');
      if (advance > total) throw new U.HttpError(400, 'The advance cannot be more than the order total.');
      if (advance > 0 && !String(f.advance_reference || '').trim()) {
        throw new U.HttpError(400, 'Enter the reference number for the advance payment.');
      }

      const now = U.istStamp();
      const token = D.newToken();
      const result = (await D.tx(async () => {
        const code = (await D.nextOrderCode(orderDate));
        const info = (await D.db
          .prepare(
            `INSERT INTO orders(code, client_id, title, slides, description, package, order_date, delivery_date,
                                total_paise, discount_paise, gst_rate, status, payment_token, payment_token_active,
                                payment_token_issued_at, created_at, updated_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)`
          )
          .run(
            code,
            clientId,
            title,
            slides,
            U.str(f.description, 4000),
            U.str(f.package, 120),
            orderDate,
            deliveryDate,
            total,
            discount,
            gstRate,
            status,
            token,
            now,
            now,
            now
          ));
        const orderId = Number(info.lastInsertRowid);
        const number = (await D.nextInvoiceNumber(orderDate));
        (await D.db
          .prepare(
            `INSERT INTO invoices(number, order_id, client_id, invoice_date, due_date, subtotal_paise, discount_paise,
                                  gst_rate, gst_paise, total_paise, notes, created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`
          )
          .run(
            number,
            orderId,
            clientId,
            orderDate,
            U.addDays(orderDate, 7),
            rate,
            discount,
            gstRate,
            gst,
            total,
            U.str(f.invoice_notes, 800),
            now
          ));
        (await D.logActivity({
          adminId: ctx.admin.id,
          actor: ctx.admin.email,
          action: 'order.created',
          entity: 'order',
          entityId: orderId,
          detail: `${code} · ${title} · ${U.money(total)}`,
          ip: ctx.ip,
        }));
        return { orderId, code, number };
      }));

      let flashMessage = `Order ${result.code} created with invoice ${result.number}.`;
      if (advance > 0) {
        const payment = (await Pay.recordPayment({
          orderId: result.orderId,
          amountPaise: advance,
          kind: 'payment',
          method: f.advance_method || 'upi',
          reference: U.str(f.advance_reference, 120),
          status: 'success',
          paidAt: orderDate,
          notes: 'Advance received at order creation',
          adminId: ctx.admin.id,
          actor: ctx.admin.email,
          source: 'manual',
          ip: ctx.ip,
        }));
        flashMessage += ` Advance ${U.money(advance)} recorded, receipt ${payment.receiptNumber}.`;
      }
      return R.redirect(`/admin/orders/${result.orderId}`, { type: 'ok', message: flashMessage });
    } catch (err) {
      return R.html(
        UI.layout({
          title: 'New PPT order',
          subtitle: 'Fix the problem below and save again',
          active: 'orders',
          admin: ctx.admin,
          csrf: ctx.csrf,
          flash: { type: 'error', message: err.message },
          body: UI.card({ title: 'Order details', body: (await orderForm(ctx, { ...f, client_id: clientId })) }),
        }),
        { status: err.status || 400 }
      );
    }
  },
});

/* ---------------------------------------------------------------- detail */

routes.push({
  method: 'GET',
  pattern: /^\/admin\/orders\/(?<id>\d+)$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const order = (await D.db
      .prepare(
        `SELECT o.*, c.name AS client_name, c.mobile AS client_mobile, c.email AS client_email, c.code AS client_code,
                c.lead_source
         FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?`
      )
      .get(id));
    if (!order) throw new U.HttpError(404, 'Order not found');
    const invoice = (await D.db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(id));
    const money = (await D.orderMoney(id));
    const payments = (await D.db
      .prepare(
        `SELECT p.*, r.id AS receipt_id, r.number AS receipt_number
         FROM payments p LEFT JOIN receipts r ON r.payment_id = p.id
         WHERE p.order_id = ? ORDER BY p.paid_at DESC, p.id DESC`
      )
      .all(id));
    const files = (await D.db.prepare('SELECT * FROM order_files WHERE order_id = ? ORDER BY id DESC').all(id));
    const refFiles = files.filter((f) => f.kind === 'reference');
    const finalFiles = files.filter((f) => f.kind === 'final');
    const timeline = (await D.db
      .prepare(
        `SELECT * FROM activity_log WHERE entity = 'order' AND entity_id = ? OR (entity = 'payment' AND entity_id IN (SELECT CAST(id AS TEXT) FROM payments WHERE order_id = ?))
         ORDER BY id DESC LIMIT 25`
      )
      .all(String(id), id));
    const payUrl = `${ctx.baseUrl}/pay/${order.payment_token}`;
    const linkActive = Number(order.payment_token_active) === 1;

    const body = `<div class="stats">
      ${UI.stat({ label: 'Order total', value: U.money(money.total), hint: `${order.slides} slides · ${esc(order.package || 'no package')}`, icon: 'invoices' })}
      ${UI.stat({ label: 'Paid', value: U.money(money.paid), hint: payments.filter((p) => p.status === 'success').length + ' payment(s)', icon: 'payments', tone: 'green' })}
      ${UI.stat({ label: 'Balance due', value: U.money(Math.max(money.due, 0)), hint: money.due <= 0 ? 'Fully paid' : 'Collect from client', icon: 'clock', tone: money.due > 0 ? 'amber' : '' })}
      ${UI.stat({ label: 'Status', value: `<span style="font-size:16px">${UI.statusBadge(order.status)}</span>`, hint: `Delivery ${order.delivery_date ? U.fmtDate(order.delivery_date) : 'not set'}`, icon: 'orders' })}
    </div>

    <div class="grid grid-main">
      ${UI.card({
        title: 'Order details',
        subtitle: `${order.code} · created ${U.fmtDate(order.created_at)}`,
        actions: `<a class="btn btn-secondary btn-sm" href="/admin/orders/${order.id}/edit">Edit</a>`,
        body: `${UI.kv([
          ['Client', `<a class="row-link" href="/admin/clients/${order.client_id}">${esc(order.client_name)}</a><span class="cell-sub">${esc(order.client_code)} · ${esc(order.lead_source)}</span>`],
          ['PPT title', esc(order.title)],
          ['Slides', String(order.slides)],
          ['Package', order.package ? esc(order.package) : '<span class="muted">—</span>'],
          ['Order date', U.fmtDate(order.order_date)],
          ['Delivery deadline', order.delivery_date ? U.fmtDate(order.delivery_date) : '<span class="muted">Not set</span>'],
          ['Invoice', invoice ? `<a class="row-link mono" href="/admin/invoices/${invoice.id}">${esc(invoice.number)}</a>` : '<span class="muted">None</span>'],
        ])}
        ${order.description ? `<div class="divider"></div><p class="small muted" style="white-space:pre-wrap">${esc(order.description)}</p>` : ''}`,
      })}
      ${UI.card({
        title: 'Update status',
        subtitle: 'Clients see the status on their payment page',
        body: `<form method="post" action="/admin/orders/${order.id}/status">
          ${UI.csrfInput(ctx.csrf)}
          ${UI.select({ label: 'Order status', name: 'status', value: order.status, options: U.ORDER_STATUSES })}
          <div class="form-actions"><button class="btn btn-primary btn-sm" type="submit">Save status</button></div>
        </form>
        <div class="divider"></div>
        <p class="small muted">The delivered PPT file becomes downloadable by the client only when the status is <strong>Delivered</strong>.</p>`,
      })}
    </div>

    <div class="grid grid-main mt-2">
      ${UI.card({
        title: 'Client payment link',
        subtitle: linkActive ? 'Active · anyone with this link can see this order only' : 'Revoked · the link no longer opens',
        actions: `<span class="badge badge-${linkActive ? 'green' : 'red'}">${linkActive ? 'Active' : 'Revoked'}</span>`,
        body: `<div class="link-box">
            <input id="pay-url" value="${esc(payUrl)}" readonly data-select>
            <button class="btn btn-secondary btn-sm" type="button" data-copy="#pay-url">${UI.icon('copy')} Copy</button>
            <a class="btn btn-secondary btn-sm" href="${esc(payUrl)}" target="_blank" rel="noopener">Open</a>
          </div>
          <div class="inline-actions mt-2">
            <a class="btn btn-secondary btn-sm" target="_blank" rel="noopener" href="${esc(
              UI.waLink(
                order.client_mobile,
                `Hello ${order.client_name}, here is the payment page for ${order.code} (${order.title}). Amount due ${U.money(
                  Math.max(money.due, 0)
                )}: ${payUrl}`
              )
            )}">${UI.icon('whatsapp')} Send on WhatsApp</a>
            <form method="post" action="/admin/orders/${order.id}/link/reissue">
              ${UI.csrfInput(ctx.csrf)}
              <button class="btn btn-quiet btn-sm" type="submit">Reissue new link</button>
            </form>
            ${
              linkActive
                ? `<form method="post" action="/admin/orders/${order.id}/link/revoke">
                     ${UI.csrfInput(ctx.csrf)}
                     <button class="btn btn-danger btn-sm" type="submit">Revoke link</button>
                   </form>`
                : ''
            }
          </div>`,
      })}
      ${UI.card({
        title: 'Invoice',
        subtitle: invoice ? `${invoice.number} · ${U.fmtDate(invoice.invoice_date)}` : 'Not generated',
        body: invoice
          ? `<div class="inline-actions">
              <a class="btn btn-primary btn-sm" href="/admin/invoices/${invoice.id}/pdf">${UI.icon('download')} Download PDF</a>
              <a class="btn btn-secondary btn-sm" href="/admin/invoices/${invoice.id}?print=1" target="_blank" rel="noopener">Print view</a>
              <a class="btn btn-secondary btn-sm" target="_blank" rel="noopener" href="${esc(
                UI.waLink(
                  order.client_mobile,
                  `Hello ${order.client_name}, invoice ${invoice.number} for ${order.title} (${order.code}) is ready. Total ${U.money(
                    invoice.total_paise
                  )}, balance ${U.money(Math.max(money.due, 0))}. View it here: ${payUrl}`
                )
              )}">${UI.icon('whatsapp')} Share</a>
            </div>
            <div class="divider"></div>
            ${UI.kv([
              ['Total', U.money(invoice.total_paise)],
              ['Discount', U.money(invoice.discount_paise)],
              ['GST', `${Number(invoice.gst_rate)}% · ${U.money(invoice.gst_paise)}`],
              ['Due date', invoice.due_date ? U.fmtDate(invoice.due_date) : '—'],
            ])}`
          : '<p class="muted small">No invoice on this order.</p>',
      })}
    </div>

    <div class="grid grid-main mt-2">
      ${UI.card({
        title: 'Payments',
        subtitle: 'Successful, failed and refunded entries are all kept',
        actions: `<a class="btn btn-primary btn-sm" href="/admin/payments/new?order_id=${order.id}">${UI.icon('plus')} Record payment</a>`,
        body: UI.table({
          columns: [{ label: 'Date' }, { label: 'Type' }, { label: 'Method' }, { label: 'Reference' }, { label: 'Amount', align: 'right' }, { label: '' }],
          rows: payments.map((p) => [
            `<span class="small nowrap">${U.fmtDate(p.paid_at)}</span>`,
            `${p.kind === 'refund' ? '<span class="badge badge-red">Refund</span>' : p.status === 'success' ? '<span class="badge badge-green">Payment</span>' : `<span class="badge badge-amber">${esc(p.status)}</span>`}`,
            esc(p.method),
            `<span class="mono small">${esc(p.reference || p.gateway_txn_id || '—')}</span>`,
            `<span class="num">${p.kind === 'refund' ? '-' : ''}${U.money(p.amount_paise)}</span>`,
            `<span class="inline-actions nowrap">${
              p.receipt_id ? `<a class="btn btn-quiet btn-sm" href="/admin/receipts/${p.receipt_id}/pdf">Receipt</a>` : ''
            }${
              p.kind === 'payment' && p.status === 'success'
                ? `<form method="post" action="/admin/payments/${p.id}/refund">${UI.csrfInput(ctx.csrf)}
                     <input type="hidden" name="amount" value="${U.moneyPlain(p.amount_paise)}">
                     <button class="btn btn-quiet btn-sm" type="submit" data-confirm="Record a refund for this payment?">Refund</button></form>`
                : ''
            }</span>`,
          ]),
          empty: 'No payments recorded yet.',
        }),
      })}
      ${UI.card({
        title: 'Files',
        subtitle: 'References in, final deck out',
        body: `<h3 class="small strong mb-1">Reference files</h3>
          ${
            refFiles.length
              ? `<ul class="doc-list">${refFiles
                  .map(
                    (f) => `<li><span class="doc-icon">${UI.icon('box')}</span>
                      <span class="doc-name"><a class="row-link" href="/admin/files/${f.id}">${esc(f.original_name)}</a>
                      <small>${U.bytesLabel(f.size)} · ${U.fmtDate(f.uploaded_at)}</small></span>
                      <form method="post" action="/admin/files/${f.id}/delete">${UI.csrfInput(ctx.csrf)}
                        <button class="btn btn-quiet btn-sm" type="submit">Remove</button></form></li>`
                  )
                  .join('')}</ul>`
              : '<p class="small muted">No reference files.</p>'
          }
          <form method="post" action="/admin/orders/${order.id}/files" enctype="multipart/form-data" class="mt-1" data-direct-upload>
            ${UI.csrfInput(ctx.csrf)}
            <input type="hidden" name="kind" value="reference">
            <input type="hidden" name="storage_key" value="">
            <input type="hidden" name="original_name" value="">
            <input type="hidden" name="mime" value="">
            <input type="hidden" name="size" value="">
            <div class="inline-actions">
              <input class="input" type="file" name="file" required style="max-width:230px">
              <button class="btn btn-secondary btn-sm" type="submit">Upload reference</button>
            </div>
          </form>
          <div class="divider"></div>
          <h3 class="small strong mb-1">Final PPT file</h3>
          ${
            finalFiles.length
              ? `<ul class="doc-list">${finalFiles
                  .map(
                    (f) => `<li><span class="doc-icon">${UI.icon('box')}</span>
                      <span class="doc-name"><a class="row-link" href="/admin/files/${f.id}">${esc(f.original_name)}</a>
                      <small>${U.bytesLabel(f.size)} · ${U.fmtDate(f.uploaded_at)}</small></span>
                      <form method="post" action="/admin/files/${f.id}/delete">${UI.csrfInput(ctx.csrf)}
                        <button class="btn btn-quiet btn-sm" type="submit">Remove</button></form></li>`
                  )
                  .join('')}</ul>`
              : '<p class="small muted">No final file uploaded yet.</p>'
          }
          <form method="post" action="/admin/orders/${order.id}/files" enctype="multipart/form-data" class="mt-1">
            ${UI.csrfInput(ctx.csrf)}
            <input type="hidden" name="kind" value="final">
            <input type="hidden" name="storage_key" value="">
            <input type="hidden" name="original_name" value="">
            <input type="hidden" name="mime" value="">
            <input type="hidden" name="size" value="">
            <div class="inline-actions">
              <input class="input" type="file" name="file" required style="max-width:230px">
              <button class="btn btn-secondary btn-sm" type="submit">Upload final file</button>
            </div>
          </form>
          <p class="small muted mt-1">${
            order.status === 'Delivered'
              ? 'Status is Delivered, so the client can download the final file from their link.'
              : 'The client can download the final file only after you set the status to Delivered.'
          }</p>`,
      })}
    </div>

    ${UI.card({
      title: 'Order history',
      subtitle: 'Every change recorded against this order',
      cls: 'mt-2',
      body: timeline.length
        ? `<ul class="timeline">${timeline
            .map(
              (t) => `<li><div class="tl-title">${esc(t.action.replace(/[._]/g, ' '))}</div>
              <div class="tl-meta">${U.fmtStamp(t.ts)} · ${esc(t.actor)}${t.detail ? ` · ${esc(t.detail)}` : ''}</div></li>`
            )
            .join('')}</ul>`
        : '<p class="small muted">No history yet.</p>',
    })}`;

    return R.html(
      UI.layout({
        title: order.title,
        subtitle: `${order.code} · ${order.client_name}`,
        active: 'orders',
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
  pattern: /^\/admin\/orders\/(?<id>\d+)\/edit$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const order = (await D.db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(ctx.params.id)));
    if (!order) throw new U.HttpError(404, 'Order not found');
    return R.html(
      UI.layout({
        title: `Edit ${order.code}`,
        subtitle: order.title,
        active: 'orders',
        admin: ctx.admin,
        csrf: ctx.csrf,
        flash: ctx.flash,
        body: UI.card({
          title: 'Order details',
          subtitle: 'Changing the amount updates the invoice total',
          body: (await orderForm(ctx, order, { isEdit: true })),
        }),
      })
    );
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders\/(?<id>\d+)$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const order = (await D.db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    if (!order) throw new U.HttpError(404, 'Order not found');
    const f = ctx.fields;
    try {
      const rate = U.parseMoney(f.rate, 'Service amount');
      const discount = U.parseMoney(f.discount, 'Discount');
      const gstRate = Math.max(0, Math.min(100, Number(f.gst_rate) || 0));
      if (rate <= 0) throw new U.HttpError(400, 'Enter the service amount.');
      if (discount > rate) throw new U.HttpError(400, 'The discount cannot be more than the service amount.');
      const gst = Math.round(((rate - discount) * gstRate) / 100);
      const total = rate - discount + gst;
      const paid = (await D.orderMoney(id)).paid;
      if (total < paid) {
        throw new U.HttpError(400, `The client has already paid ${U.money(paid)}. The total cannot be lower than that.`);
      }
      (await D.tx(async () => {
        (await D.db
          .prepare(
            `UPDATE orders SET client_id=?, title=?, slides=?, description=?, package=?, order_date=?, delivery_date=?,
                               total_paise=?, discount_paise=?, gst_rate=?, status=?, updated_at=? WHERE id=?`
          )
          .run(
            Number(f.client_id) || order.client_id,
            U.str(f.title, 160) || order.title,
            Math.max(1, Number(f.slides) || 1),
            U.str(f.description, 4000),
            U.str(f.package, 120),
            U.isDateStr(f.order_date) ? f.order_date : order.order_date,
            U.isDateStr(f.delivery_date) ? f.delivery_date : null,
            total,
            discount,
            gstRate,
            U.ORDER_STATUSES.includes(f.status) ? f.status : order.status,
            U.istStamp(),
            id
          ));
        (await D.db
          .prepare(
            `UPDATE invoices SET subtotal_paise=?, discount_paise=?, gst_rate=?, gst_paise=?, total_paise=? WHERE order_id=?`
          )
          .run(rate, discount, gstRate, gst, total, id));
      }));
      (await D.logActivity({
        adminId: ctx.admin.id,
        actor: ctx.admin.email,
        action: 'order.updated',
        entity: 'order',
        entityId: id,
        detail: `${order.code} · total ${U.money(total)}`,
        ip: ctx.ip,
      }));
      return R.redirect(`/admin/orders/${id}`, { type: 'ok', message: 'Order updated.' });
    } catch (err) {
      return R.html(
        UI.layout({
          title: `Edit ${order.code}`,
          subtitle: 'Fix the problem and save again',
          active: 'orders',
          admin: ctx.admin,
          csrf: ctx.csrf,
          flash: { type: 'error', message: err.message },
          body: UI.card({ title: 'Order details', body: (await orderForm(ctx, { ...order, ...f, id }, { isEdit: true })) }),
        }),
        { status: err.status || 400 }
      );
    }
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders\/(?<id>\d+)\/status$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const order = (await D.db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    if (!order) throw new U.HttpError(404, 'Order not found');
    const status = String(ctx.fields.status || '');
    if (!U.ORDER_STATUSES.includes(status)) {
      return R.redirect(`/admin/orders/${id}`, { type: 'error', message: 'Pick a valid status.' });
    }
    (await D.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, U.istStamp(), id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'order.status_changed',
      entity: 'order',
      entityId: id,
      detail: `${order.status} → ${status}`,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/orders/${id}`, { type: 'ok', message: `Status set to ${status}.` });
  },
});

/* ----------------------------------------------------------------- files */

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders\/(?<id>\d+)\/files$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const order = (await D.db.prepare('SELECT * FROM orders WHERE id = ?').get(id));
    if (!order) throw new U.HttpError(404, 'Order not found');
    const kind = ctx.fields.kind === 'final' ? 'final' : 'reference';
    const upload = ctx.files.find((f) => f.field === 'file');
    const directKey = U.str(ctx.fields.storage_key, 300);
    let stored;
    let original;
    let mime;
    let size;
    if (directKey) {
      // The browser uploaded straight to storage and posted the key back.
      if (!(await Storage.exists(directKey))) {
        return R.redirect(`/admin/orders/${id}`, {
          type: 'error',
          message: 'The upload did not reach storage. Please try again.',
        });
      }
      stored = directKey;
      original = U.str(ctx.fields.original_name, 200) || 'file';
      mime = U.str(ctx.fields.mime, 120) || 'application/octet-stream';
      size = Math.max(0, Number(ctx.fields.size) || 0);
    } else {
      if (!upload) return R.redirect(`/admin/orders/${id}`, { type: 'error', message: 'Choose a file to upload.' });
      stored = Storage.makeKey({ prefix: `${order.code}-${kind}`, filename: upload.filename, scope: `orders/${id}` });
      await Storage.put(stored, upload.data, upload.mime);
      original = upload.filename;
      mime = upload.mime;
      size = upload.size;
    }
    (await D.db
      .prepare(
        'INSERT INTO order_files(order_id, kind, original_name, stored_name, mime, size, uploaded_at, uploaded_by) VALUES(?,?,?,?,?,?,?,?)'
      )
      .run(id, kind, original, stored, mime, size, U.istStamp(), ctx.admin.id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: `order.file_uploaded.${kind}`,
      entity: 'order',
      entityId: id,
      detail: `${original} (${U.bytesLabel(size)})`,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/orders/${id}`, { type: 'ok', message: `${kind === 'final' ? 'Final file' : 'Reference file'} uploaded.` });
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/admin\/files\/(?<id>\d+)$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const f = (await D.db.prepare('SELECT * FROM order_files WHERE id = ?').get(Number(ctx.params.id)));
    if (!f) throw new U.HttpError(404, 'File not found');
    if (Storage.MODE === 'supabase') {
      return R.redirect(await Storage.signedUrl(f.stored_name, 300, f.original_name));
    }
    if (!(await Storage.exists(f.stored_name))) throw new U.HttpError(404, 'That file is missing from storage.');
    return R.file(await Storage.read(f.stored_name), f.original_name, f.mime || 'application/octet-stream');
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/files\/(?<id>\d+)\/delete$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    if (!P.canDelete(ctx.admin)) {
      return R.redirect('/admin/orders', { type: 'error', message: 'Your role cannot delete files.' });
    }
    const f = (await D.db.prepare('SELECT * FROM order_files WHERE id = ?').get(Number(ctx.params.id)));
    if (!f) throw new U.HttpError(404, 'File not found');
    try {
      await Storage.remove(f.stored_name);
    } catch (_) {
      /* already gone */
    }
    (await D.db.prepare('DELETE FROM order_files WHERE id = ?').run(f.id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'order.file_deleted',
      entity: 'order',
      entityId: f.order_id,
      detail: f.original_name,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/orders/${f.order_id}`, { type: 'ok', message: 'File removed.' });
  },
});

/* ---------------------------------------------------------- payment link */

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders\/(?<id>\d+)\/link\/revoke$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    (await D.db.prepare('UPDATE orders SET payment_token_active = 0, updated_at = ? WHERE id = ?').run(U.istStamp(), id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'order.link_revoked',
      entity: 'order',
      entityId: id,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/orders/${id}`, { type: 'ok', message: 'Payment link revoked. The old URL no longer opens.' });
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/admin\/orders\/(?<id>\d+)\/link\/reissue$/,
  auth: true,
  perm: 'orders',
  handler: async (ctx) => {
    const id = Number(ctx.params.id);
    const token = D.newToken();
    (await D.db
      .prepare('UPDATE orders SET payment_token = ?, payment_token_active = 1, payment_token_issued_at = ?, updated_at = ? WHERE id = ?')
      .run(token, U.istStamp(), U.istStamp(), id));
    (await D.logActivity({
      adminId: ctx.admin.id,
      actor: ctx.admin.email,
      action: 'order.link_reissued',
      entity: 'order',
      entityId: id,
      ip: ctx.ip,
    }));
    return R.redirect(`/admin/orders/${id}`, { type: 'ok', message: 'New payment link issued. Share the new URL.' });
  },
});

/* ------------------------------------------------------- direct uploads */

// The browser asks for a one-time upload URL here, uploads the file straight to
// storage, then posts the key back to the form. Nothing large passes through
// the app, which keeps it inside serverless request limits.
routes.push({
  method: 'POST',
  pattern: /^\/admin\/uploads\/sign$/,
  auth: true,
  handler: async (ctx) => {
    const purpose = U.str(ctx.fields.purpose, 40) || 'order-file';
    const needs = purpose === 'expense-document' ? 'expenses' : 'orders';
    if (!P.canAccess(ctx.admin, needs)) throw new U.HttpError(403, 'Your role cannot upload files for that section.');
    const filename = U.str(ctx.fields.filename, 200) || 'file';
    const mime = U.str(ctx.fields.mime, 120);
    const size = Math.max(0, Number(ctx.fields.size) || 0);
    if (size > 25 * 1024 * 1024) throw new U.HttpError(413, 'Files are limited to 25 MB each.');
    const scope = purpose === 'expense-document' ? 'expenses' : 'orders';
    const key = Storage.makeKey({ prefix: purpose, filename, scope });
    const signed = await Storage.signUpload({ key, mime });
    return R.json(signed);
  },
});

module.exports = routes;
