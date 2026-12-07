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

/**
 * Normalize a phone number to a canonical identity: digits only, with
 * a leading US country code (1) stripped. "+1 (412) 555-0134",
 * "412-555-0134" and "(412) 555-0134" all become "4125550134", so they
 * count as the same person for the servings-per-person limit.
 * Non-US numbers keep all their digits.
 */
function normalizePhone(v) {
  const digits = String(v || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits;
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
  servings_per_person INTEGER NOT NULL DEFAULT 1 CHECK (servings_per_person >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS dishes (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  total_servings INTEGER NOT NULL DEFAULT 0 CHECK (total_servings >= 0),
  float_speed TEXT NOT NULL DEFAULT 'normal' CHECK (float_speed IN ('normal', 'fast', 'very_fast')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reservations (
  id SERIAL PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  email TEXT,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  phone_norm TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dishes_event ON dishes(event_id);
CREATE INDEX IF NOT EXISTS idx_reservations_dish ON reservations(dish_id);
CREATE INDEX IF NOT EXISTS idx_reservations_event ON reservations(event_id);
CREATE INDEX IF NOT EXISTS idx_events_creator ON events(creator_email);
-- Database-level servings cap: the database itself aborts any
-- reservation insert that would push a dish past its servings, so no
-- sign-up path (guest, preassign, or a raw insert) can overbook a dish,
-- even if application code is bypassed or races. The app maps the
-- DISH_SOLD_OUT rejection to its usual "sold out" message.
CREATE OR REPLACE FUNCTION check_reservations_servings_cap() RETURNS trigger AS $$
BEGIN
  IF (SELECT COUNT(*) FROM reservations WHERE dish_id = NEW.dish_id) >=
     (SELECT total_servings FROM dishes WHERE id = NEW.dish_id) THEN
    RAISE EXCEPTION 'DISH_SOLD_OUT: servings cap reached for dish %', NEW.dish_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS reservations_servings_cap ON reservations;
CREATE TRIGGER reservations_servings_cap BEFORE INSERT ON reservations
  FOR EACH ROW EXECUTE FUNCTION check_reservations_servings_cap();
-- The servings-per-person trigger (check_reservations_per_person_cap)
-- is created in init(), after the phone_norm migration, because it
-- references the phone_norm column — creating it here would fail on
-- databases created before that column existed. See
-- PER_PERSON_TRIGGER_PG below.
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
  servings_per_person INTEGER NOT NULL DEFAULT 1 CHECK (servings_per_person >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS dishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  total_servings INTEGER NOT NULL DEFAULT 0 CHECK (total_servings >= 0),
  float_speed TEXT NOT NULL DEFAULT 'normal' CHECK (float_speed IN ('normal', 'fast', 'very_fast')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  email TEXT,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL,
  phone_norm TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dishes_event ON dishes(event_id);
CREATE INDEX IF NOT EXISTS idx_reservations_dish ON reservations(dish_id);
CREATE INDEX IF NOT EXISTS idx_reservations_event ON reservations(event_id);
CREATE INDEX IF NOT EXISTS idx_events_creator ON events(creator_email);
-- Database-level servings cap (see the Postgres trigger above): abort
-- any reservation insert that would push a dish past its servings.
CREATE TRIGGER IF NOT EXISTS reservations_servings_cap
BEFORE INSERT ON reservations
BEGIN
  SELECT RAISE(ABORT, 'DISH_SOLD_OUT: servings cap reached')
  WHERE (SELECT COUNT(*) FROM reservations WHERE dish_id = NEW.dish_id) >=
        (SELECT total_servings FROM dishes WHERE id = NEW.dish_id);
END;
-- The servings-per-person trigger is created in init(), after the
-- phone_norm migration, because it references the phone_norm column —
-- creating it here would fail on databases created before that column
-- existed. See PER_PERSON_TRIGGER_SQLITE below.
`;

/**
 * Database-level servings-per-person cap: the database itself aborts
 * any reservation insert that would give one person (identified by
 * their normalized phone number, phone_norm) more servings at an event
 * than the event's servings_per_person allows, so no sign-up path
 * (guest, preassign, or a raw insert) can break the limit, even if
 * application code is bypassed or races. The app maps the
 * PER_PERSON_LIMIT rejection to its usual "limit reached" message.
 *
 * These are created in init(), after the phone_norm migration, not in
 * the SCHEMA strings above — both reference the phone_norm column, and
 * creating them before the column exists would fail on databases
 * created before the migration.
 */
const PER_PERSON_TRIGGER_PG = `
CREATE OR REPLACE FUNCTION check_reservations_per_person_cap() RETURNS trigger AS $$
DECLARE
  limit_val INTEGER;
BEGIN
  SELECT servings_per_person INTO limit_val FROM events WHERE id = NEW.event_id;
  IF limit_val IS NULL THEN limit_val := 1; END IF;
  IF (SELECT COUNT(*) FROM reservations
       WHERE event_id = NEW.event_id AND phone_norm = NEW.phone_norm) >= limit_val THEN
    RAISE EXCEPTION 'PER_PERSON_LIMIT: guest has reached the servings-per-person limit for event %', NEW.event_id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS reservations_per_person_cap ON reservations;
CREATE TRIGGER reservations_per_person_cap BEFORE INSERT ON reservations
  FOR EACH ROW EXECUTE FUNCTION check_reservations_per_person_cap();
`;

const PER_PERSON_TRIGGER_SQLITE = `
CREATE TRIGGER IF NOT EXISTS reservations_per_person_cap
BEFORE INSERT ON reservations
BEGIN
  SELECT RAISE(ABORT, 'PER_PERSON_LIMIT: guest has reached the servings-per-person limit')
  WHERE (SELECT COUNT(*) FROM reservations
          WHERE event_id = NEW.event_id AND phone_norm = NEW.phone_norm) >=
        COALESCE((SELECT servings_per_person FROM events WHERE id = NEW.event_id), 1);
END;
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
    // Migration for databases created before dishes had a float_speed column.
    const dishCols = sqlite().prepare('PRAGMA table_info(dishes)').all();
    if (!dishCols.some((c) => c.name === 'float_speed')) {
      sqlite().exec("ALTER TABLE dishes ADD COLUMN float_speed TEXT NOT NULL DEFAULT 'normal'");
    }
    // Backfill: any dish with a missing or invalid speed floats normally.
    sqlite().exec(
      "UPDATE dishes SET float_speed = 'normal' WHERE float_speed IS NULL OR float_speed NOT IN ('normal', 'fast', 'very_fast')"
    );
    // Migration for databases created before servings_per_person existed.
    const evCols = sqlite().prepare('PRAGMA table_info(events)').all();
    if (!evCols.some((c) => c.name === 'servings_per_person')) {
      sqlite().exec('ALTER TABLE events ADD COLUMN servings_per_person INTEGER NOT NULL DEFAULT 1 CHECK (servings_per_person >= 1)');
    }
    const resCols2 = sqlite().prepare('PRAGMA table_info(reservations)').all();
    if (!resCols2.some((c) => c.name === 'phone_norm')) {
      sqlite().exec("ALTER TABLE reservations ADD COLUMN phone_norm TEXT NOT NULL DEFAULT ''");
    }
    // The old one-dish-per-email rule is gone — a guest's identity is
    // now their normalized phone number, and email is optional. SQLite
    // cannot drop a UNIQUE constraint in place, so rebuild the table
    // when it still carries UNIQUE (event_id, email).
    const resSql = sqlite().prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reservations'"
    ).get();
    if (resSql && /UNIQUE\s*\(\s*event_id\s*,\s*email\s*\)/i.test(resSql.sql || '')) {
      sqlite().exec(`
        CREATE TABLE reservations_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
          email TEXT,
          name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL,
          phone_norm TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO reservations_new (id, event_id, dish_id, email, name, phone, phone_norm, created_at)
          SELECT id, event_id, dish_id, email, name, phone, phone_norm, created_at FROM reservations;
        DROP TABLE reservations;
        ALTER TABLE reservations_new RENAME TO reservations;
      `);
      // DROP TABLE took the indexes and triggers with it; recreate them.
      sqlite().exec(SCHEMA_SQLITE);
    }
    // Per-person cap index + trigger — created here, after phone_norm
    // exists, so legacy databases don't fail the initial schema exec.
    sqlite().exec('CREATE INDEX IF NOT EXISTS idx_reservations_phone_norm ON reservations(event_id, phone_norm)');
    sqlite().exec(PER_PERSON_TRIGGER_SQLITE);
    // Backfill: old events allow 1 serving per person.
    sqlite().exec('UPDATE events SET servings_per_person = 1 WHERE servings_per_person IS NULL');
    sqlite().exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_events_share_token ON events(share_token)');
  } else {
    await pgPool().query(SCHEMA_PG);
    // Migration for databases created before share_token existed.
    await pgPool().query('ALTER TABLE events ADD COLUMN IF NOT EXISTS share_token TEXT');
    await pgPool().query('CREATE UNIQUE INDEX IF NOT EXISTS idx_events_share_token ON events(share_token)');
    // Migration for databases created before reservations had a name column.
    await pgPool().query("ALTER TABLE reservations ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''");
    // Migration for databases created before dishes had a float_speed column.
    await pgPool().query("ALTER TABLE dishes ADD COLUMN IF NOT EXISTS float_speed TEXT NOT NULL DEFAULT 'normal'");
    // Backfill: any dish with a missing or invalid speed floats normally.
    await pgPool().query(
      "UPDATE dishes SET float_speed = 'normal' WHERE float_speed IS NULL OR float_speed NOT IN ('normal', 'fast', 'very_fast')"
    );
    // Migration for databases created before servings_per_person existed.
    await pgPool().query(
      'ALTER TABLE events ADD COLUMN IF NOT EXISTS servings_per_person INTEGER NOT NULL DEFAULT 1 CHECK (servings_per_person >= 1)'
    );
    await pgPool().query(
      "ALTER TABLE reservations ADD COLUMN IF NOT EXISTS phone_norm TEXT NOT NULL DEFAULT ''"
    );
    // Per-person cap index + trigger — created here, after phone_norm
    // exists, so legacy databases don't fail the initial schema exec.
    await pgPool().query('CREATE INDEX IF NOT EXISTS idx_reservations_phone_norm ON reservations(event_id, phone_norm)');
    await pgPool().query(PER_PERSON_TRIGGER_PG);
    // Email is now optional: drop the NOT NULL and the old
    // one-dish-per-email unique rule (identity is the phone now). Drop
    // the CONSTRAINT, not just its index: in Postgres, DROP INDEX fails
    // when the index backs a unique constraint.
    await pgPool().query('ALTER TABLE reservations ALTER COLUMN email DROP NOT NULL');
    await pgPool().query('ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_event_id_email_key');
    // Backfill: old events allow 1 serving per person.
    await pgPool().query(
      'UPDATE events SET servings_per_person = 1 WHERE servings_per_person IS NULL'
    );
  }
  await backfillShareTokens();
  await backfillPhoneNorm();
  console.log(`[db] initialized (driver=${driver})`);
}

/** Fill phone_norm from phone for rows that lack it (pre-migration rows). */
async function backfillPhoneNorm() {
  const { rows } = await query(
    "SELECT id, phone FROM reservations WHERE phone_norm IS NULL OR phone_norm = ''"
  );
  for (const row of rows) {
    await query('UPDATE reservations SET phone_norm = $1 WHERE id = $2', [
      normalizePhone(row.phone),
      Number(row.id),
    ]);
  }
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
  return {
    ...r,
    id: Number(r.id),
    released: r.released === true || r.released === 1,
    servings_per_person: Math.max(1, Number(r.servings_per_person) || 1),
  };
}
function normDish(r) {
  if (!r) return null;
  return {
    ...r,
    id: Number(r.id),
    event_id: Number(r.event_id),
    total_servings: Number(r.total_servings),
    float_speed: ['normal', 'fast', 'very_fast'].includes(r.float_speed) ? r.float_speed : 'normal',
  };
}
function normReservation(r) {
  if (!r) return null;
  return { ...r, id: Number(r.id), event_id: Number(r.event_id), dish_id: Number(r.dish_id) };
}

module.exports = { driver, init, query, queryOne, tx, normEvent, normDish, normReservation, newShareToken, normalizePhone };
