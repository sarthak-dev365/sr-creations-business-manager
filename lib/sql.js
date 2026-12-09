'use strict';

// Database driver abstraction.
//
// The app talks to one tiny surface: `db.prepare(sql).get/all/run(...)` plus
// `db.exec(sql)` and `tx(fn)`. Two backends implement it:
//
//   sqlite    (default)  Node's built-in node:sqlite, one file on disk
//   postgres  (hosted)   Supabase / any Postgres, via `pg`
//
// Both return promises, so every call site awaits. Awaiting a plain value is
// legal, which is why the local SQLite build and the hosted Postgres build run
// the exact same route code.
//
// Backend selection:
//   SRC_DB=postgres, or DATABASE_URL set            -> postgres
//   SRC_DB=sqlite                                    -> sqlite (explicit)
//   SRC_PG_DRIVER=pglite                             -> in-process Postgres for tests
//
// SQL written for SQLite is translated for Postgres on the way through:
// `?` placeholders become `$1..$n`, `LIKE` becomes `ILIKE` (SQLite's LIKE is
// case-insensitive, Postgres's is not), `INSERT OR IGNORE` becomes
// `ON CONFLICT DO NOTHING`, `COLLATE NOCASE` is dropped, and INSERTs get
// `RETURNING *` so the caller still receives `lastInsertRowid`.

const path = require('node:path');
const fs = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');

function env(name) {
  const v = process.env[name];
  return v === undefined || v === null ? '' : String(v).trim();
}

function chooseBackend() {
  const explicit = env('SRC_DB').toLowerCase();
  if (explicit === 'postgres' || explicit === 'pg') return 'postgres';
  if (explicit === 'sqlite') return 'sqlite';
  if (env('DATABASE_URL') || env('POSTGRES_URL')) return 'postgres';
  return 'sqlite';
}

/* --------------------------------------------------------------- translating */

/** `?` -> `$1..$n`, skipping quoted strings. */
function numberedPlaceholders(sql) {
  let out = '';
  let n = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      inString = !inString;
      out += ch;
      continue;
    }
    if (!inString && ch === '?') {
      n += 1;
      out += `$${n}`;
      continue;
    }
    out += ch;
  }
  return out;
}

function translateForPostgres(sql) {
  const original = String(sql);
  const ignoreConflict = /^\s*INSERT\s+OR\s+IGNORE\b/i.test(original);
  let s = original
    .replace(/\bINSERT\s+OR\s+IGNORE\s+INTO\b/gi, 'INSERT INTO')
    .replace(/\bLIKE\b/gi, 'ILIKE')
    .replace(/\s+COLLATE\s+NOCASE/gi, '');
  s = numberedPlaceholders(s);
  const isInsert = /^\s*INSERT\b/i.test(s);
  if (ignoreConflict && !/ON\s+CONFLICT/i.test(s)) {
    s = `${s.replace(/;\s*$/, '')} ON CONFLICT DO NOTHING`;
  }
  if (isInsert && !/\bRETURNING\b/i.test(s)) {
    s = `${s.replace(/;\s*$/, '')} RETURNING *`;
  }
  return s;
}

/* ------------------------------------------------------------------ sqlite */

function sqliteBackend() {
  const originalEmitWarning = process.emitWarning;
  process.emitWarning = function patched(warning, ...rest) {
    const text = typeof warning === 'string' ? warning : warning && warning.message;
    if (text && /SQLite is an experimental feature/i.test(text)) return undefined;
    return originalEmitWarning.call(process, warning, ...rest);
  };

  const { DatabaseSync } = require('node:sqlite');
  const DATA_DIR = env('SRC_DATA_DIR') ? path.resolve(env('SRC_DATA_DIR')) : path.join(__dirname, '..', 'data');
  const DB_PATH = path.join(DATA_DIR, 'srcreations.db');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const handle = new DatabaseSync(DB_PATH);
  handle.exec('PRAGMA journal_mode = WAL;');
  handle.exec('PRAGMA foreign_keys = ON;');
  handle.exec('PRAGMA busy_timeout = 5000;');

  return {
    kind: 'sqlite',
    DATA_DIR,
    DB_PATH,
    async exec(sql) {
      handle.exec(sql);
    },
    prepare(sql) {
      const stmt = handle.prepare(sql);
      return {
        async get(...params) {
          return stmt.get(...params);
        },
        async all(...params) {
          return stmt.all(...params);
        },
        async run(...params) {
          const r = stmt.run(...params);
          return { changes: Number(r.changes || 0), lastInsertRowid: r.lastInsertRowid === undefined ? null : r.lastInsertRowid };
        },
      };
    },
    async tx(fn) {
      handle.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn();
        handle.exec('COMMIT');
        return result;
      } catch (err) {
        try {
          handle.exec('ROLLBACK');
        } catch (_) {
          /* ignore */
        }
        throw err;
      }
    },
    async size() {
      try {
        return fs.statSync(DB_PATH).size;
      } catch (_) {
        return 0;
      }
    },
    async close() {
      handle.close();
    },
  };
}

