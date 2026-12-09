'use strict';

// File storage for uploaded documents (order reference files, final PPT files,
// expense receipts).
//
// Two modes:
//   local     files live in the data directory, exactly as before
//   supabase  files live in a Supabase Storage bucket
//
// Supabase mode never streams a large file through the app: the browser asks
// the server for a one-time signed upload URL, uploads straight to Supabase,
// and then posts the storage key back so the row can be recorded. Downloads
// redirect to a short-lived signed URL. The service-role key stays on the
// server; the browser only ever sees a single-use token.
//
// Environment:
//   SUPABASE_URL                 e.g. https://abcdefgh.supabase.co
//   SUPABASE_SERVICE_ROLE_KEY    service role key (server only, never shipped)
//   SUPABASE_STORAGE_BUCKET      bucket name, default 'srcreations'
//   SRC_STORAGE=local|supabase   force a mode (default: supabase when the two
//                                Supabase values are present, else local)

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const D = require('./db');

function env(name) {
  const v = process.env[name];
  return v === undefined || v === null ? '' : String(v).trim();
}

const SUPABASE_URL = env('SUPABASE_URL').replace(/\/+$/, '');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SERVICE_KEY');
const BUCKET = env('SUPABASE_STORAGE_BUCKET') || 'srcreations';

const forced = env('SRC_STORAGE').toLowerCase();
const MODE =
  forced === 'local' || forced === 'supabase'
    ? forced
    : SUPABASE_URL && SERVICE_KEY
      ? 'supabase'
      : 'local';

if (MODE === 'supabase' && (!SUPABASE_URL || !SERVICE_KEY)) {
  throw new Error('SRC_STORAGE=supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
}

const LOCAL_DIR = D.UPLOAD_DIR || path.join(require('node:os').tmpdir(), 'srcreations-uploads');

function safeName(name) {
  const base = String(name || 'file').split(/[\\/]/).pop();
  return base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'file';
}

/** Storage key for a new upload. Local keeps a flat filename; Supabase nests by purpose. */
function makeKey({ prefix = 'files', filename = 'file', scope = '' } = {}) {
  const ext = path.extname(filename).slice(0, 12).replace(/[^A-Za-z0-9.]/g, '');
  const stamp = Date.now();
  const rand = crypto.randomBytes(4).toString('hex');
  if (MODE === 'local') return `${prefix}-${stamp}-${rand}${ext}`;
  const folder = String(scope || prefix).replace(/[^A-Za-z0-9/_-]/g, '');
  return `${folder}/${stamp}-${rand}${ext}`;
}

function assertKey(key) {
  const value = String(key || '');
  if (!value || value.length > 300 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) || value.includes('..')) {
    const err = new Error('That file reference is not valid.');
    err.status = 400;
    throw err;
  }
  return value;
}

function headers(extra = {}) {
  return {
    authorization: `Bearer ${SERVICE_KEY}`,
    apikey: SERVICE_KEY,
    ...extra,
  };
}

/* ------------------------------------------------------------------ uploads */

/**
 * A one-time signed upload URL for the browser. Local mode returns
 * { mode: 'local' } and the browser posts the file to the app as before.
 */
async function signUpload({ key, mime }) {
  const safeKey = assertKey(key);
  if (MODE === 'local') return { mode: 'local', key: safeKey };

  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/upload/sign/${BUCKET}/${safeKey}`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: '{}',
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Storage refused the upload (HTTP ${res.status}). ${text.slice(0, 200)}`.trim());
  }
  const data = await res.json();
  const signed = data.signedURL || data.signedUrl || '';
  if (!signed) throw new Error('Storage did not return an upload URL.');
  return {
    mode: 'supabase',
    key: safeKey,
    method: 'PUT',
    uploadUrl: `${SUPABASE_URL}/storage/v1${signed.startsWith('/') ? '' : '/'}${signed}`,
    headers: { 'content-type': mime || 'application/octet-stream', 'x-upsert': 'false' },
  };
}

/** Server-side write, used by the local build and as a fallback. */
async function put(key, buffer, mime) {
  const safeKey = assertKey(key);
  if (MODE === 'local') {
    fs.mkdirSync(path.dirname(path.join(LOCAL_DIR, safeKey)), { recursive: true });
    fs.writeFileSync(path.join(LOCAL_DIR, safeKey), buffer);
    return safeKey;
  }
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${safeKey}`, {
    method: 'POST',
    headers: headers({ 'content-type': mime || 'application/octet-stream', 'x-upsert': 'true' }),
    body: buffer,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Storage rejected the file (HTTP ${res.status}). ${text.slice(0, 200)}`.trim());
  }
  return safeKey;
}

async function read(key) {
  const safeKey = assertKey(key);
  if (MODE === 'local') return fs.readFileSync(path.join(LOCAL_DIR, safeKey));
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${safeKey}`, { headers: headers() });
  if (!res.ok) throw new Error(`Storage could not return that file (HTTP ${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

async function exists(key) {
  const safeKey = assertKey(key);
  if (MODE === 'local') return fs.existsSync(path.join(LOCAL_DIR, safeKey));
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${safeKey}`, {
    method: 'HEAD',
    headers: headers(),
  });
  return res.ok;
}

async function remove(key) {
  const safeKey = assertKey(key);
  if (MODE === 'local') {
    try {
      fs.unlinkSync(path.join(LOCAL_DIR, safeKey));
    } catch (_) {
      /* already gone */
    }
    return true;
  }
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${safeKey}`, {
    method: 'DELETE',
    headers: headers(),
  });
  return res.ok;
}

/** Short-lived download URL, or null in local mode (the app serves the file). */
async function signedUrl(key, seconds = 300, downloadName = '') {
  const safeKey = assertKey(key);
  if (MODE === 'local') return null;
  const body = { expiresIn: Math.max(10, Math.min(3600, Number(seconds) || 300)) };
  if (downloadName) body.download = downloadName;
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${safeKey}`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Storage could not sign that link (HTTP ${res.status}). ${text.slice(0, 200)}`.trim());
  }
  const data = await res.json();
  const signed = data.signedURL || data.signedUrl || '';
  if (!signed) throw new Error('Storage did not return a download URL.');
  return `${SUPABASE_URL}/storage/v1${signed.startsWith('/') ? '' : '/'}${signed}`;
}

module.exports = {
  MODE,
  BUCKET: MODE === 'supabase' ? BUCKET : null,
  makeKey,
  signUpload,
  put,
  read,
  exists,
  remove,
  signedUrl,
};
