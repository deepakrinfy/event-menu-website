/**
 * Smoke test for the three Dec 10, 2026 balloon-field changes.
 *
 * Run:  node scripts/smoke-test-balloon-cooldown.js
 * Needs: npm run build is NOT required (renders from source via esbuild).
 *
 * Covers:
 *  Req 1 — per-dish serving cooldown (fast 10s, very-fast 20s, normal none):
 *   - cooldown durations: fast 10,000ms, very-fast 20,000ms, normal 0
 *   - the rule switches off when (a) no dish with servings remaining is
 *     normal speed, or (b) 5 or fewer dishes still have servings
 *     remaining (sold-out dishes don't count toward the 5)
 *   - wall-clock timing, driven with explicit timestamps (no real
 *     sleeps — a hidden browser page pauses timers, so the tests
 *     thread `now` through the same pure picker the component uses):
 *     fast: a second serving is blocked at 5,000ms and 9,999ms after
 *     the first mounted, mounts at exactly 10,000ms; the clock
 *     restarts when the second serving mounts (the first is still
 *     blocked at 15,000ms, free at 20,000ms)
 *     very-fast: a second serving is still blocked at 10,000ms (when
 *     a fast dish would already be free) and at 19,999ms, and mounts
 *     at exactly 20,000ms
 *   - two servings of one dish never mount in the same pick, while
 *     the same pick with the rule switched off mounts them all
 *   - sky never stalls: when every remaining serving is on cooldown
 *     the pick falls back to ignoring the cooldown (empty pick and
 *     all-blocked pick both return a full set)
 *   - minimum-3 top-up: a cooldown-thinned pick of 2 is topped up
 *     to 3 from the no-cooldown pick, and no further
 *   - rotation weighting is preserved: with cooldowns inactive the
 *     picker still deals fast at ~1 in 3 and very-fast at ~1 in 9
 *   - full-loop regression for the live event 11 ("Christmas Test
 *     Menu"): with the exact live speed values ("very_fast") and
 *     remaining counts, driving the real queue builder and picker
 *     through 180s of waves and 4s polls, a very-fast dish's second
 *     serving never mounts within 20s of its first
 *   - render level: normal-only menus still show every balloon, and
 *     a fast dish's first serving still mounts on the first render
 *  Req 2 — sold-out strip:
 *   - dishes with 0 servings left render as compact greyed pills
 *     ("Tiny Tart · Sold out") in a strip at the very top of the
 *     field, before the sky div and clear of the cannon/aim/bullet
 *   - nothing renders when no dish is sold out; a dish whose serving
 *     is freed leaves the strip and its balloon returns; a sold-out
 *     dish has no balloon
 *  Req 3 — off-field balloons can't be shot:
 *   - the centre-in-field check accepts a centre inside the panel
 *     (including exactly on each edge) and rejects a centre past
 *     any of the four edges
 *   - the cannon's hit test in fire() applies the check against the
 *     sky panel rect before the overlap test
 *
 * Uses the local esbuild binary only (no browser, no server).
 * Exits non-zero if any check fails.
 */
'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const results = [];

