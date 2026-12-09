'use strict';

// Reads the original UPI QR image once at boot and, only if it decodes
// cleanly to a upi:// payload with a valid payee address, exposes the UPI ID
// for display. If it does not decode, the UI shows the QR alone and hides the
// UPI ID control. No value is ever guessed.

const fs = require('node:fs');
const path = require('node:path');
const jpeg = require('jpeg-js');
const jsQRModule = require('jsqr');
const jsQR = jsQRModule.default || jsQRModule;

const QR_PATH = path.join(__dirname, '..', 'public', 'qr', 'upi-qr-original.jpg');

const state = {
  checked: false,
  decoded: false,
  payload: null,
  upiId: null,
  payeeName: null,
  amountLocked: null,
  error: null,
  bytes: 0,
  width: 0,
  height: 0,
  sha256: null,
};

function validVpa(vpa) {
  // UPI VPAs look like name@handle: 2+ chars, one @, 2+ chars, no spaces.
  return /^[A-Za-z0-9.\-_]{2,64}@[A-Za-z][A-Za-z0-9.\-]{1,64}$/.test(String(vpa || ''));
}

function decodeQr() {
  if (state.checked) return state;
  state.checked = true;
  try {
    const buf = fs.readFileSync(QR_PATH);
    state.bytes = buf.length;
    const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
    state.width = img.width;
    state.height = img.height;
    const result = jsQR(new Uint8ClampedArray(img.data), img.width, img.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (!result || !result.data) {
      state.error = 'The QR image did not decode with the bundled QR reader.';
      return state;
    }
    state.payload = result.data;
    if (!/^upi:\/\/pay\?/i.test(result.data)) {
      state.error = 'The QR decoded, but not to a UPI payment payload.';
      return state;
    }
    const params = new URLSearchParams(result.data.split('?')[1] || '');
    const pa = params.get('pa');
    if (!validVpa(pa)) {
      state.error = 'The QR decoded to a UPI payload without a valid payee address.';
      return state;
    }
    state.upiId = pa;
    state.payeeName = params.get('pn') || null;
    state.amountLocked = params.get('am') || null;
    state.decoded = true;
  } catch (err) {
    state.error = `QR decode failed: ${err.message}`;
  }
  return state;
}

/** Public shape used by views: no raw payload leaks into HTML. */
function qrInfo() {
  const s = decodeQr();
  return {
    decoded: s.decoded,
    upiId: s.decoded ? s.upiId : null,
    payeeName: s.decoded ? s.payeeName : null,
    error: s.error,
    bytes: s.bytes,
    width: s.width,
    height: s.height,
    url: '/qr/upi-qr-original.jpg',
  };
}

/**
 * Standard UPI intent link built only from the verified payee address.
 * Used for the "open in UPI app" button on the client page.
 */
function upiIntent({ amountPaise, note }) {
  const s = decodeQr();
  if (!s.decoded) return null;
  const params = new URLSearchParams();
  params.set('pa', s.upiId);
  params.set('pn', s.payeeName || 'SR Creations');
  if (amountPaise && amountPaise > 0) params.set('am', (amountPaise / 100).toFixed(2));
  params.set('cu', 'INR');
  if (note) params.set('tn', String(note).slice(0, 60));
  return `upi://pay?${params.toString()}`;
}

module.exports = { decodeQr, qrInfo, upiIntent, QR_PATH, state };
