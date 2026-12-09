// Nightly backup: a consistent snapshot of the SQLite database plus the
// uploaded supporting documents, with retention.
//
//   node scripts/backup.mjs
//
// Environment (all optional):
//   SRC_DATA_DIR        where srcreations.db and uploads/ live
//   SRC_BACKUP_DIR      where copies are written (default: <data dir>/backups)
//   SRC_BACKUP_KEEP_DAYS how long to keep copies (default 30, newest 7 always kept)
//
// The database copy uses SQLite's VACUUM INTO, which produces a single
// consistent file even while the app is running and writing.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = process.env.SRC_DATA_DIR ? path.resolve(process.env.SRC_DATA_DIR) : path.join(APP_ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'srcreations.db');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const OUT_DIR = process.env.SRC_BACKUP_DIR ? path.resolve(process.env.SRC_BACKUP_DIR) : path.join(DATA_DIR, 'backups');
const KEEP_DAYS = Math.max(1, Number(process.env.SRC_BACKUP_KEEP_DAYS || 30));
const KEEP_MIN = 7;

function pad(n) {
  return String(n).padStart(2, '0');
}

function stamp(d = new Date()) {
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

function fail(message) {
  console.error(`backup failed: ${message}`);
  process.exit(1);
}

if (!fs.existsSync(DB_PATH)) fail(`no database at ${DB_PATH}`);
fs.mkdirSync(OUT_DIR, { recursive: true });

const ts = stamp();
const dbCopy = path.join(OUT_DIR, `srcreations-${ts}.db`);

// 1. Consistent database snapshot.
{
  const db = new DatabaseSync(DB_PATH);
  try {
    db.exec(`VACUUM INTO '${dbCopy.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

// 2. Prove the copy opens and holds the expected tables and rows.
{
  const check = new DatabaseSync(dbCopy);
  try {
    const integrity = String(check.prepare('PRAGMA integrity_check').get().integrity_check || '');
    if (integrity !== 'ok') fail(`integrity check on the copy said "${integrity}"`);
    const admins = Number(check.prepare('SELECT COUNT(*) AS c FROM admins').get().c);
    const orders = Number(check.prepare('SELECT COUNT(*) AS c FROM orders').get().c);
    const payments = Number(check.prepare('SELECT COUNT(*) AS c FROM payments').get().c);
    console.log(`database  ${dbCopy}`);
    console.log(`verified  integrity ok, ${admins} admin(s), ${orders} order(s), ${payments} payment(s)`);
  } finally {
    check.close();
  }
}

// 3. Uploaded documents (order files, expense receipts). Kept beside the
//    database copy so a restore brings back the files the records point at.
if (fs.existsSync(UPLOAD_DIR) && fs.readdirSync(UPLOAD_DIR).length > 0) {
  const archive = path.join(OUT_DIR, `uploads-${ts}.tar.gz`);
  const res = spawnSync('tar', ['-czf', archive, '-C', DATA_DIR, 'uploads'], { encoding: 'utf8' });
  if (res.status === 0) {
    console.log(`uploads   ${archive}`);
  } else {
    console.warn(`uploads   NOT backed up (tar exited ${res.status}): ${(res.stderr || '').trim()}`);
  }
} else {
  console.log('uploads   nothing uploaded yet, skipped');
}

// 4. Retention: delete copies older than KEEP_DAYS, always keep the newest few.
{
  const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  const copies = fs
    .readdirSync(OUT_DIR)
    .filter((f) => /^srcreations-\d{8}-\d{6}\.db$/.test(f) || /^uploads-\d{8}-\d{6}\.tar\.gz$/.test(f))
    .map((f) => ({ name: f, at: fs.statSync(path.join(OUT_DIR, f)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  let removed = 0;
  copies.forEach((item, index) => {
    if (index < KEEP_MIN) return;
    if (item.at >= cutoff) return;
    fs.unlinkSync(path.join(OUT_DIR, item.name));
    removed += 1;
  });
  console.log(`retention kept ${copies.length - removed} file(s), removed ${removed} older than ${KEEP_DAYS} days`);
}

console.log('backup done');
