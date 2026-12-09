'use strict';

// ReservePay gateway adapter.
//
// Everything here is driven by environment variables. No endpoint path, field
// name or signing scheme is assumed: the checkout endpoint must be supplied in
// RESERVEPAY_CHECKOUT_PATH, and webhook signatures are verified with
// RESERVEPAY_WEBHOOK_SECRET. Until the merchant account, API documentation and
// credentials are supplied, `status().connected` is false, the admin UI shows a
// "not connected" state and the client page offers QR/UPI payment only.
//
// Nothing in this file can mark a payment as paid on its own: the webhook route
// requires a verified signature and a matching order before it records money.

const crypto = require('node:crypto');
const U = require('./util');

function env(name) {
  const v = process.env[name];
  return v === undefined || v === null ? '' : String(v).trim();
}

function config() {
  const cfg = {
    baseUrl: env('RESERVEPAY_BASE_URL'),
    checkoutPath: env('RESERVEPAY_CHECKOUT_PATH'),
    merchantId: env('RESERVEPAY_MERCHANT_ID'),
    apiKey: env('RESERVEPAY_API_KEY'),
    apiSecret: env('RESERVEPAY_API_SECRET'),
    webhookSecret: env('RESERVEPAY_WEBHOOK_SECRET'),
    signatureHeader: env('RESERVEPAY_SIGNATURE_HEADER') || 'x-reservepay-signature',
    signaturePrefix: env('RESERVEPAY_SIGNATURE_PREFIX'),
    sandbox: env('RESERVEPAY_SANDBOX') === 'true',
  };
  const missing = [];
  for (const [key, label] of [
    ['baseUrl', 'RESERVEPAY_BASE_URL'],
    ['checkoutPath', 'RESERVEPAY_CHECKOUT_PATH'],
    ['merchantId', 'RESERVEPAY_MERCHANT_ID'],
    ['apiKey', 'RESERVEPAY_API_KEY'],
    ['apiSecret', 'RESERVEPAY_API_SECRET'],
    ['webhookSecret', 'RESERVEPAY_WEBHOOK_SECRET'],
  ]) {
    if (!cfg[key]) missing.push(label);
  }
  return { cfg, missing };
}

function status() {
  const { cfg, missing } = config();
  const connected = missing.length === 0;
  return {
    connected,
    missing,
    sandbox: cfg.sandbox,
    signatureHeader: cfg.signatureHeader,
    // true when we can both create a checkout and verify its webhook
    checkoutReady: Boolean(cfg.baseUrl && cfg.checkoutPath && cfg.apiKey && cfg.apiSecret),
    webhookReady: Boolean(cfg.webhookSecret),
    docsNote:
      'ReservePay is wired through environment variables only. Fill the values from your merchant dashboard and API documentation in .env, then restart the app.',
  };
}

/**
 * Create a hosted checkout for one order. Requires a configured gateway.
 * Returns { url, gatewayRef } where url is the page to send the client to.
 */
async function createCheckout({ order, invoice, amountPaise, returnUrl, callbackUrl }) {
  const { cfg, missing } = config();
  if (missing.length) {
    throw new U.HttpError(
      503,
      `ReservePay is not connected yet. Missing: ${missing.join(', ')}. Add them to .env and restart.`
    );
  }
  const endpoint = new URL(cfg.checkoutPath, cfg.baseUrl).toString();
  const body = {
    merchant_id: cfg.merchantId,
    order_id: order.code,
    invoice_number: invoice ? invoice.number : null,
    amount: amountPaise,
    currency: 'INR',
    customer_name: order.client_name,
    customer_email: order.client_email || null,
    customer_phone: order.client_mobile || null,
    description: order.title,
    return_url: returnUrl || null,
    callback_url: callbackUrl || null,
  };
  const auth = Buffer.from(`${cfg.apiKey}:${cfg.apiSecret}`).toString('base64');
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Basic ${auth}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {
    json = null;
  }
  if (!res.ok) {
    throw new U.HttpError(502, `ReservePay rejected the checkout request (HTTP ${res.status}).`);
  }
  const url =
    (json && (json.payment_url || json.checkout_url || json.redirect_url || json.url)) || null;
  const gatewayRef = (json && (json.id || json.payment_id || json.reference)) || null;
  if (!url) {
    throw new U.HttpError(
      502,
      'ReservePay responded without a checkout URL. Confirm the response field names against the API documentation and adjust createCheckout().'
    );
  }
  return { url, gatewayRef };
}

