/**
 * Smoke test for the per-dish float speed feature (Dec 7, 2026).
 *
 * Run:  node scripts/smoke-test-float-speed.js
 * Needs: npm run build to have been run first (checks the built bundle).
 *
 * Covers:
 *  - create dish with each speed (normal / fast / very_fast), default normal
 *  - update speed via the admin PATCH path
 *  - copy-menu (both at event creation and via /copy-menu) preserves speed
 *  - invalid speed rejected on create and on update (400)
 *  - pre-migration dishes backfill to normal (legacy SQLite DB, no column)
 *  - guest view (/api/public-event) returns the speed
 *  - balloon timing values: normal 13–20s, fast 3.75–5.75s, very fast
 *    1.7–2.9s (rise); zigzag pace normal 2.6–4.6s, fast 0.85–1.45s,
 *    very fast 0.45–0.85s per half-sway — fast and very fast twice as
 *    fast as before, very fast ~7x normal
 *  - built client bundle contains the new feature
 *  - a reservation still works (one-serving-per-person sanity check)
 *  - a float-speed change shows a brief "Saved" confirmation next to
 *    the dropdown, and saving a dish (add or edit) pops up a "Dish
 *    saved — <name> is on the menu" message at the bottom of the
 *    screen that auto-dismisses after a few seconds
 *  - database servings-cap trigger: API sold-out on the last serving for
 *    both guest reserve and admin preassign, and a direct SQL insert
 *    bypassing all app code is aborted by the trigger itself
 *  - pinned balloon while the sign-up form is open (source + bundle)
 *  - list view is view-only for guests (no reserve option)
 *  - guest list view hides float speed (name, description, servings
 *    left only); the admin dish list still has the float-speed control
 *  - logo ribbon reads "Kittiyaal Ooty" (space, no hyphen); the site
 *    name is written "Kittiyaal Ooty" in the alt text, page title and docs
 *  - motto "വെയ്ക്കെടാ വെടി" in Malayalam script, bold below the logo
 *  - viewport-responsive balloon counts (3 phones / 4 tablets / 6 desktop)
 *
 * Uses the local SQLite fallback only (DB_DRIVER=sqlite, temp files).
 * Exits non-zero if any check fails.
 */
'use strict';

const { spawn } = require('child_process');
const crypto = require('crypto');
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

/* ------------------------------------------------------------------ */
/* fresh-database run                                                  */
/* ------------------------------------------------------------------ */