/* ---------------------------------------------------------------- postgres */

function postgresBackend() {
  const store = new AsyncLocalStorage();
  const driver = env('SRC_PG_DRIVER').toLowerCase();

  let query; // async (text, params) => { rows, rowCount }
  let connect; // async () => { query, release }
  let execMulti; // async (text) => void, multiple statements allowed
  let closeAll;
  let describe;

  if (driver === 'pglite') {
    // Test-only: real Postgres (WASM) inside this process. Used by the
    // end-to-end script so the Postgres code path runs on the real grammar
    // without a Supabase project. Not used in production.
    const { PGlite } = require('@electric-sql/pglite');
    const mem = new PGlite();
    query = async (text, params) => {
      const res = await mem.query(text, params);
      return {
        rows: res.rows || [],
        rowCount: res.affectedRows === undefined || res.affectedRows === null ? (res.rows || []).length : res.affectedRows,
      };
    };
    connect = async () => ({ query, release() {} });
    execMulti = async (text) => {
      await mem.exec(text);
    };
    closeAll = () => mem.close();
    describe = 'pglite (in-process Postgres, test only)';
  } else {
    const { Pool, types } = require('pg');
    types.setTypeParser(20, (v) => (v === null ? null : Number(v))); // int8
    types.setTypeParser(1700, (v) => (v === null ? null : Number(v))); // numeric
    const connectionString = env('DATABASE_URL') || env('POSTGRES_URL');
    const sslMode = env('SRC_PG_SSL').toLowerCase();
    const isLocal = /(^|@)(localhost|127\.0\.0\.1)[:/]/.test(connectionString);
    const pool = new Pool({
      connectionString,
      max: Number(env('SRC_PG_POOL') || 5),
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 15000,
      ssl: isLocal || sslMode === 'off' ? false : sslMode === 'no-verify' ? { rejectUnauthorized: false } : true,
    });
    pool.on('error', (err) => console.error('[db] idle client error', err.message));
    query = (text, params) => pool.query(text, params);
    connect = () => pool.connect();
    execMulti = async (text) => {
      await pool.query(text);
    };
    closeAll = () => pool.end();
    describe = 'postgres';
  }

  function runner() {
    const txStore = store.getStore();
    if (txStore && txStore.client) return (text, params) => txStore.client.query(text, params);
    return query;
  }

  return {
    kind: 'postgres',
    describe,
    DATA_DIR: null,
    DB_PATH: null,
    async exec(sql) {
      // Schema DDL: several statements in one string, no parameters.
      await execMulti(sql);
    },
    prepare(sql) {
      const text = translateForPostgres(sql);
      return {
        async get(...params) {
          const res = await runner()(text, params);
          return res.rows[0] || undefined;
        },
        async all(...params) {
          const res = await runner()(text, params);
          return res.rows;
        },
        async run(...params) {
          const res = await runner()(text, params);
          const row = res.rows && res.rows[0];
          return {
            changes: Number(res.rowCount || 0),
            lastInsertRowid: row && row.id !== undefined ? row.id : null,
          };
        },
      };
    },
    async tx(fn) {
      const client = await connect();
      try {
        await client.query('BEGIN');
        const result = await store.run({ client }, fn);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch (_) {
          /* ignore */
        }
        throw err;
      } finally {
        if (client.release) client.release();
      }
    },
    async size() {
      const res = await runner()('SELECT pg_database_size(current_database()) AS bytes', undefined);
      return Number((res.rows[0] || {}).bytes || 0);
    },
    async close() {
      if (closeAll) await closeAll();
    },
  };
}

/* ------------------------------------------------------------------ facade */

const kind = chooseBackend();
const backend = kind === 'postgres' ? postgresBackend() : sqliteBackend();

module.exports = {
  kind: backend.kind,
  describe: backend.describe || backend.kind,
  DATA_DIR: backend.DATA_DIR,
  DB_PATH: backend.DB_PATH,
  exec: (sql) => backend.exec(sql),
  prepare: (sql) => backend.prepare(sql),
  tx: (fn) => backend.tx(fn),
  size: () => backend.size(),
  close: () => backend.close(),
  translateForPostgres,
};
