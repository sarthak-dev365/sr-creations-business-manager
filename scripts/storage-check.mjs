// Checks the Supabase Storage client without a Supabase project: the network is
// stubbed and every request the app would make is inspected (URL, method,
// headers, body). This proves the wiring is right; it cannot prove the bucket
// exists or that the keys are valid. Those need the real project.
//
//   node --no-warnings scripts/storage-check.mjs

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

process.env.SUPABASE_URL = 'https://demo-project.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key';
process.env.SUPABASE_STORAGE_BUCKET = 'srcreations';
process.env.SRC_STORAGE = 'supabase';
process.env.SRC_DATA_DIR = '/tmp/storage-check-data';

const calls = [];
let mode = 'sign';

globalThis.fetch = async (url, options = {}) => {
  calls.push({
    url: String(url),
    method: options.method || 'GET',
    headers: options.headers || {},
    body: typeof options.body === 'string' ? options.body : options.body ? '<binary>' : undefined,
  });
  if (mode === 'sign') {
    // Echo the path we were asked about, the way the real API does.
    const pathPart = String(url).replace('https://demo-project.supabase.co/storage/v1', '');
    return {
      ok: true,
      status: 200,
      json: async () => ({ signedURL: pathPart + '?token=abc123' }),
      text: async () => '',
    };
  }
  if (mode === 'download-sign') {
    const pathPart = String(url).replace('https://demo-project.supabase.co/storage/v1', '');
    return {
      ok: true,
      status: 200,
      json: async () => ({ signedURL: pathPart + '?token=dl456' }),
      text: async () => '',
    };
  }
  if (mode === 'head') {
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }
  return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
};

const Storage = require('../lib/storage');

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const key = Storage.makeKey({ prefix: 'order-file', filename: 'Deck Final v2.pptx', scope: 'orders/7' });

check('storage mode is supabase', Storage.MODE === 'supabase', `mode=${Storage.MODE}`);
check('key is namespaced and safe', /^orders\/7\/\d+-[a-f0-9]+\.pptx$/.test(key), key);

const signed = await Storage.signUpload({ key, mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' });
const signCall = calls[calls.length - 1];
check(
  'sign request hits the storage sign endpoint',
  signCall.url === `https://demo-project.supabase.co/storage/v1/object/upload/sign/srcreations/${key}` && signCall.method === 'POST',
  `${signCall.method} ${signCall.url}`
);
check(
  'service role key travels as a bearer token',
  String(signCall.headers.authorization) === 'Bearer service-role-test-key',
  'authorization header set server-side only'
);
check(
  'browser receives a full one-time upload URL',
  signed.uploadUrl === `https://demo-project.supabase.co/storage/v1/object/upload/sign/srcreations/${key}?token=abc123` &&
    signed.method === 'PUT',
  signed.uploadUrl
);

mode = 'download-sign';
const url = await Storage.signedUrl(key, 300, 'Deck Final v2.pptx');
const signDown = calls[calls.length - 1];
check(
  'download link is signed for a short window',
  /\/object\/sign\/srcreations\//.test(signDown.url) && JSON.parse(signDown.body).expiresIn === 300,
  `expiresIn=${JSON.parse(signDown.body).expiresIn}`
);
check('signed download URL is absolute', String(url).startsWith('https://demo-project.supabase.co/storage/v1/object/sign/'), url);

mode = 'head';
const present = await Storage.exists(key);
check('existence check uses HEAD on the object', present === true && calls[calls.length - 1].method === 'HEAD', 'HEAD object');

await Storage.remove(key);
const del = calls[calls.length - 1];
check('delete targets the object path', del.method === 'DELETE' && del.url.endsWith(`/storage/v1/object/srcreations/${key}`), `${del.method} ${del.url}`);

let rejected = false;
try {
  Storage.makeKey({ prefix: 'x', filename: '../../etc/passwd', scope: 'orders/1' });
} catch (_) {
  rejected = true;
}
const traversalKey = Storage.makeKey({ prefix: 'x', filename: '../../etc/passwd', scope: 'orders/1' });
check(
  'path traversal in a filename is neutralised',
  !traversalKey.includes('..'),
  traversalKey
);

const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
