'use strict';

// Admin authentication: bcrypt password hashes, opaque session cookies stored
// as SHA-256 hashes, per-session CSRF tokens, and simple login throttling.

const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const D = require('./db');
const U = require('./util');

const COOKIE = 'src_session';
const SESSION_HOURS = 12;
const BCRYPT_ROUNDS = 12;

/* --------------------------------------------------------------- passwords */

function hashPassword(password) {
  return bcrypt.hashSync(String(password), BCRYPT_ROUNDS);
}

function verifyPassword(password, hash) {
  try {
    return bcrypt.compareSync(String(password), String(hash));
  } catch (_) {
    return false;
  }
}

function passwordProblem(password) {
  const p = String(password || '');
  if (p.length < 10) return 'Use at least 10 characters.';
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) return 'Use at least one letter and one number.';
  return null;
}

/* ---------------------------------------------------------------- sessions */

function parseCookies(header) {
  const out = {};
  String(header || '')
    .split(';')
    .forEach((part) => {
      const idx = part.indexOf('=');
      if (idx < 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    });
  return out;
}

function isHttps(req) {
  return (
    req.socket && req.socket.encrypted
      ? true
      : String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https'
  );
}

function cookieHeader(req, name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  if (isHttps(req)) parts.push('Secure');
  return parts.join('; ');
}

async function createSession(req, adminId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = U.sha256(token);
  const csrf = crypto.randomBytes(24).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 3600 * 1000);
  (await D.db
    .prepare(
      'INSERT INTO sessions(id, admin_id, csrf, created_at, expires_at, ip, user_agent) VALUES(?,?,?,?,?,?,?)'
    )
    .run(
      id,
      adminId,
      csrf,
      U.istStamp(now),
      U.istStamp(expires),
      String(req.socket.remoteAddress || '').slice(0, 60),
      String(req.headers['user-agent'] || '').slice(0, 200)
    ));
  // opportunistic cleanup of expired sessions
  (await D.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(U.istStamp()));
  return {
    token,
    csrf,
    cookie: cookieHeader(req, COOKIE, token, { maxAge: SESSION_HOURS * 3600 }),
  };
}

async function destroySession(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) (await D.db.prepare('DELETE FROM sessions WHERE id = ?').run(U.sha256(token)));
  return cookieHeader(req, COOKIE, '', { maxAge: 0 });
}

/** Returns { admin, session } or null. */
async function currentAuth(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const row = (await D.db
    .prepare(
      `SELECT s.id AS session_id, s.csrf, s.expires_at, a.id, a.name, a.email, a.role, a.permissions
       FROM sessions s JOIN admins a ON a.id = s.admin_id
       WHERE s.id = ?`
    )
    .get(U.sha256(token)));
  if (!row) return null;
  if (row.expires_at < U.istStamp()) {
    (await D.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id));
    return null;
  }
  return {
    admin: { id: Number(row.id), name: row.name, email: row.email, role: row.role, permissions: row.permissions },
    session: { id: row.session_id, csrf: row.csrf },
  };
}

/* ------------------------------------------------------------- throttling */

const attempts = new Map(); // ip -> { count, firstAt, blockedUntil }

function loginThrottle(ip) {
  const now = Date.now();
  const rec = attempts.get(ip);
  if (!rec) return { blocked: false, remaining: 8 };
  if (rec.blockedUntil && rec.blockedUntil > now) {
    return { blocked: true, retryInMin: Math.ceil((rec.blockedUntil - now) / 60000) };
  }
  return { blocked: false, remaining: Math.max(0, 8 - rec.count) };
}

function noteLoginFailure(ip) {
  const now = Date.now();
  const rec = attempts.get(ip) || { count: 0, firstAt: now, blockedUntil: 0 };
  if (now - rec.firstAt > 15 * 60000) {
    rec.count = 0;
    rec.firstAt = now;
  }
  rec.count += 1;
  if (rec.count >= 8) rec.blockedUntil = now + 15 * 60000;
  attempts.set(ip, rec);
}

function clearLoginFailures(ip) {
  attempts.delete(ip);
}

function csrfToken(auth) {
  return auth && auth.session ? auth.session.csrf : '';
}

function checkCsrf(auth, provided) {
  if (!auth || !auth.session) return false;
  const a = Buffer.from(String(auth.session.csrf));
  const b = Buffer.from(String(provided || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  COOKIE,
  hashPassword,
  verifyPassword,
  passwordProblem,
  parseCookies,
  createSession,
  destroySession,
  currentAuth,
  loginThrottle,
  noteLoginFailure,
  clearLoginFailures,
  csrfToken,
  checkCsrf,
  cookieHeader,
  isHttps,
};
