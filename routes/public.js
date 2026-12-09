'use strict';

// The public side: one client portal per order, reached only with an
// unguessable token, plus the ReservePay webhook and small utility routes.
// Nothing here can reach admin data, other clients, or financial records.

const fs = require('node:fs');
const path = require('node:path');
const D = require('../lib/db');
const U = require('../lib/util');
const UI = require('../lib/ui');
const R = require('../lib/respond');
const Pdf = require('../lib/pdf');
const QR = require('../lib/qr');
const GW = require('../lib/gateway');
const Storage = require('../lib/storage');

const { esc } = U;
const routes = [];

async function loadOrderByToken(token) {
  if (!token || String(token).length < 20) return null;
  return (await D.db
    .prepare(
      `SELECT o.*, c.name AS client_name, c.mobile AS client_mobile, c.email AS client_email, c.code AS client_code
       FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.payment_token = ?`
    )
    .get(String(token)));
}

function portalError(status, title, message) {
  return R.html(
    UI.publicLayout({
      title,
      body: `<div class="pay-hero" style="text-align:center">
        <div class="kicker">${esc(title)}</div>
        <h2 style="font-family:var(--font-display);font-size:24px;margin:10px 0 6px">${esc(title)}</h2>
        <p class="sub">${esc(message)}</p>
      </div>`,
    }),
    { status }
  );
}

/* --------------------------------------------------------------- portal */

