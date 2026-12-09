// Reset an admin password from the server console. Use this when the owner
// password is lost: there is no email-based password reset, by design.
//
//   SRC_NEW_PASSWORD='new password' node scripts/reset-password.mjs --email you@example.com
//
// Passing the password in the environment keeps it out of the shell history and
// out of `ps`. Without SRC_NEW_PASSWORD the script asks for it on the terminal.
// All sessions for that account are signed out.

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(APP_ROOT);

const D = require('../lib/db');
const A = require('../lib/auth');
const U = require('../lib/util');

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? String(process.argv[i + 1] || '') : '';
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  return new Promise((resolve) => rl.question(question, (answer) => {
    rl.close();
    resolve(answer);
  }));
}

async function main() {
  const email = (arg('email') || '').trim().toLowerCase();
  if (!email) {
    console.error('Usage: SRC_NEW_PASSWORD="..." node scripts/reset-password.mjs --email you@example.com');
    const admins = D.db.prepare('SELECT email FROM admins ORDER BY id').all();
    console.error(admins.length ? `Accounts on this install: ${admins.map((a) => a.email).join(', ')}` : 'No admin accounts exist yet.');
    process.exit(1);
  }

  const admin = D.db.prepare('SELECT id, email, role FROM admins WHERE email = ? COLLATE NOCASE').get(email);
  if (!admin) {
    console.error(`No admin account with the email ${email}.`);
    process.exit(1);
  }

  let password = String(process.env.SRC_NEW_PASSWORD || arg('password') || '');
  if (!password) password = await ask(`New password for ${admin.email}: `);
  const problem = A.passwordProblem(password);
  if (problem) {
    console.error(`Password rejected: ${problem}`);
    process.exit(1);
  }

  D.db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(A.hashPassword(password), admin.id);
  const killed = D.db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(admin.id);
  D.logActivity({
    adminId: admin.id,
    actor: 'server-console',
    action: 'admin.password_reset_cli',
    entity: 'admin',
    entityId: admin.id,
    detail: `Password reset from the server console; ${killed.changes} session(s) signed out`,
  });
  console.log(`Password updated for ${admin.email} (${admin.role}). ${killed.changes} session(s) signed out.`);
  console.log(`Database: ${D.DB_PATH}`);
}

main().catch((err) => {
  console.error('reset failed:', err && err.message ? err.message : err);
  process.exit(1);
});
