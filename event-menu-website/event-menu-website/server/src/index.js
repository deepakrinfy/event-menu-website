/**
 * Kittiyaal Ooty — standalone website.
 *
 * Express server: JSON API under /api + serves the built React client
 * (client/dist) as static files, single service. There is NO public
 * listing of events: a guest reaches an event only through that
 * event's own private guest link (its random share code), and sees
 * only that one event, only once it is released. Admins see only the
 * events they created with their own email, and manage them with a
 * per-event PIN.
 *
 * Env vars (see .env.example):
 *   PORT          port to listen on (Railway sets this automatically)
 *   DATABASE_URL  Postgres connection string (Railway Postgres plugin sets it)
 *   DB_DRIVER     postgres (default) | sqlite (local fallback only)
 *   DATABASE_FILE path for the SQLite file when DB_DRIVER=sqlite
 */
'use strict';

require('dotenv').config();
const path = require('path');
const express = require('express');
const db = require('./db');
const { newShareToken, normalizePhone } = db;
const { hashPin, verifyPin } = require('./pin');
const { buildSignupSheetPdf } = require('./pdf');

const app = express();
const PORT = process.env.PORT || 3000;
// Postgres-only clause: SQLite uses BEGIN IMMEDIATE (whole-db write lock),
// so no row lock is needed there.
const FOR_UPDATE = db.driver === 'postgres' ? 'FOR UPDATE' : '';

app.use(express.json());

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const normEmail = (v) => String(v || '').trim().toLowerCase();
const isEmail = (v) => /.+@.+\..+/.test(String(v || '').trim());

/**
 * A phone number is valid when it has at least 7 digits after
 * normalization — anything shorter (including a string with no digits
 * at all, like "abc") normalizes to nothing usable and must be rejected
 * before it can be stored as an identity.
 */
const isPhone = (v) => normalizePhone(v).length >= 7;

/** Per-dish balloon float speed. Stored on the dish, not the event. */
const FLOAT_SPEEDS = ['normal', 'fast', 'very_fast'];
function floatSpeedFrom(body) {
  if (body.floatSpeed === undefined) return 'normal';
  const v = String(body.floatSpeed);
  if (!FLOAT_SPEEDS.includes(v)) {
    throw httpError(400, 'Float speed must be normal, fast or very_fast.');
  }
  return v;
}

/** Servings one person may sign up for at an event. Default 1, minimum 1. */
function servingsPerPersonFrom(body) {
  if (body.servingsPerPerson === undefined || body.servingsPerPerson === null || body.servingsPerPerson === '') {
    return 1;
  }
  const v = Number(body.servingsPerPerson);
  if (!Number.isInteger(v) || v < 1) {
    throw httpError(400, 'Servings per person must be a whole number of at least 1.');
  }
  return v;
}