routes.push({
  method: 'GET',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})$/,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order) return portalError(404, 'Link not found', 'This payment link is not valid. Ask us to send a fresh one.');
    if (Number(order.payment_token_active) !== 1) {
      return portalError(
        410,
        'This link is no longer active',
        'The link was revoked by SR Creations. Message us and we will send a new one.'
      );
    }
    const invoice = (await D.db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(order.id));
    const money = (await D.orderMoney(order.id));
    const qr = QR.qrInfo();
    const gw = GW.status();
    const receipts = (await D.db
      .prepare(
        `SELECT r.id, r.number, r.created_at, p.amount_paise, p.kind, p.method, p.reference
         FROM receipts r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = ? ORDER BY r.id DESC`
      )
      .all(order.id));
    const finalFiles = (await D.db
      .prepare("SELECT * FROM order_files WHERE order_id = ? AND kind = 'final' ORDER BY id DESC")
      .all(order.id));
    const delivered = order.status === 'Delivered';
    const upiLink = QR.upiIntent({ amountPaise: Math.max(money.due, 0), note: order.code });
    const claim = (await D.db
      .prepare("SELECT * FROM payment_claims WHERE order_id = ? ORDER BY id DESC LIMIT 1")
      .get(order.id));

    const headline = money.due > 0 ? Math.max(money.due, 0) : money.total;
    const body = `<section class="pay-hero">
      <div class="kicker">${money.due > 0 ? 'Amount due' : 'Order total, paid in full'}</div>
      <div class="amount">${U.money(headline)}</div>
      <p class="sub">${esc(order.title)} · ${esc(order.client_name)}</p>
      <div class="pay-split">
        <div><span>Order ID</span><strong class="mono" style="font-size:13px">${esc(order.code)}</strong></div>
        <div><span>Invoice</span><strong class="mono" style="font-size:13px">${invoice ? esc(invoice.number) : 'Not issued'}</strong></div>
        <div><span>Status</span><strong>${UI.statusBadge(order.status)}</strong></div>
        <div><span>Order total</span><strong>${U.money(money.total)}</strong></div>
        <div><span>Paid</span><strong>${U.money(money.paid)}</strong></div>
        <div><span>Remaining</span><strong>${U.money(Math.max(money.due, 0))}</strong></div>
      </div>
    </section>

    ${
      money.due > 0
        ? `<section class="card mb-2">
      <div class="card-head"><div><h2>Pay by UPI</h2><p>Scan with any UPI app, or use the button on your phone.</p></div>
        <span class="badge badge-gold">Official QR</span></div>
      <div class="card-body">
        <div class="pay-qr">
          <span class="qr-frame"><img src="/qr/upi-qr-original.jpg" alt="SR Creations UPI QR code" width="236" height="219"></span>
          <p class="qr-note">This is the original SR Creations payment QR, shown exactly as supplied.</p>
        </div>
        ${
          qr.decoded
            ? `<div class="mt-2" style="text-align:center">
                 <div class="doc-label">UPI ID</div>
                 <div class="copy-row" style="justify-content:center">
                   <span class="copy-value" id="upi-id">${esc(qr.upiId)}</span>
                   <button class="btn btn-secondary btn-sm" type="button" data-copy="#upi-id">Copy UPI ID</button>
                 </div>
               </div>`
            : ''
        }
        <div class="pay-actions">
          ${upiLink && /android|iphone|ipad/i.test(String(ctx.req.headers['user-agent'] || ''))
            ? `<a class="btn btn-primary" href="${esc(upiLink)}">Open UPI app with amount filled</a>`
            : ''}
          <a class="btn btn-secondary" href="/qr/upi-qr-original.jpg" download>Download QR code</a>
          ${
            gw.connected
              ? `<a class="btn btn-secondary" href="/pay/${esc(order.payment_token)}/checkout">Pay online with card or UPI</a>`
              : `<button class="btn btn-secondary" type="button" disabled>Online card checkout not available yet</button>
                 <p class="small muted" style="text-align:center">Card and online UPI checkout is not switched on. Scan the QR above and we will confirm your payment.</p>`
          }
        </div>
      </div>
    </section>`
        : `<div class="pill-note" style="margin-bottom:16px">${UI.icon('check')}<span>Payment received in full. Thank you.</span></div>`
    }

    <section class="card mb-2">
      <div class="card-head"><div><h2>Your documents</h2><p>Invoice, receipts and delivered files.</p></div></div>
      <div class="card-body">
        <ul class="doc-list">
          ${
            invoice
              ? `<li><span class="doc-icon">${UI.icon('invoices')}</span>
                   <span class="doc-name">Invoice ${esc(invoice.number)}
                     <small>${U.fmtDate(invoice.invoice_date)} · ${U.money(invoice.total_paise)}</small></span>
                   <a class="btn btn-secondary btn-sm" href="/pay/${esc(order.payment_token)}/invoice.pdf">Download</a></li>`
              : '<li><span class="small muted">No invoice issued yet.</span></li>'
          }
          ${receipts
            .map(
              (r) => `<li><span class="doc-icon">${UI.icon('payments')}</span>
                <span class="doc-name">Receipt ${esc(r.number)}
                  <small>${U.fmtDate(r.created_at)} · ${r.kind === 'refund' ? '-' : ''}${U.money(r.amount_paise)}</small></span>
                <a class="btn btn-secondary btn-sm" href="/pay/${esc(order.payment_token)}/receipts/${r.id}.pdf">Download</a></li>`
            )
            .join('')}
          ${
            delivered && finalFiles.length
              ? finalFiles
                  .map(
                    (f) => `<li><span class="doc-icon">${UI.icon('box')}</span>
                      <span class="doc-name">${esc(f.original_name)}
                        <small>Delivered file · ${U.bytesLabel(f.size)}</small></span>
                      <a class="btn btn-primary btn-sm" href="/pay/${esc(order.payment_token)}/files/${f.id}">Download</a></li>`
                  )
                  .join('')
              : ''
          }
        </ul>
        ${
          finalFiles.length && !delivered
            ? `<p class="small muted mt-1">Your finished presentation will appear here once the order is marked delivered.</p>`
            : ''
        }
      </div>
    </section>

    <section class="card">
      <div class="card-head"><div><h2>Order details</h2><p>What we are producing for you.</p></div></div>
      <div class="card-body">
        ${UI.kv([
          ['Client', esc(order.client_name)],
          ['Slides', String(order.slides)],
          ['Package', esc(order.package || '—')],
          ['Order date', U.fmtDate(order.order_date)],
          ['Delivery', order.delivery_date ? U.fmtDate(order.delivery_date) : 'To be confirmed'],
          ['Payment status', money.due <= 0 ? UI.badge('Paid', 'green') : money.paid > 0 ? UI.badge('Part paid', 'amber') : UI.badge('Unpaid', 'red')],
        ])}
        ${order.description ? `<div class="divider"></div><p class="small muted" style="white-space:pre-wrap">${esc(order.description)}</p>` : ''}
      </div>
    </section>

    ${
      money.due > 0
        ? `<section class="card mt-2">
      <div class="card-head"><div><h2>Already paid?</h2><p>Tell us the reference and we will verify it in our account.</p></div></div>
      <div class="card-body">
        ${
          claim && claim.status === 'pending'
            ? `<div class="pill-note info">${UI.icon('clock')}<span>We have your note from ${U.fmtStamp(claim.created_at)} and will confirm it against our bank statement.</span></div>`
            : `<form method="post" action="/pay/${esc(order.payment_token)}/claim">
                 ${UI.field({ label: 'Amount paid', name: 'amount', placeholder: 'e.g. 5000', attrs: 'inputmode="decimal"' })}
                 ${UI.field({ label: 'UTR / reference', name: 'reference', placeholder: 'From your UPI app' })}
                 <div class="form-actions"><button class="btn btn-secondary" type="submit">Send payment details</button></div>
                 <p class="small muted">This does not mark the invoice paid. Our team verifies it and records the receipt.</p>
               </form>`
        }
      </div>
    </section>`
        : ''
    }`;

    return R.html(UI.publicLayout({ title: `Order ${order.code}`, body }));
  },
});