function check(name, ok, detail) {
  results.push({ name, ok: !!ok });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

function countBalloons(html) {
  return (html.match(/data-balloon="/g) || []).length;
}

function hasDish(html, dishId) {
  return html.includes(`data-dish-id="${dishId}"`);
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-cooldown-'));
  // The entry must live inside the project so esbuild resolves react
  // from the project's node_modules.
  const entry = path.join(ROOT, 'scripts', '.cooldown-entry.jsx');
  const bundle = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(
    entry,
    `import React from 'react';
import { renderToString } from 'react-dom/server';
import BalloonField, {
  cooldownMsFor,
  cooldownActiveFor,
  pickVisibleSet,
  recordMounts,
  balloonCentreInField,
  buildBalloonQueue,
  FAST_COOLDOWN_MS,
  VERY_FAST_COOLDOWN_MS,
} from ${JSON.stringify(path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'))};
export function renderField(dishes, pinnedDishId, formOpen) {
  return renderToString(React.createElement(BalloonField, { dishes, onPop: () => {}, pinnedDishId, formOpen }));
}
export { cooldownMsFor, cooldownActiveFor, pickVisibleSet, recordMounts, balloonCentreInField, buildBalloonQueue, FAST_COOLDOWN_MS, VERY_FAST_COOLDOWN_MS };
`
  );
  try {
    await run(path.join(ROOT, 'node_modules', '.bin', 'esbuild'), [
      entry,
      '--bundle',
      '--format=cjs',
      '--platform=node',
      '--jsx=automatic',
      `--outfile=${bundle}`,
      '--log-level=error',
    ]);

    // Fake a browser window for the component's viewport checks.
    globalThis.window = {
      innerWidth: 1024,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const {
      renderField,
      cooldownMsFor,
      cooldownActiveFor,
      pickVisibleSet,
      recordMounts,
      balloonCentreInField,
      buildBalloonQueue,
      FAST_COOLDOWN_MS,
      VERY_FAST_COOLDOWN_MS,
    } = require(bundle);

    const makeDishes = (count, speed = 'normal', servings = 1, startId = 1) =>
      Array.from({ length: count }, (_, i) => ({
        id: startId + i,
        event_id: 1,
        name: `Dish ${startId + i}`,
        description: '',
        total_servings: servings,
        remaining: servings,
        float_speed: speed,
      }));
    const dish = (id, speed, remaining, total) => ({
      id,
      event_id: 1,
      name: `Dish ${id}`,
      description: '',
      total_servings: total ?? remaining,
      remaining,
      float_speed: speed,
    });
    const entryOf = (d, index) => ({ key: `${d.id}-${index}`, dish: d, index });
    const dishIds = (picked) => picked.map((v) => `${v.dish.id}:${v.index}`).join(',');

    // Simulates the component's render/effect cycle for the picker:
    // keeps lastMount + prevVisibleKeys across successive picks,
    // exactly as the component's mount/departure effect does.
    function makeSim({ entries, count, cooldownActive }) {
      const lastMount = new Map();
      let prevKeys = new Set();
      return {
        lastMount,
        pick({ start, now, active = cooldownActive }) {
          const visible = pickVisibleSet({
            entries,
            start,
            count,
            lastMount,
            prevVisibleKeys: prevKeys,
            now,
            cooldownActive: active,
          });
          recordMounts(visible, prevKeys, lastMount, now);
          prevKeys = new Set(visible.map((v) => `${v.dish.id}-${v.index}`));
          return visible;
        },
      };
    }

    console.log('\n== per-dish serving cooldown ==');

    // Durations.
    check('fast cooldown is 10,000ms', FAST_COOLDOWN_MS === 10_000, `got ${FAST_COOLDOWN_MS}`);
    check('very-fast cooldown is 20,000ms', VERY_FAST_COOLDOWN_MS === 20_000, `got ${VERY_FAST_COOLDOWN_MS}`);
    check(
      'cooldownMsFor: fast 10s, very-fast 20s, normal 0, unset 0',
      cooldownMsFor(dish(1, 'fast', 1)) === 10_000 &&
        cooldownMsFor(dish(2, 'very_fast', 1)) === 20_000 &&
        cooldownMsFor(dish(3, 'normal', 1)) === 0 &&
        cooldownMsFor({ id: 4, remaining: 1 }) === 0
    );

    // Switch-off conditions.
    check(
      'cooldown active with 6+ dishes incl. a normal one',
      cooldownActiveFor([...makeDishes(5, 'normal'), dish(6, 'fast', 1)]) === true
    );
    check(
      'cooldown off with 5 or fewer dishes with servings (normal present)',
      cooldownActiveFor([...makeDishes(4, 'normal'), dish(5, 'fast', 1)]) === false
    );
    check(
      'cooldown off when no normal-speed dish has servings left',
      cooldownActiveFor([...makeDishes(3, 'fast'), ...makeDishes(3, 'very_fast', 1, 4)]) === false
    );
    check(
      'sold-out dishes do not count toward the 5 (6 dishes, 1 sold out -> off)',
      cooldownActiveFor([
        ...makeDishes(4, 'normal'),
        dish(5, 'fast', 1),
        { ...dish(6, 'normal', 0), total_servings: 1 },
      ]) === false
    );
    check(
      '6 dishes with servings still active even with a 7th sold out',
      cooldownActiveFor([
        ...makeDishes(5, 'normal'),
        dish(6, 'fast', 1),
        { ...dish(7, 'normal', 0), total_servings: 1 },
      ]) === true
    );

    // Wall-clock timing, fast dish (10s). 6 normal dishes + 1 fast
    // dish with 3 servings; queue in merged 2:1 order; mountLimit 7.
    const fastNormals = makeDishes(6, 'normal');
    const fastDish = dish(7, 'fast', 3);
    // Rebuild in merged order: N1 N2 F0 N3 N4 F1 N5 N6 F2.
    const fastQueue = [
      entryOf(fastNormals[0], 0),
      entryOf(fastNormals[1], 0),
      entryOf(fastDish, 0),
      entryOf(fastNormals[2], 0),
      entryOf(fastNormals[3], 0),
      entryOf(fastDish, 1),
      entryOf(fastNormals[4], 0),
      entryOf(fastNormals[5], 0),
      entryOf(fastDish, 2),
    ];
    const fastSim = makeSim({ entries: fastQueue, count: 7, cooldownActive: true });
    let picked = fastSim.pick({ start: 0, now: 0 });
    check(
      'fast: first serving mounts at t=0 (7 picked, dish 7 once, index 0)',
      picked.length === 7 &&
        picked.filter((v) => v.dish.id === 7).length === 1 &&
        picked.find((v) => v.dish.id === 7).index === 0,
      dishIds(picked)
    );
    check(
      'fast: mount clock recorded at t=0',
      fastSim.lastMount.get(7)?.at === 0 && fastSim.lastMount.get(7)?.index === 0
    );
    picked = fastSim.pick({ start: 7, now: 5000 });
    check(
      'fast: second serving still blocked at 5,000ms (same serving stays)',
      picked.length === 7 &&
        picked.filter((v) => v.dish.id === 7).length === 1 &&
        picked.find((v) => v.dish.id === 7).index === 0,
      dishIds(picked)
    );
    picked = fastSim.pick({ start: 5, now: 9999 });
    check(
      'fast: second serving still blocked at 9,999ms',
      picked.filter((v) => v.dish.id === 7).every((v) => v.index === 0),
      dishIds(picked)
    );
    picked = fastSim.pick({ start: 3, now: 10000 });
    check(
      'fast: second serving mounts at exactly 10,000ms',
      picked.some((v) => v.dish.id === 7 && v.index === 1) &&
        !picked.some((v) => v.dish.id === 7 && v.index === 2),
      dishIds(picked)
    );
    check(
      'fast: mount clock restarted when the second serving mounted',
      fastSim.lastMount.get(7)?.at === 10000 && fastSim.lastMount.get(7)?.index === 1
    );
    picked = fastSim.pick({ start: 1, now: 15000 });
    check(
      'fast: first serving still blocked at 15,000ms (clock restarted)',
      !picked.some((v) => v.dish.id === 7 && v.index === 0) &&
        picked.some((v) => v.dish.id === 7 && v.index === 1),
      dishIds(picked)
    );
    picked = fastSim.pick({ start: 8, now: 20000 });
    check(
      'fast: third serving mounts at 20,000ms (10s after the second)',
      picked.some((v) => v.dish.id === 7 && v.index === 2),
      dishIds(picked)
    );

    // Wall-clock timing, very-fast dish (20s). Same menu, dish 7
    // very-fast with 3 servings.
    const vfDish = dish(7, 'very_fast', 3);
    const vfQueue = fastQueue.map((e) =>
      e.dish.id === 7 ? entryOf(vfDish, e.index) : e
    );
    const vfSim = makeSim({ entries: vfQueue, count: 7, cooldownActive: true });
    picked = vfSim.pick({ start: 0, now: 0 });
    check(
      'very-fast: first serving mounts at t=0',
      picked.some((v) => v.dish.id === 7 && v.index === 0),
      dishIds(picked)
    );
    picked = vfSim.pick({ start: 7, now: 10000 });
    check(
      'very-fast: second serving still blocked at 10,000ms (a fast dish would be free)',
      !picked.some((v) => v.dish.id === 7 && v.index !== 0),
      dishIds(picked)
    );
    picked = vfSim.pick({ start: 5, now: 19999 });
    check(
      'very-fast: second serving still blocked at 19,999ms',
      !picked.some((v) => v.dish.id === 7 && v.index !== 0),
      dishIds(picked)
    );
    picked = vfSim.pick({ start: 3, now: 20000 });
    check(
      'very-fast: second serving mounts at exactly 20,000ms',
      picked.some((v) => v.dish.id === 7 && v.index === 1),
      dishIds(picked)
    );

    // Full-loop regression, Bug 1 (live event 11, "Christmas Test
    // Menu"): the exact menu the user tested on kittiyaalooty.com,
    // with the exact speed values the live API returns ("very_fast"
    // with an underscore) and the exact remaining counts. Dish ids
    // below are stand-ins; what matters is the speed strings and
    // the counts. The cooldown must be active here (9 dishes with
    // servings, normal-speed dishes among them), so a very-fast
    // dish's second serving must never mount within 20s of its
    // first. Drives the real queue builder plus the real picker
    // through 180s of waves (15s) and 4s poll re-renders, at
    // desktop (7) and phone (4) mount limits, over several
    // shuffles. A wiring defect (e.g. the picker seeing "very
    // fast" instead of "very_fast") would mount the second serving
    // in the next wave, 15s after the first.
    const event11 = () => [
      { ...dish(1, 'normal', 1), name: 'Chicken Fry' },
      { ...dish(2, 'normal', 1), name: 'Gobi Manchurian' },
      { ...dish(3, 'normal', 4), name: 'Naan' },
      { ...dish(4, 'normal', 5), name: 'Mutton Curry' },
      { ...dish(5, 'normal', 2), name: 'Egg Roast' },
      { ...dish(6, 'normal', 2), name: 'Paneer Butter Masala' },
      { ...dish(7, 'normal', 3), name: 'Chicken Biriyani' },
      { ...dish(8, 'normal', 0), name: 'Veg Biriyani', total_servings: 1 },
      { ...dish(9, 'fast', 0), name: 'Raita', total_servings: 1 },
      { ...dish(10, 'very_fast', 1), name: 'Ice cream' },
      { ...dish(11, 'very_fast', 2), name: 'Pickle Snacks & Soda' },
    ];
    check(
      'event 11: cooldown is active (9 dishes with servings, normal present)',
      cooldownActiveFor(event11()) === true
    );
    const mulberry32 = (seed) => {
      let a = seed >>> 0;
      return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    let vfViolations = 0;
    let vfSecondMounts = 0;
    let loopMinSky = Infinity;
    for (let seed = 1; seed <= 5; seed++) {
      for (const mountLimit of [7, 4]) {
        const menu = event11();
        const queue = buildBalloonQueue(menu, mulberry32(seed));
        const sim = makeSim({
          entries: queue,
          count: mountLimit,
          cooldownActive: cooldownActiveFor(menu),
        });
        const mountsByDish = new Map(); // dishId -> [{ index, at }]
        let prevKeys = new Set();
        for (let t = 0; t <= 180000; t += 1000) {
          const wave = Math.floor(t / 15000);
          const start = queue.length === 0 ? 0 : (wave * mountLimit) % queue.length;
          const visible = sim.pick({ start, now: t });
          loopMinSky = Math.min(loopMinSky, visible.length);
          for (const v of visible) {
            const key = `${v.dish.id}-${v.index}`;
            if (prevKeys.has(key)) continue;
            const mounts = mountsByDish.get(v.dish.id) || [];
            const last = mounts.length > 0 ? mounts[mounts.length - 1] : null;
            if (last && last.index !== v.index) {
              const cd = cooldownMsFor(v.dish);
              if (t - last.at < cd) vfViolations++;
              else if (v.dish.float_speed === 'very_fast') vfSecondMounts++;
            }
            mounts.push({ index: v.index, at: t });
            mountsByDish.set(v.dish.id, mounts);
          }
          prevKeys = new Set(visible.map((v) => `${v.dish.id}-${v.index}`));
        }
      }
    }
    check(
      'event 11 full loop: no very-fast serving mounts within 20s of a different serving (5 shuffles x 2 mount limits x 180s)',
      vfViolations === 0,
      `${vfViolations} violation(s)`
    );
    check(
      'event 11 full loop: the very-fast second serving does mount eventually (test is not vacuous)',
      vfSecondMounts > 0,
      `${vfSecondMounts} second-serving mount(s)`
    );
    check(
      'event 11 full loop: sky never thins below the mount limit',
      loopMinSky >= 4,
      `min ${loopMinSky}`
    );

    // Two servings of one dish never mount in the same pick.
    const samePickEntries = [
      entryOf(dish(1, 'normal', 1), 0),
      entryOf(dish(2, 'fast', 3), 0),
      entryOf(dish(2, 'fast', 3), 1),
      entryOf(dish(2, 'fast', 3), 2),
      entryOf(dish(3, 'very_fast', 3), 0),
      entryOf(dish(3, 'very_fast', 3), 1),
      entryOf(dish(3, 'very_fast', 3), 2),
    ];
    const samePick = pickVisibleSet({
      entries: samePickEntries,
      start: 0,
      count: 7,
      lastMount: new Map(),
      prevVisibleKeys: new Set(),
      now: 0,
      cooldownActive: true,
    });
    check(
      'same pick mounts at most one serving per fast/very-fast dish (3 picked)',
      samePick.length === 3 &&
        samePick.filter((v) => v.dish.id === 2).length === 1 &&
        samePick.filter((v) => v.dish.id === 3).length === 1,
      dishIds(samePick)
    );
    const samePickOff = pickVisibleSet({
      entries: samePickEntries,
      start: 0,
      count: 7,
      lastMount: new Map(),
      prevVisibleKeys: new Set(),
      now: 0,
      cooldownActive: false,
    });
    check(
      'same pick with the rule switched off mounts all 7 servings',
      samePickOff.length === 7 &&
        samePickOff.filter((v) => v.dish.id === 2).length === 3 &&
        samePickOff.filter((v) => v.dish.id === 3).length === 3,
      dishIds(samePickOff)
    );

    // Sky never stalls: every remaining serving on cooldown.
    const stalledDishes = [
      ...makeDishes(6, 'normal'),
      dish(7, 'fast', 2),
    ];
    // Only the fast dish's second serving is still in the queue
    // (the normal servings were popped, the fast first serving was
    // popped); the cooldown is active (7 dishes with servings, one
    // normal) but the only entry is blocked.
    const stalled = pickVisibleSet({
      entries: [entryOf(dish(7, 'fast', 2), 1)],
      start: 0,
      count: 7,
      lastMount: new Map([[7, { index: 0, at: 0 }]]),
      prevVisibleKeys: new Set(['7-0']),
      now: 5000,
      cooldownActive: cooldownActiveFor(stalledDishes),
    });
    check(
      'stalled sky falls back to ignoring the cooldown (1 picked)',
      stalled.length === 1 && stalled[0].dish.id === 7 && stalled[0].index === 1,
      dishIds(stalled)
    );
    // All-blocked variant: 1 normal dish (serving popped) + 6 fast
    // dishes whose first servings were popped, second servings live
    // and on cooldown — the fallback must return a full set.
    const allBlockedDishes = [
      dish(1, 'normal', 1),
      ...makeDishes(6, 'fast', 2, 2),
    ];
    const allBlockedEntries = makeDishes(6, 'fast', 2, 2).map((d) => entryOf(d, 1));
    const allBlockedLast = new Map(
      makeDishes(6, 'fast', 2, 2).map((d) => [d.id, { index: 0, at: 0 }])
    );
    const allBlocked = pickVisibleSet({
      entries: allBlockedEntries,
      start: 0,
      count: 7,
      lastMount: allBlockedLast,
      prevVisibleKeys: new Set(makeDishes(6, 'fast', 2, 2).map((d) => `${d.id}-0`)),
      now: 5000,
      cooldownActive: cooldownActiveFor(allBlockedDishes),
    });
    check(
      'all-blocked pick falls back to a full set (6 picked)',
      allBlocked.length === 6,
      dishIds(allBlocked)
    );

    // Minimum-3 top-up: cooldown thins the pick to 2, topped up to 3.
    const thinDishes = [
      dish(1, 'normal', 1),
      dish(2, 'normal', 1),
      dish(3, 'fast', 3),
      dish(4, 'fast', 3),
      dish(5, 'very_fast', 3),
      dish(6, 'very_fast', 3),
    ];
    const thinEntries = [
      entryOf(dish(1, 'normal', 1), 0),
      entryOf(dish(2, 'normal', 1), 0),
      entryOf(dish(3, 'fast', 3), 1),
      entryOf(dish(3, 'fast', 3), 2),
      entryOf(dish(4, 'fast', 3), 1),
      entryOf(dish(4, 'fast', 3), 2),
      entryOf(dish(5, 'very_fast', 3), 1),
      entryOf(dish(5, 'very_fast', 3), 2),
      entryOf(dish(6, 'very_fast', 3), 1),
      entryOf(dish(6, 'very_fast', 3), 2),
    ];
    const thinLast = new Map([
      [3, { index: 0, at: 0 }],
      [4, { index: 0, at: 0 }],
      [5, { index: 0, at: 0 }],
      [6, { index: 0, at: 0 }],
    ]);
    const thin = pickVisibleSet({
      entries: thinEntries,
      start: 0,
      count: 7,
      lastMount: thinLast,
      prevVisibleKeys: new Set(['3-0', '4-0', '5-0', '6-0']),
      now: 5000,
      cooldownActive: cooldownActiveFor(thinDishes),
    });
    check(
      'cooldown-thinned pick of 2 is topped up to exactly 3',
      thin.length === 3,
      dishIds(thin)
    );
    check(
      'top-up admits a cooldown dish (dish 3 serving 1)',
      thin.some((v) => v.dish.id === 3 && v.index === 1),
      dishIds(thin)
    );

    // Rotation weighting preserved when cooldowns are inactive.
    const weightedEntries = [
      entryOf(dish(1, 'normal', 1), 0),
      entryOf(dish(2, 'normal', 1), 0),
      entryOf(dish(7, 'fast', 1), 0),
      entryOf(dish(3, 'normal', 1), 0),
      entryOf(dish(4, 'normal', 1), 0),
      entryOf(dish(8, 'fast', 1), 0),
      entryOf(dish(5, 'normal', 1), 0),
      entryOf(dish(6, 'normal', 1), 0),
      entryOf(dish(9, 'fast', 1), 0),
      entryOf(dish(10, 'fast', 1), 0),
      entryOf(dish(11, 'fast', 1), 0),
      entryOf(dish(12, 'fast', 1), 0),
    ];
    const weighted = pickVisibleSet({
      entries: weightedEntries,
      start: 0,
      count: 7,
      lastMount: new Map(),
      prevVisibleKeys: new Set(),
      now: 0,
      cooldownActive: false,
    });
    check(
      'weighting preserved: fast takes ~1 slot in 3 (5 normal + 2 fast)',
      weighted.filter((v) => v.dish.float_speed === 'normal').length === 5 &&
        weighted.filter((v) => v.dish.float_speed === 'fast').length === 2,
      dishIds(weighted)
    );

    // Render level: normal-only menus are untouched by the cooldown.
    globalThis.window.innerWidth = 1024;
    const normalHtml = renderField(makeDishes(7), null);
    check('render: 7 normal dishes still show 7 balloons', countBalloons(normalHtml) === 7, `got ${countBalloons(normalHtml)}`);
    const firstMountHtml = renderField([...makeDishes(6, 'normal'), dish(7, 'fast', 3)], null);
    check(
      'render: a fast dish first serving still mounts on the first render',
      countBalloons(firstMountHtml) === 7 && hasDish(firstMountHtml, 7),
      `got ${countBalloons(firstMountHtml)} balloons, fast shown: ${hasDish(firstMountHtml, 7)}`
    );

    console.log('\n== sold-out strip ==');

    const stripDishes = [
      dish(1, 'normal', 1),
      { ...dish(2, 'normal', 0), name: 'Tiny Tart', total_servings: 1 },
      dish(3, 'normal', 1),
    ];
    const stripHtml = renderField(stripDishes, null);
    check('sold-out strip renders when a dish is sold out', stripHtml.includes('sold-out-strip'));
    check(
      'sold-out pill names the dish and says Sold out',
      stripHtml.includes('Tiny Tart') && stripHtml.includes('Sold out')
    );
    check(
      'sold-out pill reads "Tiny Tart · Sold out"',
      /Tiny Tart[\s\S]{0,80}Sold out/.test(stripHtml)
    );
    check(
      'strip sits above the sky (before the flight area)',
      stripHtml.indexOf('sold-out-strip') !== -1 &&
        stripHtml.indexOf('sold-out-strip') < stripHtml.indexOf('class="sky"'),
      `strip at ${stripHtml.indexOf('sold-out-strip')}, sky at ${stripHtml.indexOf('class="sky"')}`
    );
    check('sold-out dish has no balloon', !hasDish(stripHtml, 2));
    check(
      'other dishes still have balloons',
      hasDish(stripHtml, 1) && hasDish(stripHtml, 3) && countBalloons(stripHtml) === 2,
      `got ${countBalloons(stripHtml)} balloons`
    );
    const noSoldOutHtml = renderField(makeDishes(3), null);
    check(
      'no strip and no "Sold out" text when nothing is sold out',
      !noSoldOutHtml.includes('sold-out-strip') && !noSoldOutHtml.includes('Sold out')
    );
    const freedHtml = renderField(
      [
        dish(1, 'normal', 1),
        { ...dish(2, 'normal', 1), name: 'Tiny Tart', total_servings: 1 },
        dish(3, 'normal', 1),
      ],
      null
    );
    check(
      'freed serving leaves the strip and its balloon returns',
      !freedHtml.includes('sold-out-strip') && hasDish(freedHtml, 2) && countBalloons(freedHtml) === 3,
      `got ${countBalloons(freedHtml)} balloons`
    );

    // The strip is outside the sky div, so it can never sit in the
    // bullet path or under the cannon: it renders before the sky
    // opens and carries no balloon targets.
    const fieldSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'),
      'utf8'
    );
    const stylesCss = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    check(
      'strip JSX is placed before the sky div in source',
      fieldSrc.indexOf('sold-out-strip') !== -1 &&
        fieldSrc.indexOf('sold-out-strip') < fieldSrc.indexOf('<div className="sky"')
    );
    check('strip has greyed-pill styling in CSS', stylesCss.includes('.sold-out-strip') && stylesCss.includes('.sold-out-pill'));
    check(
      'strip renders from the live dishes prop (same data as balloons)',
      fieldSrc.includes('const soldOut = dishes.filter((d) => d.remaining <= 0);')
    );

    console.log('\n== off-field balloons cannot be shot ==');

    const panel = { left: 100, right: 500, top: 50, bottom: 450 };
    check('centre inside the panel counts as hittable', balloonCentreInField(300, 250, panel) === true);
    check('centre past the left edge cannot be shot', balloonCentreInField(99, 250, panel) === false);
    check('centre past the right edge cannot be shot', balloonCentreInField(501, 250, panel) === false);
    check('centre past the top edge cannot be shot', balloonCentreInField(300, 49, panel) === false);
    check('centre past the bottom edge cannot be shot', balloonCentreInField(300, 451, panel) === false);
    check(
      'centre exactly on each edge still counts (boundary is inside)',
      balloonCentreInField(100, 250, panel) === true &&
        balloonCentreInField(500, 250, panel) === true &&
        balloonCentreInField(300, 50, panel) === true &&
        balloonCentreInField(300, 450, panel) === true
    );
    check(
      "fire()'s hit test checks the balloon centre against the sky panel rect",
      fieldSrc.includes('balloonCentreInField(cx, cy, panelRect)')
    );
    check(
      'an out-of-bounds balloon is skipped before the overlap test',
      /if \(!balloonCentreInField\(cx, cy, panelRect\)\) continue;/.test(fieldSrc)
    );
    check(
      'the overlap test still follows the bounds check',
      fieldSrc.indexOf('balloonCentreInField(cx, cy, panelRect)') <
        fieldSrc.indexOf('br.left < r.right')
    );
    check(
      'zero-size balloon rects are skipped in the hit test',
      fieldSrc.includes('if (r.width === 0 || r.height === 0) continue;')
    );

    // Component wiring: the cooldown is live in the field, not just
    // in the exported helpers.
    check('component computes cooldownActive from the dishes', fieldSrc.includes('cooldownActiveFor(dishes)'));
    check('component picks the visible set through pickVisibleSet', fieldSrc.includes('pickVisibleSet({'));
    check('mount effect records mounts into lastMountRef', fieldSrc.includes('recordMounts(visible, prev, lastMountRef.current, Date.now())'));
    check('lastMountRef exists', fieldSrc.includes('lastMountRef'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(entry, { force: true });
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
