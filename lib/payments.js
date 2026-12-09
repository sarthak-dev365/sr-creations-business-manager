'use strict';

// One place where money is recorded. Every successful payment or refund writes
// a receipt, a ledger row and an activity log entry inside a single database
// transaction, and updates the order status when it is fully paid.

const D = require('./db');
const U = require('./util');

function assertAmount(paise) {
  if (!Number.isInteger(paise) || paise <= 0) {
    throw new U.HttpError(400, 'Enter an amount greater than zero.');
  }
  if (paise > 100000000000) {
    throw new U.HttpError(400, 'That amount looks too large.');
  }
}

/**
 * @param {object} opts
 * @param {number} opts.orderId
 * @param {number} opts.amountPaise
 * @param {'payment'|'refund'} [opts.kind]
 * @param {string} opts.method
 * @param {string} [opts.reference]  UTR / transaction reference. Required for manual entries.
 * @param {'success'|'failed'|'pending'} [opts.status]
 * @param {string} [opts.paidAt]     "YYYY-MM-DD HH:MM:SS" (IST)
 * @param {string} [opts.notes]
 * @param {number} [opts.adminId]
 * @param {'manual'|'webhook'} [opts.source]
 * @param {string} [opts.gatewayTxnId]
 */
async function recordPayment(opts) {
  const kind = opts.kind === 'refund' ? 'refund' : 'payment';
  const status = ['success', 'failed', 'pending'].includes(opts.status) ? opts.status : 'success';
  const amountPaise = Math.round(Number(opts.amountPaise) || 0);
  assertAmount(amountPaise);
  if (kind === 'payment' && !String(opts.reference || '').trim() && !opts.gatewayTxnId) {
    throw new U.HttpError(400, 'A payment reference is required. Enter the UTR or transaction number from your bank or UPI app.');
  }

  return (await D.tx(async () => {
    const order = (await D.db
      .prepare(
        `SELECT o.*, c.name AS client_name, c.mobile AS client_mobile, c.email AS client_email
         FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?`
      )
      .get(opts.orderId));
    if (!order) throw new U.HttpError(404, 'Order not found');
    const invoice = (await D.db.prepare('SELECT * FROM invoices WHERE order_id = ?').get(order.id));

    // duplicate guard for manual entries with the same reference
    const ref = U.str(opts.reference, 120);
    if (ref) {
      const dup = (await D.db
        .prepare('SELECT id FROM payments WHERE order_id = ? AND reference = ? AND amount_paise = ? AND kind = ?')
        .get(order.id, ref, amountPaise, kind));
      if (dup) {
        throw new U.HttpError(409, `That reference is already recorded against ${order.code} (payment #${dup.id}).`);
      }
    }

    const paidAt = opts.paidAt && /^\d{4}-\d{2}-\d{2}/.test(opts.paidAt)
      ? String(opts.paidAt).length === 10
        ? `${opts.paidAt} 12:00:00`
        : String(opts.paidAt).slice(0, 19).replace('T', ' ')
      : U.istStamp();

    let info;
    try {
      info = (await D.db
        .prepare(
          `INSERT INTO payments(order_id, client_id, invoice_id, amount_paise, kind, method, reference, gateway_txn_id,
                                status, source, paid_at, notes, created_by, created_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          order.id,
          order.client_id,
          invoice ? invoice.id : null,
          amountPaise,
          kind,
          U.str(opts.method, 40) || 'upi',
          ref || null,
          opts.gatewayTxnId ? U.str(opts.gatewayTxnId, 120) : null,
          status,
          opts.source === 'webhook' ? 'webhook' : 'manual',
          paidAt,
          U.str(opts.notes, 800),
          opts.adminId || null,
          U.istStamp()
        ));
    } catch (err) {
      if (/UNIQUE constraint failed: payments.gateway_txn_id/.test(String(err.message))) {
        throw new U.HttpError(409, 'That gateway transaction is already recorded. Duplicate webhooks are ignored.');
      }
      throw err;
    }
    const paymentId = Number(info.lastInsertRowid);

    let receiptId = null;
    let receiptNumber = null;

    if (status === 'success') {
      receiptNumber = (await D.nextReceiptNumber(paidAt));
      const rinfo = (await D.db
        .prepare('INSERT INTO receipts(number, payment_id, created_at) VALUES(?,?,?)')
        .run(receiptNumber, paymentId, U.istStamp()));
      receiptId = Number(rinfo.lastInsertRowid);

      (await D.db
        .prepare(
          'INSERT INTO transactions(ts, kind, amount_paise, ref_type, ref_id, description, client_id, order_id, created_by) VALUES(?,?,?,?,?,?,?,?,?)'
        )
        .run(
          paidAt,
          kind === 'refund' ? 'refund' : 'income',
          amountPaise,
          kind === 'refund' ? 'refund' : 'payment',
          paymentId,
          kind === 'refund'
            ? `Refund to ${order.client_name} for ${order.code}`
            : `Payment from ${order.client_name} for ${order.code}`,
          order.client_id,
          order.id,
          opts.adminId || null
        ));

      // order status follows the money unless the order is already further along
      const money = (await D.orderMoney(order.id));
      const terminal = ['Delivered', 'Cancelled', 'Completed'].includes(order.status);
      if (!terminal) {
        let nextStatus = order.status;
        if (money.due <= 0 && money.paid >= money.total && money.total > 0) nextStatus = 'Payment Received';
        else if (money.paid > 0 && order.status === 'New Order') nextStatus = 'Payment Pending';
        if (nextStatus !== order.status) {
          (await D.db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, U.istStamp(), order.id));
        }
      }
    }

    (await D.logActivity({
      adminId: opts.adminId || null,
      actor: opts.actor || (opts.adminId ? `admin#${opts.adminId}` : 'system'),
      action: status === 'success' ? `${kind}.recorded` : `${kind}.${status}`,
      entity: 'payment',
      entityId: paymentId,
      detail: `${U.money(amountPaise)} · ${order.code} · ${U.str(opts.method, 40)}${ref ? ` · ${ref}` : ''}${
        receiptNumber ? ` · receipt ${receiptNumber}` : ''
      }`,
      ip: opts.ip || null,
    }));

    return { paymentId, receiptId, receiptNumber, order, invoice };
  }));
}

/** Net money actually received on an order (successful payments minus refunds). */
async function netPaid(orderId) {
  return (await D.orderMoney(orderId)).paid;
}

module.exports = { recordPayment, netPaid };