/* ------------------------------------------------------- portal documents */

routes.push({
  method: 'GET',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})\/invoice\.pdf$/,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order || Number(order.payment_token_active) !== 1) return portalError(404, 'Link not found', 'This link is not valid.');
    const invoice = (await D.db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(order.id));
    if (!invoice) return portalError(404, 'No invoice', 'An invoice has not been issued for this order yet.');
    const buffer = await Pdf.invoicePdf(invoice.id);
    (await D.logActivity({
      actor: `client:${order.client_code}`,
      action: 'client.invoice_downloaded',
      entity: 'invoice',
      entityId: invoice.id,
      detail: `${order.code} via payment link`,
      ip: ctx.ip,
    }));
    return R.file(buffer, `${invoice.number}.pdf`, 'application/pdf', { inline: ctx.query.get('inline') === '1' });
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})\/receipts\/(?<id>\d+)\.pdf$/,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order || Number(order.payment_token_active) !== 1) return portalError(404, 'Link not found', 'This link is not valid.');
    const rec = (await D.db
      .prepare(
        `SELECT r.id, r.number FROM receipts r JOIN payments p ON p.id = r.payment_id
         WHERE r.id = ? AND p.order_id = ?`
      )
      .get(Number(ctx.params.id), order.id));
    if (!rec) return portalError(404, 'Receipt not found', 'That receipt does not belong to this order.');
    const buffer = await Pdf.receiptPdf(rec.id);
    (await D.logActivity({
      actor: `client:${order.client_code}`,
      action: 'client.receipt_downloaded',
      entity: 'receipt',
      entityId: rec.id,
      detail: `${order.code} via payment link`,
      ip: ctx.ip,
    }));
    return R.file(buffer, `${rec.number}.pdf`, 'application/pdf');
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})\/files\/(?<id>\d+)$/,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order || Number(order.payment_token_active) !== 1) return portalError(404, 'Link not found', 'This link is not valid.');
    const file = (await D.db.prepare('SELECT * FROM order_files WHERE id = ? AND order_id = ?').get(Number(ctx.params.id), order.id));
    if (!file) return portalError(404, 'File not found', 'That file does not belong to this order.');
    if (file.kind !== 'final') return portalError(403, 'Not available', 'Only delivered presentation files can be downloaded here.');
    if (order.status !== 'Delivered') {
      return portalError(403, 'Not delivered yet', 'This file becomes available when the order is marked delivered.');
    }
    if (Storage.MODE === 'supabase') {
      return R.redirect(await Storage.signedUrl(file.stored_name, 300, file.original_name));
    }
    if (!(await Storage.exists(file.stored_name))) {
      return portalError(404, 'File missing', 'Please contact us and we will resend the file.');
    }
    (await D.logActivity({
      actor: `client:${order.client_code}`,
      action: 'client.file_downloaded',
      entity: 'order',
      entityId: order.id,
      detail: file.original_name,
      ip: ctx.ip,
    }));
    return R.file(await Storage.read(file.stored_name), file.original_name, file.mime || 'application/octet-stream');
  },
});

