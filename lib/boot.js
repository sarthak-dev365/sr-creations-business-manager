'use strict';

// Deployment-time bootstrapping.
//
// On a hosted install the owner account is created from environment variables
// at boot, so there is never a moment where a stranger can reach the first-run
// setup form and claim the installation. Everything here is optional: with no
// SRC_ADMIN_* values the app behaves exactly like the local version and shows
// the setup form on first run.

const D = require('./db');
const A = require('./auth');
const U = require('./util');
const P = require('./perm');

const COMPANY_SETTINGS = [
  ['SRC_COMPANY_NAME', 'company_name'],
  ['SRC_COMPANY_PHONE', 'company_phone'],
  ['SRC_COMPANY_EMAIL', 'company_email'],
  ['SRC_COMPANY_ADDRESS', 'company_address'],
  ['SRC_COMPANY_GSTIN', 'company_gstin'],
];

function envValue(name) {
  const v = process.env[name];
  return v === undefined || v === null ? '' : String(v).trim();
}

/** True when this install refuses to show the first-run setup form at all. */
function setupClosed() {
  return envValue('SRC_SETUP_DISABLED').toLowerCase() === 'true';
}

async function applyCompanySettings() {
  for (const [envName, settingKey] of COMPANY_SETTINGS) {
    const value = envValue(envName);
    if (!value) continue;
    if (String(D.getSetting(settingKey) || '').trim()) continue;
    (await D.setSetting(settingKey, U.str(value, 400)));
  }
}

/**
 * Create the owner account from SRC_ADMIN_EMAIL / SRC_ADMIN_PASSWORD when the
 * database has no admin yet. Returns a small status object for the boot log.
 */
async function seedOwnerFromEnv() {
  const email = envValue('SRC_ADMIN_EMAIL').toLowerCase();
  const password = String(process.env.SRC_ADMIN_PASSWORD || '');
  const name = U.str(envValue('SRC_ADMIN_NAME'), 80) || 'Owner';

  if (!email && !password) return { status: 'not-configured' };
  if (!email || !password) {
    return { status: 'invalid', message: 'Set both SRC_ADMIN_EMAIL and SRC_ADMIN_PASSWORD, or neither.' };
  }
  if ((await D.hasAdmins())) {
    (await applyCompanySettings());
    return { status: 'exists' };
  }
  if (!U.isEmail(email)) {
    return { status: 'invalid', message: 'SRC_ADMIN_EMAIL is not a valid email address.' };
  }
  const problem = A.passwordProblem(password);
  if (problem) {
    return { status: 'invalid', message: `SRC_ADMIN_PASSWORD was rejected: ${problem}` };
  }

  const info = (await D.db
    .prepare('INSERT INTO admins(name, email, password_hash, role, permissions, created_at) VALUES(?,?,?,?,?,?)')
    .run(name, email, A.hashPassword(password), 'owner', JSON.stringify(P.ALL), U.istStamp()));
  const adminId = Number(info.lastInsertRowid);
  (await applyCompanySettings());
  (await D.logActivity({
    adminId,
    actor: email,
    action: 'setup.owner_seeded',
    entity: 'admin',
    entityId: adminId,
    detail: 'Owner account created from environment variables at boot',
  }));
  return { status: 'seeded', email };
}

module.exports = { seedOwnerFromEnv, setupClosed };
