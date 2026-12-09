'use strict';

// SR Creations Business Manager
// Plain Node HTTP server: routing, static files, sessions, CSRF, error pages.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

/* ------------------------------------------------------------------ .env */

function loadEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}
loadEnv();

const U = require('./lib/util');
const D = require('./lib/db');
const A = require('./lib/auth');
const B = require('./lib/body');
const UI = require('./lib/ui');
const QR = require('./lib/qr');
const GW = require('./lib/gateway');
const P = require('./lib/perm');
const adminRoutes = require('./routes/admin');
const orderRoutes = require('./routes/orders');
const billingRoutes = require('./routes/billing');
const reportRoutes = require('./routes/reports').routes;
const settingsRoutes = require('./routes/settings');
const publicRoutes = require('./routes/public');
const BOOT = require('./lib/boot');
const sql = require('./lib/sql');
const Storage = require('./lib/storage');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const STARTED_AT = new Date();

const MIME = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
};

/* --------------------------------------------------------------- responses */

function send(res, status, headers, body) {
  const list = Array.isArray(headers) ? headers : [headers || {}];
  for (const h of list) {
    for (const [k, v] of Object.entries(h)) {
      if (v !== undefined && v !== null) res.setHeader(k, v);
    }
  }
  res.statusCode = status;
  if (body === undefined || body === null) {
    res.end();
  } else if (Buffer.isBuffer(body)) {
    res.end(body);
  } else {
    res.setHeader('content-type', res.getHeader('content-type') || 'text/html; charset=utf-8');
    res.end(body);
  }
}

function securityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('permissions-policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; form-action 'self'; frame-ancestors 'self'; base-uri 'self'"
  );
}

function readFlash(req) {
  const cookies = A.parseCookies(req.headers.cookie);
  if (!cookies.src_flash) return null;
  try {
    const data = JSON.parse(Buffer.from(cookies.src_flash, 'base64url').toString('utf8'));
    return data && data.message ? data : null;
  } catch (_) {
    return null;
  }
}

function flashCookie(req, flash) {
  const value = Buffer.from(JSON.stringify(flash)).toString('base64url');
  return A.cookieHeader(req, 'src_flash', value, { maxAge: 25 });
}

function clearFlashCookie(req) {
  return A.cookieHeader(req, 'src_flash', '', { maxAge: 0 });
}

/* ------------------------------------------------------------------ static */

function serveStatic(ctx) {
  let rel = decodeURIComponent(ctx.url.pathname);
  if (rel === '/' || rel === '') return false;
  const full = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR)) return false;
  let stat;
  try {
    stat = fs.statSync(full);
  } catch (_) {
    return false;
  }
  if (!stat.isFile()) return false;
  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  if (ctx.req.headers['if-none-match'] === etag) {
    send(ctx.res, 304, { etag }, '');
    return true;
  }
  const cache = ext === '.jpg' || ext === '.png' ? 'public, max-age=86400' : 'public, max-age=600';
  send(
    ctx.res,
    200,
    {
      'content-type': type,
      'content-length': stat.size,
      'cache-control': cache,
      etag,
    },
    ctx.method === 'HEAD' ? undefined : fs.readFileSync(full)
  );
  return true;
}

/* ---------------------------------------------------------------- context */

function makeCtx(req, res) {
  const host = req.headers.host || `localhost:${PORT}`;
  const url = new URL(req.url || '/', `http://${host}`);
  return {
    req,
    res,
    method: req.method,
    url,
    path: url.pathname,
    query: url.searchParams,
    params: {},
    fields: {},
    files: [],
    auth: null,
    admin: null,
    csrf: '',
    flash: null,
    ip: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || String(req.socket.remoteAddress || ''),
    baseUrl: `${A.isHttps(req) ? 'https' : 'http'}://${host}`,
  };
}

const routes = [...adminRoutes, ...orderRoutes, ...billingRoutes, ...reportRoutes, ...settingsRoutes, ...publicRoutes];

function matchRoute(ctx) {
  for (const route of routes) {
    if (route.method !== ctx.method && !(route.method === 'GET' && ctx.method === 'HEAD')) continue;
    const m = route.pattern.exec(ctx.path);
    if (!m) continue;
    ctx.params = m.groups ? { ...m.groups } : {};
    return route;
  }
  return null;
}