async function freshDbRun() {
  console.log('\n== fresh database ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-fresh-'));
  const dbFile = path.join(dir, 'test.db');
  const port = 3101;
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dbFile, port);
  let eventId = null;
  const dishIds = {};
  try {
    check('server starts (fresh db)', await waitUp(base), server.out().trim().split('\n').pop());
    if (!(await waitUp(base))) return;

    // Create an event.
    const ev = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Speed Test', creatorEmail: 'a@test.com', pin: PIN }),
    });
    check('create event', ev.status === 201 && ev.data.event.id, `status ${ev.status}`);
    eventId = ev.data.event.id;
    const token = ev.data.event.share_token;

    // Create one dish per speed + one with no speed (default).
    const speeds = ['normal', 'fast', 'very_fast'];
    for (const s of speeds) {
      const r = await req(base, `/api/admin/events/${eventId}/dishes`, {
        method: 'POST',
        body: JSON.stringify({ pin: PIN, name: `Dish ${s}`, totalServings: 3, floatSpeed: s }),
      });
      check(`create dish with speed=${s}`, r.status === 201 && r.data.dish.float_speed === s, `status ${r.status}, got ${r.data && r.data.dish && r.data.dish.float_speed}`);
      dishIds[s] = r.data.dish.id;
    }
    const def = await req(base, `/api/admin/events/${eventId}/dishes`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, name: 'Dish default', totalServings: 2 }),
    });
    check('create dish without speed defaults to normal', def.status === 201 && def.data.dish.float_speed === 'normal', `got ${def.data && def.data.dish && def.data.dish.float_speed}`);
    dishIds.default = def.data.dish.id;

    // Update speed via the admin PATCH path.
    const upd = await req(base, `/api/admin/dishes/${dishIds.normal}`, {
      method: 'PATCH',
      body: JSON.stringify({ pin: PIN, floatSpeed: 'very_fast' }),
    });
    check('update speed via admin PATCH', upd.status === 200 && upd.data.dish.float_speed === 'very_fast', `status ${upd.status}, got ${upd.data && upd.data.dish && upd.data.dish.float_speed}`);

    // Invalid speed rejected on create and on update.
    const badCreate = await req(base, `/api/admin/events/${eventId}/dishes`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, name: 'Bad dish', totalServings: 1, floatSpeed: 'turbo' }),
    });
    check('invalid speed rejected on create (400)', badCreate.status === 400, `status ${badCreate.status}`);
    const badUpdate = await req(base, `/api/admin/dishes/${dishIds.fast}`, {
      method: 'PATCH',
      body: JSON.stringify({ pin: PIN, floatSpeed: 'lightning' }),
    });
    check('invalid speed rejected on update (400)', badUpdate.status === 400, `status ${badUpdate.status}`);
    const stillFast = await req(base, `/api/admin/events/${eventId}?pin=${PIN}`);
    const fastDish = stillFast.data.event.dishes.find((d) => d.id === dishIds.fast);
    check('rejected update leaves dish unchanged', fastDish && fastDish.float_speed === 'fast', `got ${fastDish && fastDish.float_speed}`);

    // Copy-menu via /copy-menu preserves speeds.
    const ev2 = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Speed Test 2', creatorEmail: 'a@test.com', pin: PIN }),
    });
    const event2Id = ev2.data.event.id;
    const copy = await req(base, `/api/admin/events/${event2Id}/copy-menu`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, fromEventId: eventId }),
    });
    const copiedSpeeds = (copy.data.dishes || []).map((d) => d.float_speed).sort();
    check('copy-menu preserves speeds', copy.status === 200 && JSON.stringify(copiedSpeeds) === JSON.stringify(['fast', 'normal', 'very_fast', 'very_fast']), `got ${JSON.stringify(copiedSpeeds)}`);

    // Copy at event creation (copyFromEventId) preserves speeds.
    const ev3 = await req(base, '/api/events', {
      method: 'POST',
      body: JSON.stringify({ name: 'Speed Test 3', creatorEmail: 'a@test.com', pin: PIN, copyFromEventId: eventId }),
    });
    const createdSpeeds = (ev3.data.event.dishes || []).map((d) => d.float_speed).sort();
    check('create-event copy preserves speeds', ev3.status === 201 && JSON.stringify(createdSpeeds) === JSON.stringify(['fast', 'normal', 'very_fast', 'very_fast']), `got ${JSON.stringify(createdSpeeds)}`);

    // Guest view returns the speed (after release).
    await req(base, `/api/admin/events/${eventId}/release`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, released: true }),
    });
    const pub = await req(base, `/api/public-event?token=${encodeURIComponent(token)}`);
    const pubSpeeds = (pub.data.event.dishes || []).map((d) => d.float_speed).sort();
    check('guest view shows speed', pub.status === 200 && pub.data.status === 'released' && JSON.stringify(pubSpeeds) === JSON.stringify(['fast', 'normal', 'very_fast', 'very_fast']), `got ${JSON.stringify(pubSpeeds)}`);

    // A reservation still works (one-serving-per-person sanity check:
    // same phone, second dish at the default limit of 1).
    const res1 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.fast, email: 'guest@test.com', name: 'Guest', phone: '412-555-0101' }),
    });
    check('reservation still works', res1.status === 201, `status ${res1.status}`);
    const res2 = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: dishIds.very_fast, email: 'guest@test.com', name: 'Guest', phone: '412-555-0101' }),
    });
    check('one-serving-per-person still enforced', res2.status === 409, `status ${res2.status}`);

    // Servings cap via the API: a 1-serving dish fills, then both the
    // guest path and the admin preassign path are refused as sold out.
    const single = await req(base, `/api/admin/events/${eventId}/dishes`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, name: 'Single serving', totalServings: 1, floatSpeed: 'normal' }),
    });
    const singleId = single.data.dish.id;
    const fill = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: singleId, email: 'first@test.com', name: 'First', phone: '412-555-0102' }),
    });
    check('last serving can be reserved', fill.status === 201, `status ${fill.status}`);
    const over = await req(base, '/api/reserve', {
      method: 'POST',
      body: JSON.stringify({ eventId, dishId: singleId, email: 'second@test.com', name: 'Second', phone: '412-555-0103' }),
    });
    check('over-cap guest reserve refused as sold out', over.status === 409 && /sold out/i.test(over.data.error || ''), `status ${over.status}, ${over.data && over.data.error}`);
    const overPre = await req(base, `/api/admin/events/${eventId}/preassign`, {
      method: 'POST',
      body: JSON.stringify({ pin: PIN, dishId: singleId, name: 'Third', email: 'third@test.com', phone: '412-555-0104' }),
    });
    check('over-cap admin preassign refused as sold out', overPre.status === 409 && /sold out/i.test(overPre.data.error || ''), `status ${overPre.status}, ${overPre.data && overPre.data.error}`);
  } finally {
    await stopServer(server);
  }
  // Server stopped: direct-SQL checks on the same file, bypassing all
  // app code — the trigger itself must enforce the cap.
  try {
    if (eventId) directTriggerChecks(dbFile, eventId, dishIds);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Direct-SQL servings-cap checks on a stopped server's database file.
 * Inserts bypass every line of app code: the database trigger alone must
 * abort an insert that would push a dish past its servings, while a
 * within-cap insert must still succeed.
 */
function directTriggerChecks(dbFile, eventId, dishIds) {
  console.log('\n== database trigger (direct SQL, bypassing the app) ==');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  try {
    const trig = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'reservations_servings_cap'"
    ).get();
    check('servings-cap trigger exists in the database', !!trig);

    // The 'fast' dish has 3 servings and 1 was reserved via the API.
    const fastId = dishIds.fast;
    const ins = db.prepare(
      'INSERT INTO reservations (event_id, dish_id, email, name, phone, phone_norm) VALUES (?, ?, ?, ?, ?, ?)'
    );
    let ok = 0;
    for (const [email, norm] of [['direct1@test.com', '5550001'], ['direct2@test.com', '5550002']]) {
      try {
        ins.run(eventId, fastId, email, 'Direct', '555-9', norm);
        ok += 1;
      } catch (err) {
        check(`within-cap direct insert succeeds (${email})`, false, err.message);
      }
    }
    check('within-cap direct inserts succeed', ok === 2, `${ok}/2 inserted`);
    let threw = null;
    try {
      ins.run(eventId, fastId, 'direct3@test.com', 'Direct', '555-9', '5550003');
    } catch (err) {
      threw = err;
    }
    check('over-cap direct insert is aborted by the trigger', !!threw && /DISH_SOLD_OUT/.test(threw.message || ''), threw ? threw.message : 'no error thrown');
    const count = db.prepare('SELECT COUNT(*) AS n FROM reservations WHERE dish_id = ?').get(fastId).n;
    check('no over-cap row was written', count === 3, `count ${count}`);
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------ */
/* legacy-database run (pre-migration: no float_speed column)          */
/* ------------------------------------------------------------------ */

async function legacyDbRun() {
  console.log('\n== legacy database (pre-migration backfill) ==');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-legacy-'));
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
  legacy.prepare('INSERT INTO dishes (event_id, name, total_servings) VALUES (?, ?, ?)').run(evId, 'Old Dish', 2);
  legacy.close();

  const port = 3102;
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dbFile, port);
  try {
    check('server starts (legacy db)', await waitUp(base), server.out().trim().split('\n').pop());
    if (!(await waitUp(base))) return;
    const got = await req(base, `/api/admin/events/${evId}?pin=${PIN}`);
    const dish = got.data && got.data.event && got.data.event.dishes[0];
    check('existing dish backfills to normal', dish && dish.float_speed === 'normal', `got ${dish && dish.float_speed}`);
    const pub = await req(base, '/api/public-event?token=legacy-token-1234567890');
    check('legacy event still serves guests', pub.status === 200 && pub.data.status === 'released', `status ${pub.status}`);
  } finally {
    await stopServer(server);
  }
  // The migration must also have created the servings-cap trigger in
  // this pre-trigger database. 'Old Dish' has 2 servings, 0 reserved.
  try {
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(dbFile);
    try {
      const trig = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'reservations_servings_cap'"
      ).get();
      check('legacy db gains the servings-cap trigger on startup', !!trig);
      const dishId = db.prepare('SELECT id FROM dishes').get().id;
      const ins = db.prepare(
        'INSERT INTO reservations (event_id, dish_id, email, name, phone, phone_norm) VALUES (?, ?, ?, ?, ?, ?)'
      );
      ins.run(evId, dishId, 'legacy1@test.com', 'Legacy', '555-9', '5550001');
      ins.run(evId, dishId, 'legacy2@test.com', 'Legacy', '555-9', '5550002');
      let threw = null;
      try {
        ins.run(evId, dishId, 'legacy3@test.com', 'Legacy', '555-9', '5550003');
      } catch (err) {
        threw = err;
      }
      check('legacy db: over-cap direct insert aborted by trigger', !!threw && /DISH_SOLD_OUT/.test(threw.message || ''), threw ? threw.message : 'no error thrown');
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* balloon timing values + built bundle                                */
/* ------------------------------------------------------------------ */

async function timingAndBundleChecks() {
  console.log('\n== balloon timing + built bundle ==');
  // api.js is ESM syntax; copy it to a temp .mjs so Node can import it.
  const tmp = path.join(os.tmpdir(), `kittiyaal-api-${Date.now()}.mjs`);
  fs.copyFileSync(path.join(ROOT, 'client', 'src', 'api.js'), tmp);
  try {
    const { riseRangeFor, wanderRangeFor, floatSpeedLabel } = await import(tmp);
    const approx = (a, b) => Math.abs(a - b) < 1e-9;
    check('very fast rises in 1.7–2.9s', JSON.stringify(riseRangeFor('very_fast')) === JSON.stringify([1.7, 2.9]), `got ${JSON.stringify(riseRangeFor('very_fast'))}`);
    check('fast rises in 3.75–5.75s', JSON.stringify(riseRangeFor('fast')) === JSON.stringify([3.75, 5.75]), `got ${JSON.stringify(riseRangeFor('fast'))}`);
    check('normal rises in 13–20s', JSON.stringify(riseRangeFor('normal')) === JSON.stringify([13, 20]), `got ${JSON.stringify(riseRangeFor('normal'))}`);
    check('unknown speed falls back to normal', JSON.stringify(riseRangeFor('bogus')) === JSON.stringify([13, 20]));
    // Twice as fast as before: old fast was 7.5–11.5s, old very fast 3.4–5.8s.
    const vf = riseRangeFor('very_fast');
    const fa = riseRangeFor('fast');
    check('very fast rise is 2x its old speed', approx(vf[0] * 2, 3.4) && approx(vf[1] * 2, 5.8), `got ${JSON.stringify(vf)}`);
    check('fast rise is 2x its old speed', approx(fa[0] * 2, 7.5) && approx(fa[1] * 2, 11.5), `got ${JSON.stringify(fa)}`);
    // Very fast is ~7x normal by midpoint (normal 16.5s vs very fast 2.3s).
    const mid = ([a, b]) => (a + b) / 2;
    const ratio = mid(riseRangeFor('normal')) / mid(riseRangeFor('very_fast'));
    check('very fast is ~7x normal (midpoint ratio)', ratio > 6 && ratio < 8, `ratio ${ratio.toFixed(2)}`);
    // Sideways zigzag keeps pace: same halving as the rise.
    check('very fast zigzags in 0.45–0.85s per half-sway', JSON.stringify(wanderRangeFor('very_fast')) === JSON.stringify([0.45, 0.85]), `got ${JSON.stringify(wanderRangeFor('very_fast'))}`);
    check('fast zigzags in 0.85–1.45s per half-sway', JSON.stringify(wanderRangeFor('fast')) === JSON.stringify([0.85, 1.45]), `got ${JSON.stringify(wanderRangeFor('fast'))}`);
    check('normal zigzags in 2.6–4.6s per half-sway', JSON.stringify(wanderRangeFor('normal')) === JSON.stringify([2.6, 4.6]), `got ${JSON.stringify(wanderRangeFor('normal'))}`);
    check('unknown speed falls back to normal wander', JSON.stringify(wanderRangeFor('bogus')) === JSON.stringify([2.6, 4.6]));
    const wvf = wanderRangeFor('very_fast');
    const wfa = wanderRangeFor('fast');
    check('very fast zigzag is 2x its old pace', approx(wvf[0] * 2, 0.9) && approx(wvf[1] * 2, 1.7), `got ${JSON.stringify(wvf)}`);
    check('fast zigzag is 2x its old pace', approx(wfa[0] * 2, 1.7) && approx(wfa[1] * 2, 2.9), `got ${JSON.stringify(wfa)}`);
    check('speed labels', floatSpeedLabel('very_fast') === 'Very fast' && floatSpeedLabel('fast') === 'Fast' && floatSpeedLabel('normal') === 'Normal');
  } finally {
    fs.rmSync(tmp, { force: true });
  }

  const fieldSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'), 'utf8');
  // Rise/zigzag ranges now come from the dish's speed via a local
  // `speed` variable, with the actual values dealt from the per-balloon
  // seed (fresh path every lap and every return to the sky).
  check('BalloonField uses per-dish rise range', fieldSrc.includes('riseRangeFor(speed)') && fieldSrc.includes("b.dish.float_speed ?? 'normal'"));
  check('BalloonField zigzag pace follows dish speed', fieldSrc.includes('wanderRangeFor(speed)') && fieldSrc.includes("b.dish.float_speed ?? 'normal'"));
  check('BalloonField assigns spread-out lanes', fieldSrc.includes('laneWidthPct') && fieldSrc.includes('driftPct'));
  check('BalloonField staggers start heights', fieldSrc.includes('startBottom'));
  check('BalloonField staggers start times evenly', fieldSrc.includes('(i / visible.length) * riseSeconds') && fieldSrc.includes('rand01(seed + 16)'));
  check('BalloonField caps drift to lane slack', fieldSrc.includes('maxDriftPct') && fieldSrc.includes('laneWidthPct / 2 - halfPct'));
  check('BalloonField caps balloons per screen (3/4/6)', fieldSrc.includes("tier === 'phone' ? 3 : tier === 'tablet' ? 4 : 6"));
  check('BalloonField uses smaller balloons on phones', fieldSrc.includes('viewportWidth < 380') && fieldSrc.includes('Math.round(64 + rand01(seed + 15) * 20)'));
  check('BalloonField pins a balloon while the form is open', fieldSrc.includes('pinnedDishId') && fieldSrc.includes('pinned'));
  check('BalloonField note states balloons per screen', fieldSrc.includes('float at a time on this screen'));

  const appSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'App.jsx'), 'utf8');
  check('App passes the open dish to the balloon field', appSrc.includes('pinnedDishId={selectedDish'));
  check('list view has no reserve option', !appSrc.includes('onClick={() => setSelectedDish(d)}'));
  check('list view hides float speed but still shows servings left', !appSrc.includes('Float: {floatSpeedLabel(d.float_speed)}') && !appSrc.includes('speed-tag') && appSrc.includes('of {d.total_servings} left'));
  check('logo alt text uses the space-separated name', appSrc.includes('alt="Kittiyaal Ooty logo') && appSrc.includes('ribbon reading Kittiyaal Ooty'));
  check('no hyphenated logo name in the app source', !appSrc.includes('Kittiyaal-Ooty'));
  check('logo asset is the new ribbon version', crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, 'client', 'public', 'logo.png'))).digest('hex') === '9b29f41c948bacf01ee80330767eb31a');
  check('motto is Malayalam script, bold, below the logo', appSrc.includes('വെയ്ക്കെടാ വെടി') && appSrc.includes('lang="ml"') && appSrc.includes('className="tagline"'));
  check('old motto is gone from the app', !appSrc.includes('Pop a balloon, save your serving'));

  const adminSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'AdminPanel.jsx'), 'utf8');
  check('admin dish list still has the float-speed control', adminSrc.includes('Float speed') && adminSrc.includes('FLOAT_SPEEDS'));
  // A float-speed change shows a brief "Saved" confirmation next to
  // the dropdown — without it the control gave no sign the new speed
  // had been stored.
  check('float-speed change shows a Saved confirmation', adminSrc.includes('✓ Saved') && adminSrc.includes('speedSavedId') && adminSrc.includes('2500'));
  // Saving a dish (add or edit) pops up a "Dish saved" confirmation
  // at the bottom of the screen — saving used to close silently.
  check('dish save pops up a Dish saved confirmation', adminSrc.includes('Dish saved —') && adminSrc.includes('is on the menu') && adminSrc.includes('dish-saved-toast'));
  check('dish-saved popup auto-dismisses after a few seconds', adminSrc.includes('setTimeout(() => setDishSaved(null), 5000)'));
  check('dish-saved popup can be dismissed', adminSrc.includes('Dismiss dish saved message'));

  const indexHtml = fs.readFileSync(path.join(ROOT, 'client', 'index.html'), 'utf8');
  check('page title uses the Malayalam motto', indexHtml.includes('വെയ്ക്കെടാ വെടി'));
  check('page title uses the space-separated name', indexHtml.includes('<title>Kittiyaal Ooty') && !indexHtml.includes('Kittiyaal-Ooty'));

  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const guide = fs.readFileSync(path.join(ROOT, 'INSTALL-GUIDE.md'), 'utf8');
  check('docs use the space-separated name', readme.includes('Kittiyaal Ooty') && guide.includes('Kittiyaal Ooty') && !readme.includes('Kittiyaal-Ooty') && !guide.includes('Kittiyaal-Ooty'));

  const distDir = path.join(ROOT, 'client', 'dist', 'assets');
  const jsFiles = fs.existsSync(distDir) ? fs.readdirSync(distDir).filter((f) => f.endsWith('.js')) : [];
  const bundle = jsFiles.map((f) => fs.readFileSync(path.join(distDir, f), 'utf8')).join('\n');
  check('built bundle exists', jsFiles.length > 0, `${jsFiles.length} js file(s)`);
  check('built bundle contains float speed', bundle.includes('very_fast') && bundle.includes('1.7') && bundle.includes('2.9'), 'very_fast / 1.7 / 2.9 present');
  check('built bundle contains the Malayalam motto', bundle.includes('വെയ്ക്കെടാ വെടി'));
  check('built bundle contains the pinned-balloon logic', bundle.includes('pinnedDishId'));
  check('built bundle has no old motto', !bundle.includes('Pop a balloon, save your serving'));
}

(async () => {
  await freshDbRun();
  await legacyDbRun();
  await timingAndBundleChecks();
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
