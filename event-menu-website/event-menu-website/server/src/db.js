/**
 * Database layer for Kittiyaal-Ooty.
 *
 * Production / Railway: Postgres, via DATABASE_URL (set automatically when
 * you add the Railway Postgres plugin). Set DB_DRIVER=postgres explicitly
 * if you want to force it.
 *
 * Local verification only: if Postgres is not available, set
 * DB_DRIVER=sqlite and DATABASE_FILE=./data.db to use the built-in
 * node:sqlite engine instead. The shipped Railway config always uses
 * Postgres — SQLite is a local-dev fallback only.
 *
 * All SQL in the app is written with Postgres-style $1, $2 placeholders;
 * the SQLite adapter rewrites them to ? automatically.
 */
'use strict';

const crypto = require('crypto');
const { Pool } = require('pg');

/**
 * Unguessable guest-link reference for an event: 16 random bytes,
 * base64url-encoded (22 characters, URL-safe). Links are
 * /?event=<token> — they contain no event name and no numeric id, so
 * they cannot be guessed or enumerated.
 */
function newShareToken() {
  return crypto.randomBytes(16).toString('base64url');
}

const driver = (() => {
  if (process.env.DB_DRIVER) return process.env.DB_DRIVER.toLowerCase();
  if ((process.env.DATABASE_URL || '').startsWith('sqlite:')) return 'sqlite';
  return 'postgres';
})();

let pool = null;
let sqliteDb = null;

function pgPool() {
  if (!pool) {
    const connectionString =
      process.env.DATABASE_URL ||
      'postgres://postgres:postgres@localhost:5432/event_menu';
    pool = new Pool({ connectionString });
    pool.on('error', (err) => console.error('[db] pg pool error', err.message));
  }
  return pool;
}

function sqlite() {
  if (!sqliteDb) {
    const { DatabaseSync } = require('node:sqlite');
    const file = (process.env.DATABASE_URL || '').replace(/^sqlite:/, '') ||
      process.env.DATABASE_FILE ||
      './data.db';
    sqliteDb = new DatabaseSync(file);
    sqliteDb.exec('PRAGMA foreign_keys = ON');
  }
  return sqliteDb;
}

/** Rewrite $1, $2, ... placeholders to ? for SQLite. */
function toSqliteParams(text, params) {
  let i = 0;
  const sql = text.replace(/\$\d+/g, () => '?');
  return { sql, params: params || [] };
}

const SCHEMA_PG = `
CREATE TABLE IF NOT EXISTS events (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  event_date TEXT,
  location TEXT,
  notes TEXT,
  creator_email TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL,
  share_token TEXT,
  released BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS dishes (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  total_servings INTEGER NOT NULL DEFAULT 0 CHECK (total_servings >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reservations (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (event_id, email)
);
CREATE INDEX IF NOT EXISTS idx_dishes_event ON dishes(event_id);
CREATE INDEX IF NOT EXISTS idx_reservations_dish ON reservations(dish_id);
CREATE INDEX IF NOT EXISTS idx_reservations_event ON reservations(event_id);
CREATE INDEX IF NOT EXISTS idx_events_creator ON events(creator_email);
`;