/* ---------------------------------------------------------------- webhooks */

function timingSafeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Verify an inbound webhook. Returns { ok, reason }.
 * The signature is HMAC-SHA256 over the raw request body.
 */
function verifyWebhook(rawBody, headers) {
  const { cfg } = config();
  if (!cfg.webhookSecret) return { ok: false, reason: 'RESERVEPAY_WEBHOOK_SECRET is not set' };
  const header = headers[cfg.signatureHeader] || headers[cfg.signatureHeader.toLowerCase()];
  if (!header) return { ok: false, reason: `missing ${cfg.signatureHeader} header` };
  let provided = String(Array.isArray(header) ? header[0] : header).trim();
  if (cfg.signaturePrefix && provided.startsWith(cfg.signaturePrefix)) {
    provided = provided.slice(cfg.signaturePrefix.length);
  }
  if (provided.startsWith('sha256=')) provided = provided.slice(7);
  const expected = crypto.createHmac('sha256', cfg.webhookSecret).update(rawBody).digest('hex');
  if (!timingSafeEqual(provided.toLowerCase(), expected.toLowerCase())) {
    return { ok: false, reason: 'signature mismatch' };
  }
  return { ok: true, reason: 'verified' };
}

/** Tolerant field lookup: we do not know ReservePay's exact payload yet. */
function pick(obj, keys) {
  for (const key of keys) {
    const parts = key.split('.');
    let cur = obj;
    for (const part of parts) {
      if (cur && typeof cur === 'object' && part in cur) cur = cur[part];
      else {
        cur = undefined;
        break;
      }
    }
    if (cur !== undefined && cur !== null && cur !== '') return cur;
  }
  return null;
}

function normaliseEvent(payload) {
  const refKeys = ['order_id', 'orderId', 'merchant_order_id', 'merchantOrderId', 'reference', 'receipt', 'notes.order_code'];
  const amountKeys = ['amount', 'amount_paise', 'amountPaise', 'paid_amount', 'paidAmount', 'transaction_amount', 'data.amount'];
  const txnKeys = ['transaction_id', 'transactionId', 'txn_id', 'txnId', 'payment_id', 'paymentId', 'utr', 'id'];
  const statusKeys = ['status', 'payment_status', 'paymentStatus', 'event', 'event_type', 'eventType', 'type'];
  const eventIdKeys = ['event_id', 'eventId', 'id', 'webhook_id'];
  const methodKeys = ['method', 'payment_method', 'paymentMethod', 'instrument'];

  const rawAmount = pick(payload, amountKeys);
  let amountPaise = null;
  if (rawAmount !== null) {
    const n = Number(String(rawAmount).replace(/[^\d.]/g, ''));
    if (Number.isFinite(n)) {
      // values under 100000 with decimals are almost certainly rupees
      amountPaise = Number.isInteger(n) && n > 100000 ? Math.round(n) : Math.round(n * 100);
    }
  }
  return {
    eventId: pick(payload, eventIdKeys),
    orderRef: pick(payload, refKeys),
    amountPaise,
    txnId: pick(payload, txnKeys),
    statusText: String(pick(payload, statusKeys) || ''),
    method: String(pick(payload, methodKeys) || 'reservepay'),
  };
}

function looksPaid(statusText) {
  return /paid|success|captured|completed|settled/i.test(String(statusText || ''));
}

module.exports = { status, config, createCheckout, verifyWebhook, normaliseEvent, looksPaid, pick };