/* ----------------------------------------------------------------- errors */

function errorPage(ctx, status, message, detail) {
  const isAdmin = ctx.path.startsWith('/admin');
  const body = `<div class="auth-wrap"><div class="auth-card">
    <div class="brand"><span class="brand-mark">SR</span><span class="brand-text"><strong>${UI.esc(
      D.getSetting('company_name')
    )}</strong><small>Business Manager</small></span></div>
    <h1>${UI.esc(status === 403 ? 'Not allowed' : status === 404 ? 'Page not found' : 'Something went wrong')}</h1>
    <p class="lead">${UI.esc(message)}</p>
    ${detail ? `<pre class="mono small" style="white-space:pre-wrap;background:#f7f4ee;padding:12px;border-radius:10px;overflow:auto">${UI.esc(
      detail
    )}</pre>` : ''}
    <div class="form-actions"><a class="btn btn-primary" href="${isAdmin ? '/admin' : '/'}">Go back</a></div>
  </div></div>`;
  send(ctx.res, status, { 'content-type': 'text/html; charset=utf-8' }, body);
}

/* ------------------------------------------------------------------ server */

async function handleRequest(req, res) {
  await ensureReady();
  const ctx = makeCtx(req, res);
  securityHeaders(res);
  ctx.flash = readFlash(req);

  try {
    // static assets first (public, no session)
    if ((ctx.method === 'GET' || ctx.method === 'HEAD') && serveStatic(ctx)) return;

    const route = matchRoute(ctx);
    if (!route) {
      errorPage(ctx, 404, 'That page does not exist.');
      return;
    }

    // body parsing for writes
    if (ctx.method === 'POST' || ctx.method === 'PUT' || ctx.method === 'PATCH') {
      const parsed = await B.parseBody(req);
      ctx.fields = parsed.fields;
      ctx.files = parsed.files;
    }

    // authentication for admin routes
    if (route.auth) {
      ctx.auth = (await A.currentAuth(req));
      if (!ctx.auth) {
        if (route.allowAnonymous) {
          // fall through (login/setup pages)
        } else {
          const next = encodeURIComponent(ctx.url.pathname + ctx.url.search);
          send(res, 302, { location: `/login?next=${next}` }, '');
          return;
        }
      }
      if (ctx.auth) {
        ctx.admin = ctx.auth.admin;
        ctx.csrf = A.csrfToken(ctx.auth);
      }
    }

    // CSRF on state-changing requests
    if (ctx.method === 'POST' && route.csrf !== false && ctx.auth) {
      const token = ctx.fields.csrf || req.headers['x-csrf-token'];
      if (!A.checkCsrf(ctx.auth, token)) {
        errorPage(ctx, 403, 'This form expired. Reload the page and try again.');
        return;
      }
    }

    // permission gate
    if (route.perm && ctx.admin && !P.canAccess(ctx.admin, route.perm)) {
      errorPage(ctx, 403, 'Your account does not have access to this section. Ask the owner to update your permissions.');
      return;
    }
    if (route.ownerOnly && ctx.admin && ctx.admin.role !== 'owner') {
      errorPage(ctx, 403, 'Only the owner can open this section.');
      return;
    }

    const result = await route.handler(ctx);
    if (!result) return; // handler already responded

    if (result.type === 'redirect') {
      const headers = { location: result.to };
      const cookies = [];
      if (result.flash) cookies.push(flashCookie(req, result.flash));
      cookies.push(clearFlashCookie(req));
      if (result.cookies) cookies.push(...result.cookies);
      if (cookies.length) headers['set-cookie'] = cookies;
      send(res, result.status || 302, headers, '');
      return;
    }
    if (result.type === 'file') {
      const headers = {
        'content-type': result.contentType || 'application/octet-stream',
        'content-length': result.buffer.length,
        'cache-control': 'private, no-store',
        'content-disposition': `${result.inline ? 'inline' : 'attachment'}; filename="${String(
          result.filename || 'download'
        ).replace(/"/g, '')}"`,
      };
      if (result.cookies) headers['set-cookie'] = result.cookies;
      send(res, result.status || 200, headers, result.buffer);
      return;
    }
    if (result.type === 'json') {
      send(res, result.status || 200, { 'content-type': 'application/json; charset=utf-8' }, JSON.stringify(result.data));
      return;
    }
    // html
    const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };
    if (result.cookies) headers['set-cookie'] = result.cookies;
    send(res, result.status || 200, headers, result.body);
  } catch (err) {
    const status = err instanceof U.HttpError ? err.status : 500;
    if (status >= 500) console.error('[error]', ctx.method, ctx.path, err);
    if (ctx.res.headersSent) {
      try {
        ctx.res.end();
      } catch (_) {
        /* ignore */
      }
      return;
    }
    try {
      errorPage(ctx, status, err.message || 'Unexpected error', status >= 500 && process.env.SRC_DEBUG ? err.stack : null);
    } catch (_) {
      send(res, status, { 'content-type': 'text/plain' }, 'Error');
    }
  }
}