const SCHEMA_SQLITE = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  event_date TEXT,
  location TEXT,
  notes TEXT,
  creator_email TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL,
  share_token TEXT,
  released INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS dishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  total_servings INTEGER NOT NULL DEFAULT 0 CHECK (total_servings >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (event_id, email)
);
CREATE INDEX IF NOT EXISTS idx_dishes_event ON dishes(event_id);
CREATE INDEX IF NOT EXISTS idx_reservations_dish ON reservations(dish_id);
CREATE INDEX IF NOT EXISTS idx_reservations_event ON reservations(event_id);
CREATE INDEX IF NOT EXISTS idx_events_creator ON events(creator_email);
`;

async function init() {
  if (driver === 'sqlite') {
    sqlite().exec(SCHEMA_SQLITE);
    // Migration for databases created before share_token existed:
    // SQLite has no ADD COLUMN IF NOT EXISTS, so check first.
    const cols = sqlite().prepare('PRAGMA table_info(events)').all();
    if (!cols.some((c) => c.name === 'share_token')) {
      sqlite().exec('ALTER TABLE events ADD COLUMN share_token TEXT');
    }
    // Migration for databases created before reservations had a name column.
    const resCols = sqlite().prepare('PRAGMA table_info(reservations)').all();
    if (!resCols.some((c) => c.name === 'name')) {
      sqlite().exec("ALTER TABLE reservations ADD COLUMN name TEXT NOT NULL DEFAULT ''");
    }
    sqlite().exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_events_share_token ON events(share_token)');
  } else {
    await pgPool().query(SCHEMA_PG);
    // Migration for databases created before share_token existed.
    await pgPool().query('ALTER TABLE events ADD COLUMN IF NOT EXISTS share_token TEXT');
    await pgPool().query('CREATE UNIQUE INDEX IF NOT EXISTS idx_events_share_token ON events(share_token)');
    // Migration for databases created before reservations had a name column.
    await pgPool().query("ALTER TABLE reservations ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''");
  }
  await backfillShareTokens();
  console.log(`[db] initialized (driver=${driver})`);
}

/** Give a random share token to any pre-existing event that lacks one. */
async function backfillShareTokens() {
  const { rows } = await query(
    "SELECT id FROM events WHERE share_token IS NULL OR share_token = ''"
  );
  for (const row of rows) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await query('UPDATE events SET share_token = $1 WHERE id = $2', [
          newShareToken(),
          Number(row.id),
        ]);
        break;
      } catch (err) {
        // Unique-index collision (vanishingly unlikely): retry with a new token.
        if (attempt === 4) throw err;
      }
    }
  }
}

/** Run a query. Returns { rows }. Works for SELECT and INSERT/UPDATE/DELETE ... RETURNING. */
async function query(text, params = []) {
  if (driver === 'sqlite') {
    const { sql, params: p } = toSqliteParams(text, params);
    const stmt = sqlite().prepare(sql);
    const isRowReturning = /^\s*(select|with)\b/i.test(sql) || /\breturning\b/i.test(sql);
    if (isRowReturning) return { rows: stmt.all(...p) };
    const info = stmt.run(...p);
    return { rows: [], rowCount: info.changes, lastInsertRowid: info.lastInsertRowid };
  }
  const res = await pgPool().query(text, params);
  return { rows: res.rows, rowCount: res.rowCount };
}

async function queryOne(text, params = []) {
  const { rows } = await query(text, params);
  return rows[0] || null;
}

/**
 * Run fn(q) inside a transaction. q has the same signature as query().
 * Used for reservations so a dish can never be overbooked by two
 * simultaneous sign-ups: the dish row is locked (FOR UPDATE on Postgres,
 * BEGIN IMMEDIATE on SQLite) while we count + insert.
 */
async function tx(fn) {
  if (driver === 'sqlite') {
    const db = sqlite();
    db.exec('BEGIN IMMEDIATE');
    try {
      const q = async (text, params = []) => query(text, params);
      const result = await fn(q);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
      throw err;
    }
  }
  const client = await pgPool().connect();
  try {
    await client.query('BEGIN');
    const q = async (text, params = []) => {
      const res = await client.query(text, params);
      return { rows: res.rows, rowCount: res.rowCount };
    };
    const result = await fn(q);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Normalize a row coming back from either driver (booleans, numbers). */
function normEvent(r) {
  if (!r) return null;
  return { ...r, id: Number(r.id), released: r.released === true || r.released === 1 };
}
function normDish(r) {
  if (!r) return null;
  return { ...r, id: Number(r.id), event_id: Number(r.event_id), total_servings: Number(r.total_servings) };
}
function normReservation(r) {
  if (!r) return null;
  return { ...r, id: Number(r.id), event_id: Number(r.event_id), dish_id: Number(r.dish_id) };
}

module.exports = { driver, init, query, queryOne, tx, normEvent, normDish, normReservation, newShareToken };