/** Email is optional on sign-ups now; when given it must look like an email. */
function optionalEmailFrom(body) {
  const email = normEmail(body.email);
  if (email && !isEmail(email)) {
    throw httpError(400, 'That email address does not look valid — leave it blank or fix it.');
  }
  return email;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function pinFrom(req) {
  return (req.body && req.body.pin) || req.query.pin || '';
}

async function loadEvent(id) {
  const row = await db.queryOne('SELECT * FROM events WHERE id = $1', [Number(id)]);
  return db.normEvent(row);
}

function requireEventPin(event, pin) {
  if (!event) throw httpError(404, 'Event not found.');
  if (!pin || !verifyPin(pin, event.pin_hash)) {
    throw httpError(403, 'Incorrect PIN for this event.');
  }
}

/** Dishes of an event with reserved/remaining counts. */
async function dishesWithCounts(eventId) {
  const { rows } = await db.query(
    `SELECT d.*,
            (SELECT COUNT(*) FROM reservations r WHERE r.dish_id = d.id) AS reserved_count
       FROM dishes d
      WHERE d.event_id = $1
      ORDER BY d.id`,
    [Number(eventId)]
  );
  return rows.map((r) => {
    const d = db.normDish(r);
    const reserved = Number(r.reserved_count) || 0;
    return { ...d, reserved_count: reserved, remaining: Math.max(0, d.total_servings - reserved) };
  });
}

async function reservationsForDish(dishId) {
  const { rows } = await db.query(
    'SELECT * FROM reservations WHERE dish_id = $1 ORDER BY created_at, id',
    [Number(dishId)]
  );
  return rows.map(db.normReservation);
}

/**
 * Insert one reservation inside a transaction (q is the transactional
 * query fn). Shared by guest sign-ups and admin preassignments so both
 * follow the same rules: dish must belong to the event, the dish must
 * not be sold out, and one person — identified by their normalized
 * phone number — may hold at most the event's servings_per_person
 * servings across ALL dishes at the event (email is optional and is
 * not used for the limit). Guest sign-ups additionally require the
 * event to be released; preassignments deliberately skip that check,
 * so an admin can hold servings for people before the event is
 * released.
 */
async function insertReservation(q, { eventId, dishId, email, phone, name, requireReleased }) {
  const dishRows = await q(`SELECT * FROM dishes WHERE id = $1 ${FOR_UPDATE}`, [dishId]);
  const dishRow = dishRows.rows[0];
  if (!dishRow) throw httpError(404, 'Dish not found.');
  const dish = db.normDish(dishRow);
  if (dish.event_id !== eventId) throw httpError(400, 'That dish does not belong to this event.');
  const eventRow = await q('SELECT * FROM events WHERE id = $1', [eventId]);
  const event = db.normEvent(eventRow.rows[0]);
  if (!event) throw httpError(404, 'Event not found.');
  if (requireReleased && !event.released) {
    throw httpError(403, 'This event is not open for sign-ups yet.');
  }
  const countRow = await q('SELECT COUNT(*) AS n FROM reservations WHERE dish_id = $1', [dishId]);
  const reserved = Number(countRow.rows[0].n);
  if (reserved >= dish.total_servings) throw httpError(409, 'Sorry — this dish is sold out.');
  // Per-person limit, by normalized phone number, across all dishes.
  const phoneNorm = normalizePhone(phone);
  const limit = event.servings_per_person || 1;
  const personRow = await q(
    'SELECT COUNT(*) AS n FROM reservations WHERE event_id = $1 AND phone_norm = $2',
    [eventId, phoneNorm]
  );
  if (Number(personRow.rows[0].n) >= limit) {
    throw httpError(
      409,
      limit === 1
        ? 'This phone number already has a reservation at this event — one serving per person.'
        : `This phone number already has ${limit} servings at this event — that is the limit per person.`
    );
  }
  try {
    const ins = await q(
      'INSERT INTO reservations (event_id, dish_id, email, name, phone, phone_norm) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
      [eventId, dishId, email || null, name, phone, phoneNorm]
    );
    return db.normReservation(ins.rows[0]);
  } catch (err) {
    // Database-level servings cap (trigger reservations_servings_cap):
    // the database itself refused the insert because the dish is full.
    // This fires if app code was bypassed or two sign-ups raced past
    // the pre-insert count check — map it to the usual sold-out reply.
    // (Both Postgres triggers raise P0001, so the message — not the
    // code — tells them apart.)
    if (/DISH_SOLD_OUT/.test(err.message || '')) {
      throw httpError(409, 'Sorry — this dish is sold out.');
    }
    // Database-level per-person cap (trigger
    // reservations_per_person_cap): the database itself refused the
    // insert because this phone number is already at the event's
    // servings-per-person limit — same as the app-level check above,
    // for inserts that bypassed app code or raced past it.
    if (/PER_PERSON_LIMIT/.test(err.message || '')) {
      throw httpError(
        409,
        limit === 1
          ? 'This phone number already has a reservation at this event — one serving per person.'
          : `This phone number already has ${limit} servings at this event — that is the limit per person.`
      );
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* public (guest) API                                                  */
/* ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => {
  res.json({ ok: true, driver: db.driver });
});

/**
 * Released events with their dishes and live servings-remaining counts,
 * ONLY for the given creator email. Without a creator email it returns
 * no events at all, so there is no public listing of live events:
 * guests reach an event only through that event's own share-token
 * guest link (/api/public-event). The filter is a strict equality on
 * the normalized creator email, so legacy events with a blank creator
 * email are never returned for any email.
 */
app.get('/api/state', async (req, res, next) => {
  try {
    const creatorEmail = normEmail(req.query.creatorEmail);
    if (!isEmail(creatorEmail)) return res.json({ events: [] });
    const { rows } = await db.query(
      'SELECT * FROM events WHERE released = $1 AND creator_email = $2 ORDER BY id',
      [db.driver === 'postgres' ? true : 1, creatorEmail]
    );
    const events = [];
    for (const row of rows) {
      const event = db.normEvent(row);
      const dishes = await dishesWithCounts(event.id);
      events.push({ ...event, pin_hash: undefined, dishes });
    }
    res.json({ events });
  } catch (err) { next(err); }
});

/**
 * Guest link for one event, resolved by its unguessable share token ONLY.
 * Returns the event + menu ONLY if released. Before release it returns
 * no name, no menu, no details (status 'not_released'); for an
 * unknown/wrong token, or a numeric id, it returns status 'not_found' —
 * the link cannot be guessed or enumerated.
 */
app.get('/api/public-event', async (req, res, next) => {
  try {
    const token = String(req.query.token || '').trim();
    let event = null;
    if (token) {
      const row = await db.queryOne('SELECT * FROM events WHERE share_token = $1', [token]);
      event = db.normEvent(row);
    }
    if (!event) {
      return res.json({ status: 'not_found', event: null });
    }
    if (!event.released) {
      return res.json({ status: 'not_released', event: null });
    }
    const dishes = await dishesWithCounts(event.id);
    res.json({ status: 'released', event: { ...event, pin_hash: undefined, dishes } });
  } catch (err) { next(err); }
});

/**
 * Reserve one serving. Concurrency-safe: the whole check+insert runs in a
 * transaction with the dish row locked, so two simultaneous sign-ups can
 * never push a dish past its servings. One person — identified by their
 * phone number, normalized — may hold at most the event's
 * servings_per_person servings across all dishes, enforced by the app
 * and by the database trigger reservations_per_person_cap. Email is
 * optional; phone is required.
 */
app.post('/api/reserve', async (req, res, next) => {
  try {
    const eventId = Number(req.body.eventId);
    const dishId = Number(req.body.dishId);
    const email = optionalEmailFrom(req.body);
    const name = String(req.body.name || '').trim();
    const phone = String(req.body.phone || '').trim();
    if (!eventId || !dishId) throw httpError(400, 'Missing event or dish.');
    if (!name) throw httpError(400, 'Your name is required.');
    if (!isPhone(phone)) throw httpError(400, 'A valid phone number is required.');

    const reservation = await db.tx((q) =>
      insertReservation(q, { eventId, dishId, email, phone, name, requireReleased: true })
    );

    res.status(201).json({ ok: true, reservation });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------------ */
/* admin: event creation + listing                                     */
/* ------------------------------------------------------------------ */

/** Create an event. Locked + hidden until released. PIN set at creation. */
app.post('/api/events', async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    const creatorEmail = normEmail(req.body.creatorEmail);
    const pin = String(req.body.pin || '');
    if (!name) throw httpError(400, 'Event name is required.');
    if (!isEmail(creatorEmail)) throw httpError(400, 'A valid creator email is required.');
    if (pin.length < 4) throw httpError(400, 'Admin PIN must be at least 4 characters.');
    const date = String(req.body.date || '').trim();
    const location = String(req.body.location || '').trim();
    const notes = String(req.body.notes || '').trim();
    const servingsPerPerson = servingsPerPersonFrom(req.body);

    let copyFromEventId = req.body.copyFromEventId ? Number(req.body.copyFromEventId) : null;
    let sourceDishes = [];
    if (copyFromEventId) {
      const source = await loadEvent(copyFromEventId);
      if (!source) throw httpError(404, 'The event to copy from was not found.');
      if (normEmail(source.creator_email) !== creatorEmail) {
        throw httpError(403, 'You can only copy a menu from your own previous events.');
      }
      sourceDishes = await db.query('SELECT * FROM dishes WHERE event_id = $1 ORDER BY id', [copyFromEventId])
        .then((r) => r.rows.map(db.normDish));
    }

    const created = await db.tx(async (q) => {
      const ins = await q(
        `INSERT INTO events (name, event_date, location, notes, creator_email, pin_hash, share_token, released, servings_per_person)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [name, date, location, notes, creatorEmail, hashPin(pin), newShareToken(), db.driver === 'postgres' ? false : 0, servingsPerPerson]
      );
      const event = db.normEvent(ins.rows[0]);
      for (const d of sourceDishes) {
        await q(
          'INSERT INTO dishes (event_id, name, description, total_servings, float_speed) VALUES ($1, $2, $3, $4, $5)',
          [event.id, d.name, d.description, d.total_servings, d.float_speed || 'normal']
        );
      }
      return event;
    });

    const dishes = await dishesWithCounts(created.id);
    res.status(201).json({ ok: true, event: { ...created, pin_hash: undefined, dishes, copied: sourceDishes.length } });
  } catch (err) { next(err); }
});

/** Admin event list — ONLY events created by the given creator email. */
app.get('/api/admin/events', async (req, res, next) => {
  try {
    const creatorEmail = normEmail(req.query.creatorEmail);
    if (!isEmail(creatorEmail)) return res.json({ events: [] });
    const { rows } = await db.query(
      'SELECT * FROM events WHERE creator_email = $1 ORDER BY id',
      [creatorEmail]
    );
    const events = [];
    for (const row of rows) {
      const event = db.normEvent(row);
      events.push({ ...event, pin_hash: undefined, dishes: await dishesWithCounts(event.id) });
    }
    res.json({ events });
  } catch (err) { next(err); }
});

/** Previous events by the same creator email, with dishes — for copying a menu. */
app.get('/api/admin/copyable-events', async (req, res, next) => {
  try {
    const creatorEmail = normEmail(req.query.creatorEmail);
    if (!isEmail(creatorEmail)) return res.json({ events: [] });
    const { rows } = await db.query(
      'SELECT * FROM events WHERE creator_email = $1 ORDER BY id',
      [creatorEmail]
    );
    const events = [];
    for (const row of rows) {
      const event = db.normEvent(row);
      events.push({ ...event, pin_hash: undefined, dishes: await dishesWithCounts(event.id) });
    }
    res.json({ events });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------------ */
/* admin: single-event management (PIN required)                       */
/* ------------------------------------------------------------------ */

app.post('/api/admin/events/:id/verify-pin', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

app.get('/api/admin/events/:id', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, pinFrom(req));
    const dishes = await dishesWithCounts(event.id);
    res.json({ ok: true, event: { ...event, pin_hash: undefined, dishes } });
  } catch (err) { next(err); }
});

app.patch('/api/admin/events/:id', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    const fields = [];
    const params = [];
    const set = (col, val) => { params.push(val); fields.push(`${col} = $${params.length}`); };
    if (req.body.name !== undefined) set('name', String(req.body.name).trim());
    if (req.body.date !== undefined) set('event_date', String(req.body.date).trim());
    if (req.body.location !== undefined) set('location', String(req.body.location).trim());
    if (req.body.notes !== undefined) set('notes', String(req.body.notes).trim());
    if (req.body.servingsPerPerson !== undefined) set('servings_per_person', servingsPerPersonFrom(req.body));
    if (!fields.length) throw httpError(400, 'Nothing to update.');
    params.push(event.id);
    await db.query(`UPDATE events SET ${fields.join(', ')} WHERE id = $${params.length}`, params);
    const updated = await loadEvent(event.id);
    res.json({ ok: true, event: { ...updated, pin_hash: undefined, dishes: await dishesWithCounts(event.id) } });
  } catch (err) { next(err); }
});

app.delete('/api/admin/events/:id', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    await db.query('DELETE FROM events WHERE id = $1', [event.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

app.post('/api/admin/events/:id/release', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    const released = req.body.released === true;
    await db.query('UPDATE events SET released = $1 WHERE id = $2', [
      db.driver === 'postgres' ? released : (released ? 1 : 0), event.id,
    ]);
    const updated = await loadEvent(event.id);
    res.json({ ok: true, event: { ...updated, pin_hash: undefined, dishes: await dishesWithCounts(event.id) } });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------------ */
/* admin: dishes                                                       */
/* ------------------------------------------------------------------ */

app.post('/api/admin/events/:id/dishes', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    const name = String(req.body.name || '').trim();
    const totalServings = Number(req.body.totalServings);
    if (!name) throw httpError(400, 'Dish name is required.');
    if (!Number.isInteger(totalServings) || totalServings < 1) {
      throw httpError(400, 'Servings must be a whole number of at least 1.');
    }
    const ins = await db.query(
      'INSERT INTO dishes (event_id, name, description, total_servings, float_speed) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [event.id, name, String(req.body.description || '').trim(), totalServings, floatSpeedFrom(req.body)]
    );
    res.status(201).json({ ok: true, dish: db.normDish(ins.rows[0]) });
  } catch (err) { next(err); }
});

async function loadDishWithEvent(dishId) {
  const dishRow = await db.queryOne('SELECT * FROM dishes WHERE id = $1', [Number(dishId)]);
  if (!dishRow) return { dish: null, event: null };
  const dish = db.normDish(dishRow);
  const event = await loadEvent(dish.event_id);
  return { dish, event };
}

app.patch('/api/admin/dishes/:dishId', async (req, res, next) => {
  try {
    const { dish, event } = await loadDishWithEvent(req.params.dishId);
    if (!dish) throw httpError(404, 'Dish not found.');
    requireEventPin(event, req.body.pin);
    const fields = [];
    const params = [];
    const set = (col, val) => { params.push(val); fields.push(`${col} = $${params.length}`); };
    if (req.body.name !== undefined) set('name', String(req.body.name).trim());
    if (req.body.description !== undefined) set('description', String(req.body.description).trim());
    if (req.body.floatSpeed !== undefined) set('float_speed', floatSpeedFrom(req.body));
    if (req.body.totalServings !== undefined) {
      const total = Number(req.body.totalServings);
      if (!Number.isInteger(total) || total < 0) throw httpError(400, 'Servings must be a whole number.');
      const countRow = await db.queryOne('SELECT COUNT(*) AS n FROM reservations WHERE dish_id = $1', [dish.id]);
      if (total < Number(countRow.n)) {
        throw httpError(400, `Cannot lower servings below the ${countRow.n} already reserved.`);
      }
      set('total_servings', total);
    }
    if (!fields.length) throw httpError(400, 'Nothing to update.');
    params.push(dish.id);
    await db.query(`UPDATE dishes SET ${fields.join(', ')} WHERE id = $${params.length}`, params);
    const updated = await db.queryOne('SELECT * FROM dishes WHERE id = $1', [dish.id]);
    res.json({ ok: true, dish: db.normDish(updated) });
  } catch (err) { next(err); }
});

app.delete('/api/admin/dishes/:dishId', async (req, res, next) => {
  try {
    const { dish, event } = await loadDishWithEvent(req.params.dishId);
    if (!dish) throw httpError(404, 'Dish not found.');
    requireEventPin(event, req.body.pin);
    await db.query('DELETE FROM dishes WHERE id = $1', [dish.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/** Copy a menu from one of the admin's own previous events into this event. */
app.post('/api/admin/events/:id/copy-menu', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    const fromEvent = await loadEvent(req.body.fromEventId);
    if (!fromEvent) throw httpError(404, 'The event to copy from was not found.');
    if (normEmail(fromEvent.creator_email) !== normEmail(event.creator_email)) {
      throw httpError(403, 'You can only copy a menu from your own previous events.');
    }
    const sourceDishes = await db.query('SELECT * FROM dishes WHERE event_id = $1 ORDER BY id', [fromEvent.id])
      .then((r) => r.rows.map(db.normDish));
    const existing = await db.query('SELECT name FROM dishes WHERE event_id = $1', [event.id]);
    const existingNames = new Set(existing.rows.map((r) => r.name.toLowerCase()));
    let copied = 0;
    await db.tx(async (q) => {
      for (const d of sourceDishes) {
        if (existingNames.has(d.name.toLowerCase())) continue;
        await q(
          'INSERT INTO dishes (event_id, name, description, total_servings, float_speed) VALUES ($1, $2, $3, $4, $5)',
          [event.id, d.name, d.description, d.total_servings, d.float_speed || 'normal']
        );
        copied += 1;
      }
    });
    res.json({ ok: true, copied, dishes: await dishesWithCounts(event.id) });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------------ */
/* admin: sign-up sheet + reservations                                 */
/* ------------------------------------------------------------------ */

async function signupSheetData(event) {
  const dishes = await dishesWithCounts(event.id);
  const out = [];
  for (const d of dishes) {
    out.push({ ...d, reservations: await reservationsForDish(d.id) });
  }
  return out;
}

app.get('/api/admin/events/:id/signup-sheet', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, pinFrom(req));
    res.json({ ok: true, event: { ...event, pin_hash: undefined }, dishes: await signupSheetData(event) });
  } catch (err) { next(err); }
});

app.get('/api/admin/events/:id/signup-sheet.pdf', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, pinFrom(req));
    const dishes = await signupSheetData(event);
    const pdf = await buildSignupSheetPdf(event, dishes);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="signup-sheet-${event.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.pdf"`
    );
    res.send(pdf);
  } catch (err) { next(err); }
});

app.get('/api/admin/events/:id/dishes/:dishId/reservations', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, pinFrom(req));
    res.json({ ok: true, reservations: await reservationsForDish(req.params.dishId) });
  } catch (err) { next(err); }
});

/** Clear one sign-up — frees its serving back onto the menu. */
app.post('/api/admin/reservations/:reservationId/clear', async (req, res, next) => {
  try {
    const event = await loadEvent(req.body.eventId);
    requireEventPin(event, req.body.pin);
    const row = await db.queryOne('SELECT * FROM reservations WHERE id = $1', [Number(req.params.reservationId)]);
    if (!row || Number(row.event_id) !== Number(event.id)) throw httpError(404, 'Reservation not found.');
    await db.query('DELETE FROM reservations WHERE id = $1', [row.id]);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/**
 * Admin preassign: hold a serving of a dish for a named person. This is
 * a real reservation — it takes a serving and follows the event's
 * servings-per-person limit (by phone number) — and it works before the
 * event is released, so the admin can set aside servings while the menu
 * is still hidden from guests. Phone is required here (it is the
 * person's identity); email is optional.
 */
app.post('/api/admin/events/:id/preassign', async (req, res, next) => {
  try {
    const event = await loadEvent(req.params.id);
    requireEventPin(event, req.body.pin);
    const dishId = Number(req.body.dishId);
    const name = String(req.body.name || '').trim();
    const email = optionalEmailFrom(req.body);
    const phone = String(req.body.phone || '').trim();
    if (!dishId) throw httpError(400, 'Choose a dish to preassign.');
    if (!name) throw httpError(400, 'The person’s name is required.');
    if (!isPhone(phone)) throw httpError(400, 'A valid phone number is required.');

    const reservation = await db.tx((q) =>
      insertReservation(q, { eventId: event.id, dishId, email, phone, name, requireReleased: false })
    );

    res.status(201).json({ ok: true, reservation });
  } catch (err) { next(err); }
});

/* ------------------------------------------------------------------ */
/* static client + error handling                                      */
/* ------------------------------------------------------------------ */

const clientDist = path.join(__dirname, '..', '..', 'client', 'dist');

app.use((req, res, next) => {
  if (req.path.startsWith('/api')) return next();
  express.static(clientDist)(req, res, next);
});

app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) return res.status(404).json({ error: 'Not found.' });
  const indexHtml = path.join(clientDist, 'index.html');
  res.sendFile(indexHtml, (err) => {
    if (err) {
      res.status(200).send(
        '<h1>Kittiyaal Ooty</h1><p>The web client has not been built yet. Run <code>npm run build</code> in the project root, then restart the server.</p>'
      );
    }
  });
});

app.use((err, req, res, _next) => {
  const status = err.status || 500;
  console.error(`[api] ${req.method} ${req.path} -> ${status} ${err.message}`);
  res.status(status).json({ error: err.message || 'Server error.' });
});

/* ------------------------------------------------------------------ */

db.init()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`[server] Kittiyaal Ooty listening on port ${PORT} (db driver: ${db.driver})`);
    });
  })
  .catch((err) => {
    console.error('[server] failed to initialize database:', err);
    process.exit(1);
  });
