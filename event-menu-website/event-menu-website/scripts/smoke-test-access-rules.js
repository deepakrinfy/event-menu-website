/**
 * Smoke test for the access rules (Dec 7, 2026): no public listing of
 * live events, guests only via their event-specific link, admin lists
 * only the events created with the entered email.
 *
 * Run:  node scripts/smoke-test-access-rules.js
 * Needs: npm run build to have been run first (checks the built bundle).
 *
 * Covers:
 *  - /api/state with no creator email returns no events; with another
 *    email returns none of the creator's events; with the creator's
 *    email returns only that creator's RELEASED events (locked ones
 *    stay hidden); email matching is case-insensitive
 *  - /api/admin/events with no creator email returns no events; with
 *    another email returns none; with the creator's email returns only
 *    that creator's events (locked and released); case-insensitive
 *  - /api/public-event by share token returns only that token's event
 *    and only once released: released -> 'released' with the event,
 *    locked -> 'not_released' with no event, unknown token or no token
 *    -> 'not_found' with no event
 *  - blank-creator events never leak: a released event inserted
 *    directly in the database with an empty creator_email appears in
 *    no /api/state or /api/admin/events response for any email, while
 *    its own share-token link still opens it (the link is the only way
 *    in)
 *  - the main page has no public listing: App.jsx has no getState call,
 *    no "Released events" list, no "See all released events" shortcut
 *    and no "All events" back link; it has a centered primary
 *    "Manage events" button and an "Open your event link" note
 *  - the built client bundle contains "Manage events" and
 *    "Open your event link" and no "See all released events"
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
const ALICE = 'alice@example.com';
const BOB = 'bob@example.com';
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

async function createEvent(base, name, creatorEmail) {
  const r = await req(base, '/api/events', {
    method: 'POST',
    body: JSON.stringify({ name, creatorEmail, pin: PIN }),
  });
  return r;
}

async function addDish(base, eventId, name) {
  return req(base, `/api/admin/events/${eventId}/dishes`, {
    method: 'POST',
    body: JSON.stringify({ pin: PIN, name, totalServings: 2 }),
  });
}

async function release(base, eventId) {
  return req(base, `/api/admin/events/${eventId}/release`, {
    method: 'POST',
    body: JSON.stringify({ pin: PIN, released: true }),
  });
}

function names(events) {
  return (events || []).map((e) => e.name).sort();
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-access-'));
  const dbFile = path.join(dir, 'test.db');
  const port = 3105;
  const base = `http://127.0.0.1:${port}`;
  const server = startServer(dbFile, port);
  try {
    check('server starts', await waitUp(base), server.out().trim().split('\n').pop());
    if (!(await waitUp(base))) return;

    // Alice: one released event (A), one locked event (B). Bob: one released (C).
    const evA = await createEvent(base, 'Alice Released', ALICE);
    check('create event A (alice)', evA.status === 201, `status ${evA.status}`);
    const idA = evA.data.event.id;
    const tokenA = evA.data.event.share_token;
    await addDish(base, idA, 'Dish A');
    await release(base, idA);

    const evB = await createEvent(base, 'Alice Locked', ALICE);
    const idB = evB.data.event.id;
    const tokenB = evB.data.event.share_token;
    await addDish(base, idB, 'Dish B');

    const evC = await createEvent(base, 'Bob Released', BOB);
    const idC = evC.data.event.id;
    const tokenC = evC.data.event.share_token;
    await addDish(base, idC, 'Dish C');
    await release(base, idC);

    console.log('\n== /api/state (released events, by creator email) ==');
    let r = await req(base, '/api/state');
    check('no email returns no events', r.status === 200 && names(r.data.events).length === 0, `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, '/api/state?creatorEmail=');
    check('empty email returns no events', names(r.data.events).length === 0);
    r = await req(base, '/api/state?creatorEmail=carol@example.com');
    check('other email returns no events', names(r.data.events).length === 0, `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/state?creatorEmail=${encodeURIComponent(ALICE)}`);
    check("creator's email returns only their released events", JSON.stringify(names(r.data.events)) === JSON.stringify(['Alice Released']), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, '/api/state?creatorEmail=ALICE%40EXAMPLE.COM');
    check('email match is case-insensitive', JSON.stringify(names(r.data.events)) === JSON.stringify(['Alice Released']), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/state?creatorEmail=${encodeURIComponent(BOB)}`);
    check("bob's email returns only bob's released event", JSON.stringify(names(r.data.events)) === JSON.stringify(['Bob Released']), `got ${JSON.stringify(names(r.data.events))}`);

    console.log('\n== /api/admin/events (admin list, by creator email) ==');
    r = await req(base, '/api/admin/events');
    check('no email returns no events', names(r.data.events).length === 0, `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, '/api/admin/events?creatorEmail=carol@example.com');
    check('other email returns no events', names(r.data.events).length === 0, `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/admin/events?creatorEmail=${encodeURIComponent(ALICE)}`);
    check("creator's email returns only their events (locked + released)", JSON.stringify(names(r.data.events)) === JSON.stringify(['Alice Locked', 'Alice Released']), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, '/api/admin/events?creatorEmail=ALICE%40EXAMPLE.COM');
    check('admin email match is case-insensitive', JSON.stringify(names(r.data.events)) === JSON.stringify(['Alice Locked', 'Alice Released']), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/admin/events?creatorEmail=${encodeURIComponent(BOB)}`);
    check("bob's email returns only bob's event", JSON.stringify(names(r.data.events)) === JSON.stringify(['Bob Released']), `got ${JSON.stringify(names(r.data.events))}`);

    console.log('\n== /api/public-event (guest link, share token only) ==');
    r = await req(base, `/api/public-event?token=${encodeURIComponent(tokenA)}`);
    check('released token returns that event only', r.data.status === 'released' && r.data.event && r.data.event.name === 'Alice Released', `status ${r.data.status}`);
    r = await req(base, `/api/public-event?token=${encodeURIComponent(tokenB)}`);
    check('locked token returns not_released, no event', r.data.status === 'not_released' && r.data.event === null, `status ${r.data.status}`);
    r = await req(base, '/api/public-event?token=does-not-exist');
    check('unknown token returns not_found, no event', r.data.status === 'not_found' && r.data.event === null, `status ${r.data.status}`);
    r = await req(base, '/api/public-event');
    check('no token returns not_found, no event', r.data.status === 'not_found' && r.data.event === null, `status ${r.data.status}`);
    r = await req(base, '/api/public-event?token=1');
    check('numeric id is not a token (not_found)', r.data.status === 'not_found' && r.data.event === null, `status ${r.data.status}`);
    void tokenC;

    console.log('\n== blank-creator events never leak ==');
    // A legacy released event with an empty creator email, inserted
    // directly in the database (the API never creates one).
    const blankToken = crypto.randomBytes(16).toString('base64url');
    const { DatabaseSync } = require('node:sqlite');
    const direct = new DatabaseSync(dbFile);
    const ins = direct.prepare(
      'INSERT INTO events (name, creator_email, pin_hash, share_token, released) VALUES (?, ?, ?, ?, 1)'
    );
    const info = ins.run('Blank Creator Event', '', 'x', blankToken);
    direct.prepare(
      'INSERT INTO dishes (event_id, name, description, total_servings, float_speed) VALUES (?, ?, ?, ?, ?)'
    ).run(Number(info.lastInsertRowid), 'Blank Dish', '', 2, 'normal');
    direct.close();

    r = await req(base, `/api/state?creatorEmail=${encodeURIComponent(ALICE)}`);
    check('blank-creator event not in alice state listing', !names(r.data.events).includes('Blank Creator Event'), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/state?creatorEmail=${encodeURIComponent(BOB)}`);
    check('blank-creator event not in bob state listing', !names(r.data.events).includes('Blank Creator Event'), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, '/api/state');
    check('blank-creator event not in no-email state listing', names(r.data.events).length === 0);
    r = await req(base, `/api/admin/events?creatorEmail=${encodeURIComponent(ALICE)}`);
    check('blank-creator event not in alice admin listing', !names(r.data.events).includes('Blank Creator Event'), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/admin/events?creatorEmail=${encodeURIComponent(BOB)}`);
    check('blank-creator event not in bob admin listing', !names(r.data.events).includes('Blank Creator Event'), `got ${JSON.stringify(names(r.data.events))}`);
    r = await req(base, `/api/public-event?token=${encodeURIComponent(blankToken)}`);
    check('blank-creator event still opens by its own link', r.data.status === 'released' && r.data.event && r.data.event.name === 'Blank Creator Event', `status ${r.data.status}`);

    console.log('\n== main page has no public listing (source) ==');
    const appSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'App.jsx'), 'utf8');
    check('App.jsx makes no getState call', !appSrc.includes('getState'));
    check('App.jsx has no "Released events" listing', !appSrc.includes('Released events'));
    check('App.jsx has no "See all released events" shortcut', !appSrc.includes('See all released events'));
    check('App.jsx has no "All events" back link', !appSrc.includes('All events'));
    check('App.jsx has a "Manage events" button', appSrc.includes('Manage events'));
    check('App.jsx has an "Open your event link" note', appSrc.includes('Open your event link'));
    const appText = appSrc.replace(/\s+/g, ' ');
    check('App.jsx says the link opens only that event', appText.includes("it&apos;s the only event this link opens"));
    check('App.jsx explains events are not listed', appText.includes("Events aren&apos;t listed here"));

    console.log('\n== built client bundle ==');
    const distDir = path.join(ROOT, 'client', 'dist', 'assets');
    const bundles = fs.existsSync(distDir)
      ? fs.readdirSync(distDir).filter((f) => f.endsWith('.js'))
      : [];
    check('client is built (a bundle exists)', bundles.length > 0, bundles.join(', ') || 'no dist/assets');
    if (bundles.length > 0) {
      const bundle = bundles.map((f) => fs.readFileSync(path.join(distDir, f), 'utf8')).join('\n');
      check('bundle contains "Manage events"', bundle.includes('Manage events'));
      check('bundle contains "Open your event link"', bundle.includes('Open your event link'));
      check('bundle has no "See all released events"', !bundle.includes('See all released events'));
    }
  } finally {
    await stopServer(server);
    fs.rmSync(dir, { recursive: true, force: true });
  }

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
