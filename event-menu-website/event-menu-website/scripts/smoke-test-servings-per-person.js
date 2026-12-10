/**
 * Smoke test for the servings-per-person feature (Dec 7, 2026).
 *
 * Run:  node scripts/smoke-test-servings-per-person.js
 * Needs: npm run build to have been run first (checks the built bundle).
 *
 * Covers:
 *  - create event with servings_per_person=2; create without defaults to 1
 *  - invalid servings_per_person rejected on create and on PATCH (400)
 *  - PATCH servings_per_person on an existing event takes effect
 *  - guest reserve: same phone in different formats (+1 (412) 555-0134
 *    vs 412-555-0134 vs (412) 555-0134) counts as ONE person — 2 dishes
 *    OK at limit 2, a 3rd dish is rejected (409, limit message)
 *  - a different phone can still reserve; email is optional (empty and
 *    omitted both work); an invalid email is rejected (400); no phone,
 *    a phone with no digits, or a too-short phone is rejected (400) on
 *    both guest reserve and preassign
 *  - the same email with two different phones can reserve two dishes —
 *    email is no longer the identity
 *  - admin preassign respects the same limit (409 at the limit, 201
 *    for a new phone) and now requires a phone (400 without one)
 *  - the per-dish servings cap still works (guest + preassign sold out)
 *  - default-1 event: one serving per phone, then 409 on a 2nd dish
 *  - guest view (/api/public-event) returns servings_per_person
 *  - live menu refresh: a fresh read of the guest event after another
 *    guest takes the last serving shows remaining 0, so the guest
 *    view's 4-second poll drops sold-out balloons within seconds; the
 *    sign-up form is replaced with a sold-out notice (with a
 *    pick-another-dish button) when its dish's live remaining hits 0
 *  - the guest list menu flips a dish to "Sold out" as soon as its
 *    last serving is taken (same live data as the balloons), and the
 *    admin dish list + open sign-up sheet re-read every 4 seconds too
 *  - sign-up timestamps: guest reserve and admin preassign responses
 *    carry the created_at the database recorded; the sign-up sheet
 *    (JSON + PDF) lists it per reservation; the guest confirmation
 *    shows it, in place where the sign-up form was — the old
 *    top-of-page notice is gone
 *  - a completed sign-up fully clears that dish's sign-up (form
 *    closed, balloon unpinned, no pending pop) so the next sign-up
 *    needs a fresh cannon shot; the cannon cannot fire while a form
 *    is open; the confirmation is shown by the parent where the
 *    form was
 *  - error boundary: the whole app is wrapped, so a render crash
 *    shows a "Something went wrong" message with a Reload button
 *    instead of a blank page
 *  - sign-up sheet PDF lists phone before email and states the
 *    servings-per-person limit
 *  - phone normalization: +1 (412) 555-0134 == 412-555-0134
 *  - database per-person trigger: a direct SQL insert bypassing all app
 *    code is aborted by the trigger itself when the phone is at the
 *    limit, while a within-limit direct insert succeeds
 *  - legacy database (pre-migration: no servings_per_person, no
 *    phone_norm, UNIQUE(event_id, email)) migrates on startup: events
 *    default to 1, old reservations backfill phone_norm, the email
 *    unique rule is gone, and the per-person trigger is created
 *  - built client bundle contains the new feature
 *
 * Uses the local SQLite fallback only (DB_DRIVER=sqlite, temp files).
 * Exits non-zero if any check fails.
 */