routes.push({
  method: 'POST',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})\/claim$/,
  csrf: false,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order || Number(order.payment_token_active) !== 1) return portalError(404, 'Link not found', 'This link is not valid.');
    let amount = 0;
    try {
      amount = U.parseMoney(ctx.fields.amount, 'Amount');
    } catch (_) {
      amount = 0;
    }
    const note = `Client says paid ${amount ? U.money(amount) : 'an amount'}${
      ctx.fields.reference ? ` · ref ${U.str(ctx.fields.reference, 80)}` : ''
    }`;
    (await D.db
      .prepare('INSERT INTO payment_claims(order_id, amount_paise, note, created_at, status) VALUES(?,?,?,?,?)')
      .run(order.id, amount, U.str(note, 400), U.istStamp(), 'pending'));
    (await D.logActivity({
      actor: `client:${order.client_code}`,
      action: 'client.payment_claimed',
      entity: 'order',
      entityId: order.id,
      detail: note,
      ip: ctx.ip,
    }));
    return R.redirect(`/pay/${order.payment_token}`, {
      type: 'info',
      message: 'Thank you. We will verify the payment in our account and update this page.',
    });
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/pay\/(?<token>[A-Za-z0-9_-]{20,})\/checkout$/,
  handler: async (ctx) => {
    const order = (await loadOrderByToken(ctx.params.token));
    if (!order || Number(order.payment_token_active) !== 1) return portalError(404, 'Link not found', 'This link is not valid.');
    const gw = GW.status();
    if (!gw.connected) {
      return portalError(
        503,
        'Online checkout is not available yet',
        'Card and online UPI checkout is not connected. Scan the QR on the payment page and we will confirm your payment.'
      );
    }
    const invoice = (await D.db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(order.id));
    const money = (await D.orderMoney(order.id));
    try {
      const { url } = await GW.createCheckout({
        order,
        invoice,
        amountPaise: Math.max(money.due, 0),
        returnUrl: `${ctx.baseUrl}/pay/${order.payment_token}`,
        callbackUrl: `${ctx.baseUrl}/api/webhooks/reservepay`,
      });
      (await D.logActivity({
        actor: `client:${order.client_code}`,
        action: 'gateway.checkout_created',
        entity: 'order',
        entityId: order.id,
        detail: url,
        ip: ctx.ip,
      }));
      return R.redirect(url);
    } catch (err) {
      return portalError(502, 'Checkout unavailable', err.message);
    }
  },
});

/* ---------------------------------------------------------------- webhook */