/* -------------------------------------------------------------------- boot */

// One-time preparation, shared by the local server and the serverless entry
// point: create the schema if it is missing, then seed the owner account from
// the environment on a hosted install. Memoised, so it runs once per process.
let bootstrapped = null;
function ensureReady() {
  if (!bootstrapped) {
    bootstrapped = (async () => {
      await D.ready;
      const seed = await BOOT.seedOwnerFromEnv();
      if (seed.status === 'invalid') console.error(`  [config] ${seed.message}`);
      if (BOOT.setupClosed() && !(await D.hasAdmins())) {
        console.error(
          '  [config] SRC_SETUP_DISABLED=true but no admin account exists. ' +
            'Set SRC_ADMIN_EMAIL and SRC_ADMIN_PASSWORD, or remove SRC_SETUP_DISABLED.'
        );
      }
      return seed;
    })();
  }
  return bootstrapped;
}

const server = http.createServer(handleRequest);

async function start() {
  const SEED = await ensureReady();
  server.listen(PORT, HOST, async () => {
    const qr = QR.qrInfo();
    if (qr.decoded && !String(D.getSetting('upi_id') || '').trim()) {
      await D.setSetting('upi_id', qr.upiId);
    }
    const gw = GW.status();
    const s = D.allSettings();
    console.log('');
    console.log(`  ${s.company_name} Business Manager`);
    console.log(`  running at http://localhost:${PORT}  (bound ${HOST}:${PORT})`);
    console.log(`  database   ${D.DB_PATH || `postgres (${sql.describe})`}`);
    console.log(
      `  admin      ${
        (await D.hasAdmins())
          ? SEED.status === 'seeded'
            ? `owner account created from environment (${SEED.email})`
            : 'account ready'
          : BOOT.setupClosed()
            ? 'MISSING - setup is disabled, set SRC_ADMIN_EMAIL/SRC_ADMIN_PASSWORD'
            : 'first-run setup needed at /setup'
      }`
    );
    console.log(`  setup form ${BOOT.setupClosed() ? 'closed (SRC_SETUP_DISABLED=true)' : 'available on first run only'}`);
    console.log(`  storage    ${Storage.MODE}${Storage.MODE === 'supabase' ? ` (bucket ${Storage.BUCKET})` : ''}`);
    console.log(
      `  UPI QR     ${qr.decoded ? `decoded cleanly, UPI ID ${qr.upiId}` : `not decoded (${qr.error || 'no payload'})`}`
    );
    console.log(`  ReservePay ${gw.connected ? `configured${gw.sandbox ? ' (test mode)' : ''}` : `not connected (missing ${gw.missing.length} env values)`}`);
    console.log(`  started    ${U.istStamp(STARTED_AT)} IST`);
    console.log('');
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error('[boot] failed to start:', err);
    process.exit(1);
  });
  process.on('SIGTERM', () => server.close(() => process.exit(0)));
  process.on('SIGINT', () => server.close(() => process.exit(0)));
}

// Exported for the Vercel entry point (api/index.js), which re-uses the same
// request handler without opening a listening socket.
module.exports = { server, handleRequest, ensureReady, start };
