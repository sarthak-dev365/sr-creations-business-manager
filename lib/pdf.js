'use strict';

// PDF documents: tax invoice, payment receipt, accounting report.
// Built with pdf-lib using the standard Helvetica family, so no font files
// ship with the app. Rupee amounts are written as "INR 12,500.00" because the
// built-in fonts do not carry the rupee glyph.

const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const U = require('./util');
const D = require('./db');

const A4 = [595.28, 841.89];
const M = 44; // page margin

const COLORS = {
  ink: rgb(0.055, 0.078, 0.125),
  ink2: rgb(0.086, 0.118, 0.18),
  gold: rgb(0.788, 0.588, 0.271),
  text: rgb(0.09, 0.1, 0.12),
  muted: rgb(0.42, 0.45, 0.5),
  line: rgb(0.87, 0.86, 0.83),
  soft: rgb(0.973, 0.965, 0.945),
  green: rgb(0.12, 0.44, 0.33),
  amber: rgb(0.65, 0.39, 0.05),
  red: rgb(0.65, 0.16, 0.13),
  white: rgb(1, 1, 1),
};

const inr = (paise) => `INR ${U.moneyPlain(paise)}`;

/* ------------------------------------------------------------ number words */

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function under1000(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
  return `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${under1000(n % 100)}` : ''}`;
}

/** 1250000 paise -> "Rupees Twelve Thousand Five Hundred Only" */
function amountInWords(paise) {
  const total = Math.round(Math.abs(Number(paise) || 0));
  const rupees = Math.floor(total / 100);
  const paiseLeft = total % 100;
  if (rupees === 0 && paiseLeft === 0) return 'Zero Rupees Only';
  const parts = [];
  const crore = Math.floor(rupees / 10000000);
  const lakh = Math.floor((rupees % 10000000) / 100000);
  const thousand = Math.floor((rupees % 100000) / 1000);
  const rest = rupees % 1000;
  if (crore) parts.push(`${under1000(crore)} Crore`);
  if (lakh) parts.push(`${under1000(lakh)} Lakh`);
  if (thousand) parts.push(`${under1000(thousand)} Thousand`);
  if (rest) parts.push(under1000(rest));
  let out = `Rupees ${parts.join(' ')}`;
  if (paiseLeft) out += ` and ${under1000(paiseLeft)} Paise`;
  return `${out} Only`;
}

/* ----------------------------------------------------------------- helpers */

function wrap(text, font, size, maxWidth) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) > maxWidth && line) {
      lines.push(line);
      line = w;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function statusColor(status) {
  if (/paid|received|completed|delivered|success|won/i.test(status)) return COLORS.green;
  if (/pending|review|progress|new|quoted|contacted/i.test(status)) return COLORS.amber;
  if (/cancel|refund|lost|fail/i.test(status)) return COLORS.red;
  return COLORS.muted;
}

class Doc {
  constructor(doc, fonts) {
    this.doc = doc;
    this.fonts = fonts;
    this.page = null;
    this.y = 0;
  }

  addPage() {
    this.page = this.doc.addPage(A4);
    this.y = A4[1];
    return this.page;
  }

  text(str, x, yTop, opts = {}) {
    const font = opts.bold ? this.fonts.bold : opts.italic ? this.fonts.italic : this.fonts.regular;
    const size = opts.size || 10;
    const color = opts.color || COLORS.text;
    const width = font.widthOfTextAtSize(String(str), size);
    let x2 = x;
    if (opts.align === 'right') x2 = x - width;
    else if (opts.align === 'center') x2 = x - width / 2;
    this.page.drawText(String(str), { x: x2, y: A4[1] - yTop - size * 0.8, size, font, color });
    return width;
  }

  /** text that wraps inside a column, returns the height used */
  paragraph(str, x, yTop, maxWidth, opts = {}) {
    const font = opts.bold ? this.fonts.bold : opts.italic ? this.fonts.italic : this.fonts.regular;
    const size = opts.size || 9.5;
    const lh = opts.lineHeight || size * 1.45;
    const lines = wrap(str, font, size, maxWidth);
    lines.forEach((line, i) => this.text(line, x, yTop + i * lh, opts));
    return lines.length * lh;
  }

  line(x1, yTop1, x2, yTop2, opts = {}) {
    this.page.drawLine({
      start: { x: x1, y: A4[1] - yTop1 },
      end: { x: x2, y: A4[1] - yTop2 },
      thickness: opts.thickness || 0.8,
      color: opts.color || COLORS.line,
    });
  }

  rect(x, yTop, w, h, opts = {}) {
    this.page.drawRectangle({
      x,
      y: A4[1] - yTop - h,
      width: w,
      height: h,
      color: opts.fill || undefined,
      borderColor: opts.stroke || undefined,
      borderWidth: opts.stroke ? opts.strokeWidth || 0.8 : 0,
    });
  }

  image(img, x, yTop, w, h) {
    this.page.drawImage(img, { x, y: A4[1] - yTop - h, width: w, height: h });
  }
}

function readQrJpeg() {
  try {
    const p = path.join(__dirname, '..', 'public', 'qr', 'upi-qr-original.jpg');
    if (fs.existsSync(p)) return fs.readFileSync(p);
  } catch (_) {
    /* ignore */
  }
  return null;
}

async function newDoc(meta) {
  const doc = await PDFDocument.create();
  doc.setTitle(meta.title || 'Document');
  doc.setAuthor(meta.author || D.getSetting('company_name'));
  doc.setSubject(meta.subject || '');
  doc.setCreator('SR Creations Business Manager');
  doc.setProducer('SR Creations Business Manager');
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    italic: await doc.embedFont(StandardFonts.HelveticaOblique),
  };
  return new Doc(doc, fonts);
}

/* ------------------------------------------------------------ page chrome */

function header(d, { docLabel, docNumber, docDate, statusText }) {
  const s = D.allSettings();
  d.addPage();
  d.rect(0, 0, A4[0], 104, { fill: COLORS.ink });
  d.rect(0, 104, A4[0], 3, { fill: COLORS.gold });

  // logo mark: gold square with SR monogram
  d.rect(M, 26, 46, 46, { fill: COLORS.gold });
  d.text('SR', M + 23, 26 + 12, { bold: true, size: 19, color: COLORS.ink, align: 'center' });

  d.text(s.company_name || 'SR Creations', M + 60, 27, { bold: true, size: 19, color: COLORS.white });
  d.text(s.company_tagline || 'Presentation design studio', M + 60, 52, { size: 9.5, color: rgb(0.78, 0.8, 0.84) });
  const contactBits = [s.company_phone, s.company_email, s.company_website].filter(Boolean).join('  |  ');
  if (contactBits) d.text(contactBits, M + 60, 68, { size: 8.5, color: rgb(0.72, 0.74, 0.78) });
  if (s.company_address) {
    const oneLine = String(s.company_address).replace(/\s*\n\s*/g, ', ');
    d.text(oneLine.slice(0, 95), M + 60, 81, { size: 8.5, color: rgb(0.72, 0.74, 0.78) });
  }

  const rightX = A4[0] - M;
  d.text(docLabel, rightX, 30, { bold: true, size: 20, color: COLORS.white, align: 'right' });
  d.text(docNumber, rightX, 56, { size: 11, color: COLORS.gold, align: 'right' });
  d.text(docDate, rightX, 72, { size: 9, color: rgb(0.78, 0.8, 0.84), align: 'right' });
  if (statusText) {
    d.text(String(statusText).toUpperCase(), rightX, 86, { bold: true, size: 9, color: COLORS.gold, align: 'right' });
  }
  return 128;
}

function footer(d, pageLabel) {
  const s = D.allSettings();
  const y = A4[1] - 42;
  d.line(M, y - 10, A4[0] - M, y - 10, { color: COLORS.line });
  const left = [s.company_name, s.company_gstin ? `GSTIN ${s.company_gstin}` : '', s.company_email]
    .filter(Boolean)
    .join('  |  ');
  d.page.drawText(left, { x: M, y: 26, size: 8, font: d.fonts.regular, color: COLORS.muted });
  const label = pageLabel || 'Generated by SR Creations Business Manager';
  const w = d.fonts.regular.widthOfTextAtSize(label, 8);
  d.page.drawText(label, { x: A4[0] - M - w, y: 26, size: 8, font: d.fonts.regular, color: COLORS.muted });
}

/* ----------------------------------------------------------------- invoice */

async function invoicePdf(invoiceId) {
  const inv = (await D.db
    .prepare(
      `SELECT i.*, o.code AS order_code, o.title AS order_title, o.slides, o.package, o.description,
              o.delivery_date, c.name AS client_name, c.mobile, c.email, c.billing_address, c.code AS client_code
       FROM invoices i
       JOIN orders o ON o.id = i.order_id
       JOIN clients c ON c.id = i.client_id
       WHERE i.id = ?`
    )
    .get(invoiceId));
  if (!inv) throw new U.HttpError(404, 'Invoice not found');

  const money = (await D.orderMoney(inv.order_id));
  const status = money.due <= 0 ? 'Paid' : money.paid > 0 ? 'Partly paid' : 'Unpaid';
  const d = await newDoc({
    title: `Invoice ${inv.number}`,
    subject: `Invoice for order ${inv.order_code}`,
  });
  let y = header(d, {
    docLabel: 'TAX INVOICE',
    docNumber: inv.number,
    docDate: `Invoice date ${U.fmtDate(inv.invoice_date)}`,
    statusText: status,
  });

  // bill to / meta
  d.text('BILLED TO', M, y, { bold: true, size: 8, color: COLORS.muted });
  let yl = y + 14;
  d.text(inv.client_name, M, yl, { bold: true, size: 12 });
  yl += 15;
  const clientLines = [
    inv.client_code,
    inv.mobile ? `Mobile ${inv.mobile}` : '',
    inv.email || '',
    (inv.billing_address || '').replace(/\s*\n\s*/g, ', '),
  ].filter(Boolean);
  for (const line of clientLines) {
    d.paragraph(line, M, yl, 240, { size: 9, color: COLORS.muted });
    yl += 12;
  }

  // meta box right
  const boxW = 200;
  const boxX = A4[0] - M - boxW;
  d.rect(boxX, y - 4, boxW, 96, { fill: COLORS.soft });
  const meta = [
    ['Invoice no.', inv.number],
    ['Invoice date', U.fmtDate(inv.invoice_date)],
    ['Due date', inv.due_date ? U.fmtDate(inv.due_date) : 'On receipt'],
    ['Order ID', inv.order_code],
    ['Client ID', inv.client_code],
  ];
  let my = y + 8;
  for (const [k, v] of meta) {
    d.text(k, boxX + 12, my, { size: 8.5, color: COLORS.muted });
    d.text(v, boxX + boxW - 12, my, { size: 8.5, bold: true, align: 'right' });
    my += 15;
  }

  // items table
  let ty = Math.max(yl, y + 108) + 14;
  const cols = { desc: M + 10, qty: 360, rate: 440, amount: A4[0] - M - 10 };
  d.rect(M, ty, A4[0] - M * 2, 24, { fill: COLORS.ink });
  d.text('SERVICE DESCRIPTION', cols.desc, ty + 8, { bold: true, size: 8, color: COLORS.white });
  d.text('QTY', cols.qty, ty + 8, { bold: true, size: 8, color: COLORS.white, align: 'right' });
  d.text('RATE', cols.rate, ty + 8, { bold: true, size: 8, color: COLORS.white, align: 'right' });
  d.text('AMOUNT', cols.amount, ty + 8, { bold: true, size: 8, color: COLORS.white, align: 'right' });

  const subtotal = Number(inv.subtotal_paise);
  const qty = Math.max(1, Number(inv.slides) || 1);
  const rate = Math.round(subtotal / qty);
  ty += 24;
  d.line(M, ty, A4[0] - M, ty, { color: COLORS.line });
  const rowTop = ty + 10;
  d.text(inv.order_title || 'Presentation design', cols.desc, rowTop, { bold: true, size: 10 });
  const descLines = [
    inv.package ? `Package: ${inv.package}` : '',
    `${qty} slides`,
    inv.description ? String(inv.description).replace(/\s*\n\s*/g, ' ') : '',
  ].filter(Boolean);
  let dl = rowTop + 15;
  for (const line of descLines.slice(0, 4)) {
    dl += d.paragraph(line, cols.desc, dl, 285, { size: 8.5, color: COLORS.muted });
  }
  d.text(String(qty), cols.qty, rowTop, { size: 10, align: 'right' });
  d.text(U.moneyPlain(rate), cols.rate, rowTop, { size: 10, align: 'right' });
  d.text(U.moneyPlain(subtotal), cols.amount, rowTop, { size: 10, align: 'right' });
  const rowBottom = Math.max(dl, rowTop + 30) + 6;
  d.line(M, rowBottom, A4[0] - M, rowBottom, { color: COLORS.line });

  // totals
  let sy = rowBottom + 16;
  const labelX = A4[0] - M - 200;
  const valX = A4[0] - M - 10;
  const lines = [
    ['Subtotal', inr(subtotal)],
    ['Discount', `- ${inr(Number(inv.discount_paise))}`],
    [`GST (${Number(inv.gst_rate) || 0}%)`, inr(Number(inv.gst_paise))],
  ];
  for (const [k, v] of lines) {
    d.text(k, labelX, sy, { size: 9.5, color: COLORS.muted });
    d.text(v, valX, sy, { size: 9.5, align: 'right' });
    sy += 15;
  }
  d.line(labelX, sy - 2, valX, sy - 2, { color: COLORS.line });
  sy += 6;
  d.text('Total', labelX, sy, { bold: true, size: 11 });
  d.text(inr(Number(inv.total_paise)), valX, sy, { bold: true, size: 11, align: 'right' });
  sy += 18;
  d.text('Amount paid', labelX, sy, { size: 9.5, color: COLORS.muted });
  d.text(inr(money.paid), valX, sy, { size: 9.5, align: 'right' });
  sy += 15;
  const dueColor = money.due <= 0 ? COLORS.green : COLORS.red;
  d.text('Balance due', labelX, sy, { bold: true, size: 10, color: dueColor });
  d.text(inr(money.due), valX, sy, { bold: true, size: 10, color: dueColor, align: 'right' });
  sy += 16;
  d.text('Payment status', labelX, sy, { size: 9, color: COLORS.muted });
  d.text(status, valX, sy, { bold: true, size: 9, color: statusColor(status), align: 'right' });

  // amount in words
  d.text('Amount in words', M, rowBottom + 16, { size: 8, color: COLORS.muted });
  d.paragraph(amountInWords(Number(inv.total_paise)), M, rowBottom + 29, 300, { size: 9, italic: true });

  // pay box with the original QR
  const s = D.allSettings();
  const payTop = Math.max(sy + 30, rowBottom + 120);
  d.rect(M, payTop, A4[0] - M * 2, 150, { fill: COLORS.soft, stroke: COLORS.line });
  d.text('PAY THIS INVOICE', M + 16, payTop + 14, { bold: true, size: 8, color: COLORS.muted });

  const qrBytes = readQrJpeg();
  let textX = M + 16;
  if (qrBytes) {
    try {
      const img = await d.doc.embedJpg(qrBytes);
      d.image(img, M + 16, payTop + 30, 104, 104);
      textX = M + 136;
    } catch (_) {
      /* skip QR if the asset is unreadable */
    }
  }
  let py = payTop + 34;
  const upiId = String(s.upi_id || '').trim();
  if (upiId) {
    d.text('UPI ID', textX, py, { size: 8, color: COLORS.muted });
    py += 12;
    d.text(upiId, textX, py, { bold: true, size: 12 });
    py += 18;
  }
  d.text('Scan the QR with any UPI app, or pay by bank transfer using', textX, py, { size: 8.5, color: COLORS.muted });
  py += 11;
  d.text('the invoice number as the payment reference.', textX, py, { size: 8.5, color: COLORS.muted });
  py += 16;
  d.text(`Balance due ${inr(money.due)}`, textX, py, { bold: true, size: 10, color: COLORS.ink });

  // notes
  let ny = payTop + 168;
  if (inv.notes) {
    d.text('NOTES', M, ny, { bold: true, size: 8, color: COLORS.muted });
    ny += 12;
    ny += d.paragraph(inv.notes, M, ny, A4[0] - M * 2, { size: 9 });
    ny += 8;
  }
  if (s.invoice_terms) {
    d.text('TERMS', M, ny, { bold: true, size: 8, color: COLORS.muted });
    ny += 12;
    d.paragraph(s.invoice_terms, M, ny, A4[0] - M * 2, { size: 8.5, color: COLORS.muted });
  }

  footer(d, `Invoice ${inv.number}`);
  return Buffer.from(await d.doc.save());
}

/* ----------------------------------------------------------------- receipt */

async function receiptPdf(receiptId) {
  const rec = (await D.db
    .prepare(
      `SELECT r.number AS receipt_number, r.created_at AS issued_at, p.*,
              o.code AS order_code, o.title AS order_title,
              i.number AS invoice_number, c.name AS client_name, c.mobile, c.email, c.billing_address, c.code AS client_code
       FROM receipts r
       JOIN payments p ON p.id = r.payment_id
       JOIN orders o ON o.id = p.order_id
       JOIN clients c ON c.id = p.client_id
       LEFT JOIN invoices i ON i.id = p.invoice_id
       WHERE r.id = ?`
    )
    .get(receiptId));
  if (!rec) throw new U.HttpError(404, 'Receipt not found');

  const money = (await D.orderMoney(rec.order_id));
  const methodLabel =
    (U.PAYMENT_METHODS.find(([k]) => k === rec.method) || ['', rec.method])[1] || rec.method;
  const d = await newDoc({ title: `Receipt ${rec.receipt_number}`, subject: `Payment receipt for ${rec.order_code}` });
  let y = header(d, {
    docLabel: 'PAYMENT RECEIPT',
    docNumber: rec.receipt_number,
    docDate: `Payment date ${U.fmtDate(rec.paid_at)}`,
    statusText: rec.kind === 'refund' ? 'Refund issued' : 'Payment received',
  });

  d.rect(M, y, A4[0] - M * 2, 62, { fill: COLORS.soft, stroke: COLORS.line });
  d.text(rec.kind === 'refund' ? 'Amount refunded' : 'Amount received', M + 16, y + 12, {
    size: 9,
    color: COLORS.muted,
  });
  d.text(inr(Number(rec.amount_paise)), M + 16, y + 26, { bold: true, size: 22, color: COLORS.ink });
  d.text(amountInWords(Number(rec.amount_paise)), M + 16, y + 50, { size: 8, italic: true, color: COLORS.muted });
  d.text(rec.kind === 'refund' ? 'REFUNDED' : 'PAID', A4[0] - M - 16, y + 22, {
    bold: true,
    size: 16,
    color: rec.kind === 'refund' ? COLORS.red : COLORS.green,
    align: 'right',
  });

  let ry = y + 86;
  const pairs = [
    ['Receipt number', rec.receipt_number],
    ['Client name', rec.client_name],
    ['Client ID', rec.client_code],
    ['Order ID', rec.order_code],
    ['Invoice number', rec.invoice_number || 'Not invoiced'],
    ['Paid amount', inr(Number(rec.amount_paise))],
    ['Payment date', U.fmtStamp(rec.paid_at)],
    ['Payment method', methodLabel],
    ['Transaction / reference', rec.reference || rec.gateway_txn_id || 'Not recorded'],
    ['Payment status', rec.kind === 'refund' ? 'Refunded' : 'Paid in full for this amount'],
  ];
  const colW = (A4[0] - M * 2) / 2;
  pairs.forEach(([k, v], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = M + col * colW;
    const yy = ry + row * 38;
    d.text(k.toUpperCase(), x, yy, { size: 7.5, color: COLORS.muted });
    d.paragraph(String(v), x, yy + 12, colW - 24, { size: 10 });
  });
  ry += Math.ceil(pairs.length / 2) * 38 + 10;

  d.line(M, ry, A4[0] - M, ry, { color: COLORS.line });
  ry += 16;
  d.text('Order summary', M, ry, { bold: true, size: 9.5 });
  ry += 16;
  const summary = [
    ['Order', `${rec.order_code} - ${rec.order_title}`],
    ['Order total', inr(money.total)],
    ['Total paid so far', inr(money.paid)],
    ['Balance remaining', inr(money.due)],
  ];
  for (const [k, v] of summary) {
    d.text(k, M, ry, { size: 9, color: COLORS.muted });
    d.text(v, A4[0] - M, ry, { size: 9, bold: k === 'Balance remaining', align: 'right' });
    ry += 15;
  }

  if (rec.notes) {
    ry += 8;
    d.text('NOTE', M, ry, { bold: true, size: 7.5, color: COLORS.muted });
    ry += 12;
    d.paragraph(rec.notes, M, ry, A4[0] - M * 2, { size: 9, color: COLORS.muted });
    ry += 24;
  }

  d.rect(M, ry + 6, A4[0] - M * 2, 58, { fill: COLORS.soft, stroke: COLORS.line });
  d.text('This is a computer generated receipt issued by SR Creations.', M + 16, ry + 20, {
    size: 8.5,
    color: COLORS.muted,
  });
  d.text('No signature is required. Keep this receipt for your records.', M + 16, ry + 34, {
    size: 8.5,
    color: COLORS.muted,
  });

  footer(d, `Receipt ${rec.receipt_number}`);
  return Buffer.from(await d.doc.save());
}

/* ------------------------------------------------------------------ report */

async function reportPdf({ title, subtitle, columns, rows, totals }) {
  const d = await newDoc({ title, subject: subtitle });
  let y = header(d, {
    docLabel: 'FINANCIAL REPORT',
    docNumber: title,
    docDate: subtitle,
    statusText: 'SR Creations',
  });

  const usable = A4[0] - M * 2;
  const colCount = columns.length;
  // scale requested column widths so the table always fits inside the margins
  const requested = columns.map((c) => c.width || usable / colCount);
  const requestedTotal = requested.reduce((sum, w) => sum + w, 0);
  const scale = usable / requestedTotal;
  const widths = requested.map((w) => w * scale);
  let ty = y + 4;
  d.rect(M, ty, usable, 22, { fill: COLORS.ink });
  let cx = M + 8;
  columns.forEach((c, i) => {
    const right = c.align === 'right';
    d.text(c.label, right ? cx + widths[i] - 16 : cx, ty + 7, {
      bold: true,
      size: 7.5,
      color: COLORS.white,
      align: right ? 'right' : 'left',
    });
    cx += widths[i];
  });
  ty += 22;

  for (const row of rows) {
    if (ty > A4[1] - 120) {
      footer(d, title);
      d.addPage();
      ty = 40;
    }
    d.line(M, ty, A4[0] - M, ty, { color: COLORS.line });
    let x = M + 8;
    row.forEach((cell, i) => {
      const right = columns[i].align === 'right';
      const text = String(cell === null || cell === undefined ? '' : cell);
      d.text(text.length > 46 ? `${text.slice(0, 45)}...` : text, right ? x + widths[i] - 16 : x, ty + 7, {
        size: 8.5,
        align: right ? 'right' : 'left',
        color: i === 0 ? COLORS.text : COLORS.muted,
      });
      x += widths[i];
    });
    ty += 20;
  }

  ty += 10;
  d.line(M, ty, A4[0] - M, ty, { color: COLORS.ink, thickness: 1 });
  ty += 8;
  for (const [k, v] of totals || []) {
    d.text(k, A4[0] - M - 200, ty, { size: 9, color: COLORS.muted });
    d.text(v, A4[0] - M - 8, ty, { size: 9, bold: true, align: 'right' });
    ty += 15;
  }

  footer(d, title);
  return Buffer.from(await d.doc.save());
}

module.exports = { invoicePdf, receiptPdf, reportPdf, amountInWords };