routes.push({
  method: 'POST',
  pattern: /^\/api\/webhooks\/reservepay$/,
  csrf: false,
  handler: async (ctx) => {
    const raw = JSON.stringify(ctx.fields || {});
    const verification = GW.verifyWebhook(raw, ctx.req.headers);
    const event = GW.normaliseEvent(ctx.fields || {});
    const eventKey = String(event.eventId || event.txnId || `${Date.now()}-${Math.random()}`).slice(0, 120);

    (await D.db
      .prepare('INSERT OR IGNORE INTO gateway_events(provider, event_id, received_at, verified, outcome, payload) VALUES(?,?,?,?,?,?)')
      .run('reservepay', eventKey, U.istStamp(), verification.ok ? 1 : 0, verification.ok ? 'received' : verification.reason, raw.slice(0, 4000)));

    if (!verification.ok) {
      (await D.logActivity({
        actor: 'gateway',
        action: 'gateway.webhook_rejected',
        entity: 'gateway_event',
        detail: verification.reason,
        ip: ctx.ip,
      }));
      return R.json({ ok: false, error: 'signature verification failed' }, { status: 401 });
    }

    if (!GW.looksPaid(event.statusText)) {
      (await D.logActivity({
        actor: 'gateway',
        action: 'gateway.webhook_ignored',
        entity: 'gateway_event',
        detail: `status ${event.statusText || 'unknown'}`,
        ip: ctx.ip,
      }));
      return R.json({ ok: true, ignored: true });
    }

    const order = event.orderRef
      ? (await D.db.prepare('SELECT * FROM orders WHERE code = ?').get(String(event.orderRef)))
      : null;
    if (!order) {
      (await D.logActivity({
        actor: 'gateway',
        action: 'gateway.webhook_no_order',
        entity: 'gateway_event',
        detail: `order ${event.orderRef || 'missing'} not found`,
        ip: ctx.ip,
      }));
      return R.json({ ok: false, error: 'order not found' }, { status: 404 });
    }
    if (!event.amountPaise || event.amountPaise <= 0) {
      return R.json({ ok: false, error: 'amount missing in payload' }, { status: 422 });
    }

    try {
      const Pay = require('../lib/payments');
      const result = (await Pay.recordPayment({
        orderId: order.id,
        amountPaise: event.amountPaise,
        kind: 'payment',
        method: 'reservepay',
        reference: String(event.txnId || eventKey).slice(0, 120),
        gatewayTxnId: event.txnId ? String(event.txnId) : eventKey,
        status: 'success',
        paidAt: U.istStamp(),
        notes: `Verified ReservePay webhook (${event.statusText})`,
        adminId: null,
        actor: 'gateway:reservepay',
        source: 'webhook',
        ip: ctx.ip,
      }));
      (await D.db
        .prepare("UPDATE gateway_events SET outcome = 'applied' WHERE provider = 'reservepay' AND event_id = ?")
        .run(eventKey));
      return R.json({ ok: true, payment_id: result.paymentId, receipt: result.receiptNumber });
    } catch (err) {
      (await D.db
        .prepare('UPDATE gateway_events SET outcome = ? WHERE provider = ? AND event_id = ?')
        .run(String(err.message).slice(0, 200), 'reservepay', eventKey));
      const status = err instanceof U.HttpError ? err.status : 500;
      return R.json({ ok: false, error: err.message }, { status });
    }
  },
});

/* --------------------------------------------------------------- utility */

routes.push({
  method: 'GET',
  pattern: /^\/favicon\.ico$/,
  handler: async (ctx) => {
    const icon = path.join(__dirname, '..', 'public', 'static', 'icons', 'icon-192.png');
    return R.file(fs.readFileSync(icon), 'favicon.ico', 'image/png');
  },
});

routes.push({
  method: 'GET',
  pattern: /^\/healthz$/,
  handler: async () => R.json({ ok: true, uptime: process.uptime() }),
});

routes.push({
  method: 'GET',
  pattern: /^\/offline$/,
  handler: async () =>
    R.html(
      UI.publicLayout({
        title: 'Offline',
        body: `<div class="pay-hero" style="text-align:center">
          <div class="kicker">You are offline</div>
          <h2 style="font-family:var(--font-display);font-size:22px;margin:10px 0 6px">No connection right now</h2>
          <p class="sub">Reconnect and reload. Your data is safe on the server.</p>
        </div>`,
      })
    ),
});

module.exports = routes;