'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PIN = '1234';
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function req(base, p, opts = {}) {
  const res = await fetch(`${base}${p}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function reqRaw(base, p, opts = {}) {
  const res = await fetch(`${base}${p}`, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, buf };
}

/**
 * pdfkit writes text as hex strings inside TJ arrays (split into
 * chunks with kerning numbers between them), so plain indexOf on the
 * raw bytes finds nothing. Decode every hex string in document order
 * and join them to recover the visible text.
 */
function pdfVisibleText(buf) {
  const s = buf.toString('latin1');
  const parts = [];
  const re = /<([0-9a-fA-F\s]+)>/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const hex = m[1].replace(/\s+/g, '');
    if (/^[0-9a-fA-F]+$/.test(hex) && hex.length % 2 === 0 && hex.length > 0) {
      parts.push(Buffer.from(hex, 'hex').toString('latin1'));
    }
  }
  return parts.join('');
}

function startServer(dbFile, port) {
  const child = spawn('node', ['server/src/index.js'], {
    cwd: ROOT,
    env: { ...process.env, DB_DRIVER: 'sqlite', DATABASE_FILE: dbFile, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  return { child, out: () => out };
}

async function waitUp(base, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await req(base, '/api/health');
      if (r.status === 200 && r.data && r.data.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

function stopServer(server) {
  return new Promise((resolve) => {
    server.child.once('exit', resolve);
    server.child.kill('SIGTERM');
    setTimeout(() => { try { server.child.kill('SIGKILL'); } catch { /* gone */ } resolve(); }, 5000);
  });
}

async function addDish(base, eventId, name, totalServings) {
  const r = await req(base, `/api/admin/events/${eventId}/dishes`, {
    method: 'POST',
    body: JSON.stringify({ pin: PIN, name, totalServings }),
  });
  return r;
}

/* ------------------------------------------------------------------ */
/* fresh-database run                                                  */
/* ------------------------------------------------------------------ */

async function freshDbRun() {
  console.log('\n== fresh database ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-spp-fresh-'));
  const dbFile = path.join(dir, 'test.db');
  const port = 3103;
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dbFile, port);
  let eventId = null;
  let defaultEventId = null;
  const dishIds = {};
  try {
    check('server starts (fresh db)', await waitUp(base), server.out().trim().split('\n').pop());
    if (!(await waitUp(base))) return;

    // Create an event with servings_per_person=2, and one without (default).
    const ev = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Limit 2 Event', creatorEmail: 'a@test.com', pin: PIN, servingsPerPerson: 2 }),
    });
    check('create event with servings_per_person=2', ev.status === 201 && ev.data.event.servings_per_person === 2, `status ${ev.status}, got ${ev.data && ev.data.event && ev.data.event.servings_per_person}`);
    eventId = ev.data.event.id;
    const token = ev.data.event.share_token;

    const evDef = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Default Event', creatorEmail: 'a@test.com', pin: PIN }),
    });
    check('create event without servings_per_person defaults to 1', evDef.status === 201 && evDef.data.event.servings_per_person === 1, `got ${evDef.data && evDef.data.event && evDef.data.event.servings_per_person}`);
    defaultEventId = evDef.data.event.id;

    // Invalid servings_per_person rejected on create.
    const badCreate = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bad Event', creatorEmail: 'a@test.com', pin: PIN, servingsPerPerson: 0 }),
    });
    check('invalid servings_per_person rejected on create (400)', badCreate.status === 400, `status ${badCreate.status}`);
    const badCreate2 = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bad Event 2', creatorEmail: 'a@test.com', pin: PIN, servingsPerPerson: 1.5 }),
    });
    check('non-integer servings_per_person rejected on create (400)', badCreate2.status === 400, `status ${badCreate2.status}`);

    // Dishes for the limit-2 event: three with 3 servings, one single.
    for (const [key, name] of [['d1', 'Dish One'], ['d2', 'Dish Two'], ['d3', 'Dish Three']]) {
      const r = await addDish(base, eventId, name, 3);
      check(`create dish ${name}`, r.status === 201, `status ${r.status}`);
      dishIds[key] = r.data.dish.id;
    }
    const single = await addDish(base, eventId, 'Single Serving', 1);
    dishIds.single = single.data.dish.id;

    // Dishes for the default-1 event.
    const dd1 = await addDish(base, defaultEventId, 'Default Dish One', 2);
    const dd2 = await addDish(base, defaultEventId, 'Default Dish Two', 2);
    dishIds.def1 = dd1.data.dish.id;
    dishIds.def2 = dd2.data.dish.id;

    // Release both events; guest view shows the limit.
    await req(base, `/api/admin/events/${eventId}/release`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, released: true }),
    });
    await req(base, `/api/admin/events/${defaultEventId}/release`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, released: true }),
    });
    const pub = await req(base, `/api/public-event?token=${encodeURIComponent(token)}`);
    check('guest view returns servings_per_person=2', pub.status === 200 && pub.data.event.servings_per_person === 2, `got ${pub.data && pub.data.event && pub.data.event.servings_per_person}`);

    // --- the core per-person flow: one phone, three formats, limit 2 ---
    const r1 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d1, email: '', name: 'Ana', phone: '+1 (412) 555-0134' }),
    });
    check('reserve dish 1 with +1 (412) 555-0134, empty email', r1.status === 201, `status ${r1.status}, ${r1.data && r1.data.error}`);
    check('guest reserve response carries the recorded sign-up time', r1.data && r1.data.reservation && typeof r1.data.reservation.created_at === 'string' && !Number.isNaN(Date.parse(String(r1.data.reservation.created_at).replace(' ', 'T'))), `created_at ${r1.data && r1.data.reservation && r1.data.reservation.created_at}`);
    const r2 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d2, name: 'Ana', phone: '412-555-0134' }),
    });
    check('same phone as 412-555-0134 reserves dish 2 (email omitted)', r2.status === 201, `status ${r2.status}, ${r2.data && r2.data.error}`);
    const r3 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'Ana', phone: '(412) 555-0134' }),
    });
    check('3rd dish for the same phone is rejected (409, limit)', r3.status === 409 && /limit per person/i.test(r3.data.error || ''), `status ${r3.status}, ${r3.data && r3.data.error}`);

    // A different phone can still reserve the same dish.
    const r4 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'Ben', phone: '412-555-0200' }),
    });
    check('a different phone can still reserve', r4.status === 201, `status ${r4.status}, ${r4.data && r4.data.error}`);

    // Validation: no phone, and a bad email when one is given.
    const noPhone = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'No Phone', phone: '' }),
    });
    check('guest reserve without phone rejected (400)', noPhone.status === 400, `status ${noPhone.status}`);
    const badPhone = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'Bad Phone', phone: 'abc' }),
    });
    check('guest reserve with a phone that has no digits rejected (400)', badPhone.status === 400, `status ${badPhone.status}`);
    const shortPhone = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'Short Phone', phone: '555-1' }),
    });
    check('guest reserve with too-short a phone rejected (400)', shortPhone.status === 400, `status ${shortPhone.status}`);
    const badEmail = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d3, name: 'Bad Email', email: 'not-an-email', phone: '412-555-0210' }),
    });
    check('guest reserve with an invalid email rejected (400)', badEmail.status === 400, `status ${badEmail.status}`);

    // Preassign respects the same limit, and now requires a phone.
    const preOver = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: dishIds.d3, name: 'Ana', phone: '4125550134' }),
    });
    check('preassign at the limit for the same phone rejected (409)', preOver.status === 409 && /limit per person/i.test(preOver.data.error || ''), `status ${preOver.status}, ${preOver.data && preOver.data.error}`);
    const preNoPhone = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: dishIds.d3, name: 'No Phone' }),
    });
    check('preassign without phone rejected (400)', preNoPhone.status === 400, `status ${preNoPhone.status}`);
    const preBadPhone = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: dishIds.d3, name: 'Bad Phone', phone: 'abc' }),
    });
    check('preassign with a phone that has no digits rejected (400)', preBadPhone.status === 400, `status ${preBadPhone.status}`);
    const preOk = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: dishIds.d3, name: 'Cara', phone: '412-555-0300' }),
    });
    check('preassign for a new phone succeeds', preOk.status === 201, `status ${preOk.status}, ${preOk.data && preOk.data.error}`);
    check('preassign response carries the recorded sign-up time', preOk.data && preOk.data.reservation && typeof preOk.data.reservation.created_at === 'string' && !Number.isNaN(Date.parse(String(preOk.data.reservation.created_at).replace(' ', 'T'))), `created_at ${preOk.data && preOk.data.reservation && preOk.data.reservation.created_at}`);

    // Same email, two different phones: email is no longer the identity.
    const e1 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d1, email: 'shared@test.com', name: 'Dee', phone: '412-555-0400' }),
    });
    const e2 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.d2, email: 'shared@test.com', name: 'Eli', phone: '412-555-0500' }),
    });
    check('same email with two different phones can reserve two dishes', e1.status === 201 && e2.status === 201, `statuses ${e1.status}/${e2.status}`);

    // Per-dish servings cap still works on both paths.
    const fill = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.single, name: 'First', phone: '412-555-0600' }),
    });
    check('last serving of a 1-serving dish can be reserved', fill.status === 201, `status ${fill.status}`);
    const over = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.single, name: 'Second', phone: '412-555-0601' }),
    });
    check('over-cap guest reserve refused as sold out', over.status === 409 && /sold out/i.test(over.data.error || ''), `status ${over.status}, ${over.data && over.data.error}`);
    const overPre = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: dishIds.single, name: 'Third', phone: '412-555-0602' }),
    });
    check('over-cap admin preassign refused as sold out', overPre.status === 409 && /sold out/i.test(overPre.data.error || ''), `status ${overPre.status}, ${overPre.data && overPre.data.error}`);

    // Live refresh: a fresh read of the guest event sees the sell-out,
    // so the 4-second poll on an open guest screen drops the dish's
    // balloons within seconds of another guest taking the last serving.
    const pubAfter = await req(base, '/api/public-event?token=' + encodeURIComponent(token));
    const pubDishes = (pubAfter.data && pubAfter.data.event && pubAfter.data.event.dishes) || [];
    const singleAfter = pubDishes.find((d) => d.id === dishIds.single);
    check('fresh guest-event read shows the 1-serving dish sold out', pubAfter.status === 200 && singleAfter && singleAfter.remaining === 0, `remaining ${singleAfter && singleAfter.remaining}`);
    const d1After = pubDishes.find((d) => d.id === dishIds.d1);
    check('fresh guest-event read still shows dishes with servings left', d1After && d1After.remaining > 0, `remaining ${d1After && d1After.remaining}`);

    // Default-1 event: one serving per phone, then 409; PATCH raises it.
    const dflt1 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId: defaultEventId, dishId: dishIds.def1, name: 'Hal', phone: '412-555-0700' }),
    });
    check('default-1 event: first serving reserves', dflt1.status === 201, `status ${dflt1.status}`);
    const dflt2 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId: defaultEventId, dishId: dishIds.def2, name: 'Hal', phone: '+1-412-555-0700' }),
    });
    check('default-1 event: 2nd dish for same phone rejected (409)', dflt2.status === 409 && /one serving per person/i.test(dflt2.data.error || ''), `status ${dflt2.status}, ${dflt2.data && dflt2.data.error}`);
    const badPatch = await req(base, `/api/admin/events/${defaultEventId}`, {
      method: 'PATCH',
      body: JSON.stringify({ pin: PIN, servingsPerPerson: 0 }),
    });
    check('invalid servings_per_person rejected on PATCH (400)', badPatch.status === 400, `status ${badPatch.status}`);
    const patch = await req(base, `/api/admin/events/${defaultEventId}`, {
      method: 'PATCH',
      body: JSON.stringify({ pin: PIN, servingsPerPerson: 2 }),
    });
    check('PATCH servings_per_person 1 -> 2 succeeds', patch.status === 200 && patch.data.event.servings_per_person === 2, `status ${patch.status}, got ${patch.data && patch.data.event && patch.data.event.servings_per_person}`);
    const dflt3 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId: defaultEventId, dishId: dishIds.def2, name: 'Hal', phone: '412-555-0700' }),
    });
    check('after raising the limit, the 2nd dish reserves', dflt3.status === 201, `status ${dflt3.status}, ${dflt3.data && dflt3.data.error}`);

    // Sign-up sheet PDF: phone appears before email for a guest with both.
    // pdfkit writes text as hex strings in TJ arrays, so decode them first.
    const pdf = await reqRaw(base, `/api/admin/events/${eventId}/signup-sheet.pdf?pin=${PIN}`);
    const pdfText = pdfVisibleText(pdf.buf);
    const phoneIdx = pdfText.indexOf('412-555-0400');
    const emailIdx = pdfText.indexOf('shared@test.com');
    check('sign-up sheet PDF downloads', pdf.status === 200 && pdf.buf.length > 500, `status ${pdf.status}, ${pdf.buf.length} bytes`);
    check('PDF lists phone before email', phoneIdx !== -1 && emailIdx !== -1 && phoneIdx < emailIdx, `phone@${phoneIdx}, email@${emailIdx}`);
    check('PDF states the servings-per-person limit', pdfText.indexOf('Servings per person: 2') !== -1);

    // Sign-up sheet JSON lists every reservation with the time the
    // database recorded for it — the record kept for disputes.
    const sheet = await req(base, '/api/admin/events/' + eventId + '/signup-sheet?pin=' + PIN);
    const sheetRows = (sheet.data && sheet.data.dishes ? sheet.data.dishes : []).flatMap((d) => d.reservations || []);
    check('sign-up sheet JSON lists reservations with a recorded time', sheet.status === 200 && sheetRows.length > 0 && sheetRows.every((r) => r.created_at), `rows ${sheetRows.length}`);
    const dishRes = await req(base, '/api/admin/events/' + eventId + '/dishes/' + dishIds.d1 + '/reservations?pin=' + PIN);
    const dishRows = (dishRes.data && dishRes.data.reservations) || [];
    check('per-dish reservations list carries the recorded time', dishRes.status === 200 && dishRows.length > 0 && dishRows.every((r) => r.created_at), `rows ${dishRows.length}`);
  } finally {
    await stopServer(server);
  }
  // Server stopped: direct-SQL checks on the same file, bypassing all
  // app code — the trigger itself must enforce the per-person cap.
  try {
    if (eventId) directTriggerChecks(dbFile, eventId, dishIds);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Direct-SQL per-person-cap checks on a stopped server's database file.
 * Inserts bypass every line of app code: the database trigger alone must
 * abort an insert that would give a phone its (limit+1)th serving, while
 * a within-limit insert must still succeed. Raw inserts set phone_norm
 * explicitly, the way the app does.
 */
function directTriggerChecks(dbFile, eventId, dishIds) {
  console.log('\n== database trigger (direct SQL, bypassing the app) ==');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    const cols = db.prepare('PRAGMA table_info(reservations)').all().map((c) => c.name);
    check('reservations has a phone_norm column', cols.includes('phone_norm'));
    const evCols = db.prepare('PRAGMA table_info(events)').all().map((c) => c.name);
    check('events has a servings_per_person column', evCols.includes('servings_per_person'));
    const trig = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'reservations_per_person_cap'"
    ).get();
    check('per-person-cap trigger exists in the database', !!trig);
    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reservations'").get().sql;
    check('old one-dish-per-email unique rule is gone', !/UNIQUE\s*\(\s*event_id\s*,\s*email\s*\)/i.test(sql || ''));

    const ins = db.prepare(
      'INSERT INTO reservations (event_id, dish_id, email, name, phone, phone_norm) VALUES (?, ?, ?, ?, ?, ?)'
    );
    // Within-limit direct insert: a fresh phone on dish 1 (1 serving left).
    let ok = false;
    try {
      ins.run(eventId, dishIds.d1, 'direct@test.com', 'Direct', '412-555-0800', '4125550800');
      ok = true;
    } catch (err) {
      check('within-limit direct insert succeeds', false, err.message);
    }
    check('within-limit direct insert succeeds', ok);
    // Over-limit direct insert: phone 4125550134 already has 2 servings
    // at this event (limit 2); dish 2 still has a serving left, so only
    // the per-person trigger can block this.
    let threw = null;
    try {
      ins.run(eventId, dishIds.d2, 'direct2@test.com', 'Direct', '+1 (412) 555-0134', '4125550134');
    } catch (err) {
      threw = err;
    }
    check('over-limit direct insert is aborted by the trigger', !!threw && /PER_PERSON_LIMIT/.test(threw.message || ''), threw ? threw.message : 'no error thrown');
    const count = db.prepare(
      'SELECT COUNT(*) AS n FROM reservations WHERE event_id = ? AND phone_norm = ?'
    ).get(eventId, '4125550134').n;
    check('no over-limit row was written', count === 2, `count ${count}`);
    // The per-dish cap trigger still works on direct inserts too.
    let threwDish = null;
    try {
      ins.run(eventId, dishIds.single, 'direct3@test.com', 'Direct', '412-555-0801', '4125550801');
    } catch (err) {
      threwDish = err;
    }
    check('over-cap direct insert still aborted by the dish trigger', !!threwDish && /DISH_SOLD_OUT/.test(threwDish.message || ''), threwDish ? threwDish.message : 'no error thrown');
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------ */
/* legacy-database run (pre-migration: no servings_per_person,        */
/* no phone_norm, UNIQUE(event_id, email))                             */
/* ------------------------------------------------------------------ */

async function legacyDbRun() {
  console.log('\n== legacy database (pre-migration backfill) ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-spp-legacy-'));
  const dbFile = path.join(dir, 'legacy.db');
  const { DatabaseSync } = require('node:sqlite');
  const { hashPin } = require(path.join(ROOT, 'server', 'src', 'pin'));
  const legacy = new DatabaseSync(dbFile);
  legacy.exec(`
    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, event_date TEXT,
      location TEXT, notes TEXT, creator_email TEXT NOT NULL DEFAULT '',
      pin_hash TEXT NOT NULL, share_token TEXT, released INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE dishes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      total_servings INTEGER NOT NULL DEFAULT 0 CHECK (total_servings >= 0),
      float_speed TEXT NOT NULL DEFAULT 'normal',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE reservations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      dish_id INTEGER NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
      email TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (event_id, email)
    );
  `);
  legacy.prepare('INSERT INTO events (name, creator_email, pin_hash, share_token, released) VALUES (?, ?, ?, ?, 1)')
    .run('Legacy Event', 'a@test.com', hashPin(PIN), 'legacy-token-1234567890');
  const evId = legacy.prepare('SELECT id FROM events').get().id;
  legacy.prepare('INSERT INTO dishes (event_id, name, total_servings) VALUES (?, ?, ?)').run(evId, 'Old Dish One', 2);
  legacy.prepare('INSERT INTO dishes (event_id, name, total_servings) VALUES (?, ?, ?)').run(evId, 'Old Dish Two', 2);
  const dish2Id = legacy.prepare('SELECT id FROM dishes WHERE name = ?').get('Old Dish Two').id;
  const dish1Id = legacy.prepare('SELECT id FROM dishes WHERE name = ?').get('Old Dish One').id;
  // A pre-migration reservation, phone stored in +1 format.
  legacy.prepare('INSERT INTO reservations (event_id, dish_id, email, name, phone) VALUES (?, ?, ?, ?, ?)')
    .run(evId, dish1Id, 'legacy@test.com', 'Legacy Guest', '+1 (412) 555-9999');
  legacy.close();

  const port = 3104;
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dbFile, port);
  try {
    check('server starts (legacy db)', await waitUp(base), server.out().trim().split('\n').pop());
    if (!(await waitUp(base))) return;
    const got = await req(base, `/api/admin/events/${evId}?pin=${PIN}`);
    check('legacy event defaults to servings_per_person=1', got.data && got.data.event && got.data.event.servings_per_person === 1, `got ${got.data && got.data.event && got.data.event.servings_per_person}`);
    // Same email, different phone, different dish: the old
    // UNIQUE(event_id, email) rule must be gone.
    const sameEmail = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId: evId, dishId: dish2Id, email: 'legacy@test.com', name: 'Other Person', phone: '412-555-8888' }),
    });
    check('same email + different phone can reserve (unique rule gone)', sameEmail.status === 201, `status ${sameEmail.status}, ${sameEmail.data && sameEmail.data.error}`);
    // Same phone as the legacy reservation, different format: the
    // backfilled phone_norm must identify them (limit 1).
    const samePhone = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId: evId, dishId: dish2Id, name: 'Legacy Guest', phone: '(412) 555-9999' }),
    });
    check('legacy phone in a new format is still at the limit (409)', samePhone.status === 409 && /one serving per person/i.test(samePhone.data.error || ''), `status ${samePhone.status}, ${samePhone.data && samePhone.data.error}`);
    const pub = await req(base, '/api/public-event?token=legacy-token-1234567890');
    check('legacy event still serves guests', pub.status === 200 && pub.data.status === 'released', `status ${pub.status}`);
  } finally {
    await stopServer(server);
  }
  // The migration must also have backfilled phone_norm and created the
  // per-person trigger in this pre-migration database.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile);
    try {
      const row = db.prepare('SELECT phone_norm FROM reservations WHERE email = ?').get('legacy@test.com');
      check('legacy reservation backfills phone_norm', row && row.phone_norm === '4125559999', `got ${row && row.phone_norm}`);
      const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reservations'").get().sql;
      check('legacy table no longer carries UNIQUE(event_id, email)', !/UNIQUE\s*\(\s*event_id\s*,\s*email\s*\)/i.test(sql || ''));
      const trig = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'reservations_per_person_cap'"
      ).get();
      check('legacy db gains the per-person-cap trigger on startup', !!trig);
      const ins = db.prepare(
        'INSERT INTO reservations (event_id, dish_id, email, name, phone, phone_norm) VALUES (?, ?, ?, ?, ?, ?)'
      );
      let threw = null;
      try {
        ins.run(evId, dish2Id, 'direct@test.com', 'Direct', '412-555-9999', '4125559999');
      } catch (err) {
        threw = err;
      }
      check('legacy db: over-limit direct insert aborted by trigger', !!threw && /PER_PERSON_LIMIT/.test(threw.message || ''), threw ? threw.message : 'no error thrown');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* phone normalization + built bundle + source checks                  */
/* ------------------------------------------------------------------ */

async function unitAndBundleChecks() {
  console.log('\n== phone normalization + built bundle ==');
  const { normalizePhone } = require(path.join(ROOT, 'server', 'src', 'db'));
  check('normalizePhone strips +1 and punctuation', normalizePhone('+1 (412) 555-0134') === '4125550134', `got ${normalizePhone('+1 (412) 555-0134')}`);
  check('normalizePhone leaves a plain number alone', normalizePhone('412-555-0134') === '4125550134', `got ${normalizePhone('412-555-0134')}`);
  check('normalizePhone handles parentheses format', normalizePhone('(412) 555-0134') === '4125550134');
  check('normalizePhone keeps non-US digits', normalizePhone('+44 20 7946 0958') === '442079460958', `got ${normalizePhone('+44 20 7946 0958')}`);
  check('normalizePhone of empty is empty', normalizePhone('') === '');

  const reserveSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'ReserveForm.jsx'), 'utf8');
  check('guest form labels email optional', reserveSrc.includes('Email (optional)'));
  check('guest form labels phone required', reserveSrc.includes('Phone (required'));
  check('guest form no longer requires email', !/type="email"\s*\n\s*required/.test(reserveSrc));
  check('guest form states the per-person limit', reserveSrc.includes('servings per person at this event'));
  check('guest form passes the recorded sign-up time up on success', reserveSrc.includes('res.reservation.created_at') && reserveSrc.includes('onDone(dish.name, signedUpAt)'));
  check('guest form reports a cancel as an empty completion', reserveSrc.includes("onDone('', null)"));
  check('guest form keeps no lingering done state', !reserveSrc.includes('setDone') && !reserveSrc.includes('[done,'));

  const apiSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'api.js'), 'utf8');
  check('api exports formatSignUpTime', apiSrc.includes('export function formatSignUpTime'));

  const adminSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'AdminPanel.jsx'), 'utf8');
  check('create form has Servings per person', adminSrc.includes('Servings per person (across all dishes'));
  check('edit form has Servings per person', adminSrc.includes('Servings per person (across all dishes)'));
  check('admin shows the limit in the event view', adminSrc.includes('Servings per person:'));
  check('preassign requires phone, email optional', adminSrc.includes('Phone (required)') && adminSrc.includes('Their email (optional)'));
  check('sign-up sheet lists phone before email', adminSrc.includes('{r.phone}') && adminSrc.indexOf('{r.phone}') < adminSrc.indexOf('· ${r.email}'));
  check('sign-up sheet rows show the recorded sign-up time', adminSrc.includes('Signed up {formatSignUpTime(r.created_at)}'));
  check('admin dish list re-reads every 4 seconds', (adminSrc.match(/setInterval/g) || []).length >= 2 && (adminSrc.match(/, 4000\)/g) || []).length >= 2 && adminSrc.includes('api.getAdminEvent(eventId, pin)'));
  check('open sign-up sheet re-reads every 4 seconds', adminSrc.includes('api.getSignupSheet(eventId, pin)'));
  check('admin poll never clobbers the in-progress edit form', adminSrc.includes('never the in-progress edit form'));
  check('preassign confirmation names the recorded time', adminSrc.includes('formatSignUpTime(res.reservation.created_at)'));

  const pdfSrc = fs.readFileSync(path.join(ROOT, 'server', 'src', 'pdf.js'), 'utf8');
  check('PDF lists phone before email', pdfSrc.indexOf("if (r.phone) parts.push(r.phone)") < pdfSrc.indexOf("if (r.email) parts.push(r.email)"));

  const appSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'App.jsx'), 'utf8');
  check('guest event page shows the per-person limit', appSrc.includes('Each person can sign up for up to'));
  check('guest view re-reads the event every 4 seconds', /setInterval\(\(\) => refreshPublic\(currentEventToken\), 4000\)/.test(appSrc));
  check('live refresh runs only in guest mode with a link', appSrc.includes("mode !== 'guest' || !currentEventToken"));
  check('live refresh is silent (loading set only by the first load)', (appSrc.match(/setLoading\(true\)/g) || []).length === 1);
  check('sold-out form state shows the just-taken notice', /was just\s+taken by another guest/.test(appSrc) && appSrc.includes('Pick another dish'));
  check('sold-out notice is gated on the live dish hitting zero', appSrc.includes('liveSelectedDish.remaining <= 0'));
  check('sign-up form receives the live dish, not the snapshot', appSrc.includes('dish={liveSelectedDish}'));
  check('guest list menu flips a dish to "Sold out"', appSrc.includes('Sold out') && appSrc.includes('sold-out'));
  check('no top-of-page sign-up notice remains', !appSrc.includes('setNotice'));
  // A completed sign-up fully clears that dish's sign-up — form
  // closed, balloon unpinned — so the next sign-up can only begin
  // with a fresh cannon shot.
  check('completed sign-up fully clears the form and selection', appSrc.includes('const clearSignup') && appSrc.includes('setSelectedDish(null)') && appSrc.includes('clearSignup();'));
  check('sign-up completion reports dish and recorded time to the parent', appSrc.includes('onDone={(dishName, signedUpAt) =>'));
  check('confirmation renders where the form was, with the recorded time', appSrc.includes('You&apos;re booked for') && appSrc.includes('formatSignUpTime(justReserved.signedUpAt)'));
  check('new pop clears the previous confirmation', appSrc.includes('setJustReserved(null)'));
  check('cannon cannot fire while a form is open', appSrc.includes('formOpen={selectedDish != null}'));

  const mainSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'main.jsx'), 'utf8');
  const boundarySrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'ErrorBoundary.jsx'), 'utf8');
  check('error boundary wraps the whole app', mainSrc.includes('ErrorBoundary') && mainSrc.includes('<App />'));
  check('error boundary shows a message with a reload button', boundarySrc.includes('Something went wrong') && boundarySrc.includes('window.location.reload()') && boundarySrc.includes('Reload the page'));

  const distDir = path.join(ROOT, 'client', 'dist', 'assets');
  const jsFiles = fs.existsSync(distDir) ? fs.readdirSync(distDir).filter((f) => f.endsWith('.js')) : [];
  const bundle = jsFiles.map((f) => fs.readFileSync(path.join(distDir, f), 'utf8')).join('\n');
  check('built bundle exists', jsFiles.length > 0, `${jsFiles.length} js file(s)`);
  check('built bundle contains Servings per person', bundle.includes('Servings per person'));
  check('built bundle contains the phone-required label', bundle.includes('Phone (required'));
  check('built bundle contains the email-optional label', bundle.includes('Email (optional)'));
  check('built bundle contains the sold-out notice', bundle.includes('was just taken by another guest'));
  check('built bundle contains "Signed up"', bundle.includes('Signed up'));
  check('built bundle contains "Sold out"', bundle.includes('Sold out'));
  check('built bundle contains the error-boundary message', bundle.includes('Something went wrong'));
  check('built bundle contains the dish-saved popup', bundle.includes('Dish saved'));
  check('built bundle contains the moved sign-up confirmation', bundle.includes('You') && bundle.includes('booked for'));
}

(async () => {
  await freshDbRun();
  await legacyDbRun();
  await unitAndBundleChecks();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  if (failed.length) {
    console.log('FAILED:', failed.map((r) => r.name).join('; '));
    process.exit(1);
  }
})().catch((err) => {
  console.error('Smoke test crashed:', err);
  process.exit(1);
});
