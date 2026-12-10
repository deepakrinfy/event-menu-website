/**
 * Smoke test for the balloon field's rendered behaviour (Dec 7, 2026).
 *
 * The other smoke script only checks API behaviour and source text; this
 * one actually renders BalloonField with react-dom/server and asserts on
 * the HTML, so the pinning and viewport-responsive counts are verified
 * in the real component code, not by grepping it.
 *
 * Run:  node scripts/smoke-test-balloon-field.js
 * Needs: npm run build is NOT required (renders from source via esbuild).
 *
 * Covers:
 *  - desktop (1024px): 7 dishes x 1 serving -> 7 balloons at a time
 *    (6 on-screen target + 1 spare, so at least 3 are always visible)
 *  - pinned dish: the pinned dish's balloon is in the sky in 20/20 renders
 *    even though only 7 of 8 dishes fit (the 8th would otherwise rotate out)
 *  - phone (360px): 4 balloons at a time (3 + spare), note says
 *    "4 balloons float at a time on this screen", balloons 64px wide
 *  - small tablet (600px): 5 balloons at a time (4 + spare)
 *  - the pinned balloon replaces (not adds to) the visible set, so the
 *    count stays at the per-screen cap
 *  - cannon-only popping: balloons render as plain <div role="img">
 *    targets (never <button>), with no tap/click-to-pop handler — the
 *    only popBalloon call site is the cannon's hit test in fire() — and
 *    the hint says tapping a balloon doesn't pop it
 *  - the cannon cannot fire while a sign-up form is open (the Fire
 *    button renders disabled and fire() returns early), so no shot
 *    can be in flight when a sign-up completes
 *  - no pausing: no animation-play-state: paused rule anywhere, and no
 *    copy claims hovering/touching pauses a balloon
 *  - lateral sweep: balloons carry --lateral-x/--lateral-duration/
 *    --lateral-delay, wide for normal dishes (>= 6px) and tiny for
 *    very-fast dishes (<= 4px)
 *  - fresh paths: the seed folds in a per-lap count and a return salt,
 *    bumped when a balloon leaves the sky
 *  - no-immediate-repeat path rule (Dec 10, Bug 2): a balloon's path is
 *    its lane slot, and the sky deals one more lane than balloons, so
 *    a balloon finishing a lap moves into the empty lane — never the
 *    lane it just flew. laneStartFor puts successive laps a whole
 *    lane apart (>8pp observed start difference); assignSlotsForVisible
 *    deals unique slots with one left free and never re-deals a dish
 *    its last lane unless another dish has flown it since;
 *    dealSlotForLap prefers a released lane and falls back to any
 *    free lane so the sky never stalls; a 200-lap simulation holds
 *    one-balloon-per-lane and different-lane successive laps; the
 *    rendered --leftA starts are all a lane apart
 *  - speed weighting: with 6 normal + 6 fast dishes (1 serving each),
 *    the desktop visible set is 5 normal + 2 fast (fast takes about
 *    one slot in three); with 6 normal + 6 fast + 6 very-fast dishes,
 *    the first screen is still 5 normal + 2 fast + 0 very-fast —
 *    very-fast takes only one slot in nine, so it never crowds the
 *    first screen while slower tiers remain; with only very-fast
 *    dishes left, they fill every slot at full frequency
 *  - few servings: 2 servings show 2 balloons, never more than exist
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

// Map of data-dish-id -> balloon style string, for per-balloon assertions.
function balloonStyles(html) {
  const out = new Map();
  const re = /data-dish-id="(\d+)" style="([^"]*)"/g;
  let m;
  while ((m = re.exec(html))) out.set(Number(m[1]), m[2]);
  return out;
}

function styleVar(style, name) {
  const m = new RegExp(`${name}:([\\d.]+)px`).exec(style || '');
  return m ? parseFloat(m[1]) : null;
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-render-'));
  // The entry must live inside the project so esbuild resolves react
  // from the project's node_modules.
  const entry = path.join(ROOT, 'scripts', '.render-entry.jsx');
  const bundle = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(
    entry,
    `import React from 'react';
import { renderToString } from 'react-dom/server';
import BalloonField, {
  pathSeedFor,
  laneStartFor,
  dealSlotForLap,
  assignSlotsForVisible,
  buildBalloonQueue,
} from ${JSON.stringify(path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'))};
export function renderField(dishes, pinnedDishId, formOpen) {
  return renderToString(React.createElement(BalloonField, { dishes, onPop: () => {}, pinnedDishId, formOpen }));
}
export { pathSeedFor, laneStartFor, dealSlotForLap, assignSlotsForVisible, buildBalloonQueue };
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
    const { renderField, pathSeedFor, laneStartFor, dealSlotForLap, assignSlotsForVisible, buildBalloonQueue } = require(bundle);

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

    const dishes = makeDishes(7);

    console.log('\n== balloon field rendering ==');

    // Desktop: 7 at a time (6 target + 1 spare).
    globalThis.window.innerWidth = 1024;
    const desktopHtml = renderField(dishes, null);
    check('desktop shows 7 balloons at a time (6 + spare)', countBalloons(desktopHtml) === 7, `got ${countBalloons(desktopHtml)}`);
    check('desktop note states 7 per screen', desktopHtml.includes('7 balloons float at a time on this screen'));

    // Pinned: dish 8 must be in the sky in every render, even though
    // only 7 of 8 dishes fit on screen at once.
    const dishes8 = makeDishes(8);
    let pinnedHits = 0;
    let pinnedCountsOk = true;
    for (let i = 0; i < 20; i++) {
      const html = renderField(dishes8, 8);
      if (hasDish(html, 8)) pinnedHits += 1;
      if (countBalloons(html) !== 7) pinnedCountsOk = false;
    }
    check('pinned dish stays in the sky (20/20 renders)', pinnedHits === 20, `${pinnedHits}/20`);
    check('pinned balloon replaces, not adds (still 7)', pinnedCountsOk);

    // Phone: 4 at a time (3 + spare), balloons shrunk to 64px.
    globalThis.window.innerWidth = 360;
    const phoneHtml = renderField(dishes, null);
    check('phone shows 4 balloons at a time (3 + spare)', countBalloons(phoneHtml) === 4, `got ${countBalloons(phoneHtml)}`);
    check('phone note states 4 per screen', phoneHtml.includes('4 balloons float at a time on this screen'));
    check(
      'very narrow phone balloons are 64px wide',
      (phoneHtml.match(/width:64px/g) || []).length === 4,
      `got ${(phoneHtml.match(/width:64px/g) || []).length} 64px balloons`
    );

    // Small tablet: 5 at a time (4 + spare).
    globalThis.window.innerWidth = 600;
    const tabletHtml = renderField(dishes, null);
    check('small tablet shows 5 balloons at a time (4 + spare)', countBalloons(tabletHtml) === 5, `got ${countBalloons(tabletHtml)}`);
    check('tablet note states 5 per screen', tabletHtml.includes('5 balloons float at a time on this screen'));

    // Few servings: never more balloons than servings exist.
    globalThis.window.innerWidth = 1024;
    const twoHtml = renderField(makeDishes(2), null);
    check('2 servings show exactly 2 balloons', countBalloons(twoHtml) === 2, `got ${countBalloons(twoHtml)}`);
    check('2-serving note states 2 per screen', twoHtml.includes('2 balloons float at a time on this screen'));

    // Cannon-only popping: balloons are plain non-interactive targets.
    check('balloons render as div role="img"', desktopHtml.includes('role="img"'));
    check('no balloon renders as a button', !/<button[^>]*data-balloon/.test(desktopHtml));
    check(
      'balloon label says fire the cannon at it',
      desktopHtml.includes('fire the cannon at it to reserve a serving')
    );
    check(
      'hint says tapping a balloon doesn\'t pop it',
      desktopHtml.includes('only a cannon hit does')
    );
    const fieldSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'),
      'utf8'
    );
    check('no tap/click-to-pop handler in source', !fieldSrc.includes('onClick={() => popBalloon'));
    const popCalls = (fieldSrc.match(/popBalloon\(/g) || []).length;
    check(
      'only one popBalloon call site (cannon hit test)',
      popCalls === 2,
      `popBalloon( appears ${popCalls}x (definition + 1 call)`
    );
    check('no "Tapping a balloon also pops it" in source', !fieldSrc.includes('Tapping a balloon also pops it'));
    check('no "tap or shoot" / "tap/shoot" copy in source', !/tap or shoot|tap\/shoot/.test(fieldSrc));

    // No pausing: nothing may freeze a balloon on touch or hover.
    const stylesCss = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    check('no animation-play-state: paused rule in CSS', !stylesCss.includes('animation-play-state: paused'));
    check('no "pauses its rise" copy in BalloonField', !fieldSrc.includes('pauses its rise'));
    check('no "pauses its rise" copy in CSS', !stylesCss.includes('pauses its rise'));
    check('no pause-on-hover claim in README', !fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8').includes('pauses it so the cannon'));
    check('no-pause statement in BalloonField comment', fieldSrc.includes('Nothing pauses a balloon'));

    // Lateral sweep: balloons carry the lateral vars, wide for normal
    // dishes and tiny for very-fast dishes.
    check('CSS has balloon-lateral keyframes', stylesCss.includes('@keyframes lateral'));
    check('balloon animation includes the lateral sweep', /animation:[^;]*lateral/.test(stylesCss));
    const mixedHtml = renderField(
      [
        { id: 1, event_id: 1, name: 'Slow', description: '', total_servings: 1, remaining: 1, float_speed: 'normal' },
        { id: 2, event_id: 1, name: 'Zippy', description: '', total_servings: 1, remaining: 1, float_speed: 'very_fast' },
      ],
      null
    );
    const styles = balloonStyles(mixedHtml);
    const normalLateral = styleVar(styles.get(1), '--lateral-x');
    const fastLateral = styleVar(styles.get(2), '--lateral-x');
    check(
      'normal balloon has a wide lateral sweep (>= 6px)',
      normalLateral !== null && normalLateral >= 6,
      `got ${normalLateral}px`
    );
    check(
      'very-fast balloon has barely any lateral sweep (<= 4px)',
      fastLateral !== null && fastLateral <= 4,
      `got ${fastLateral}px`
    );
    check(
      'balloons carry lateral duration/delay vars',
      [...styles.values()].every((s) => s.includes('--lateral-duration') && s.includes('--lateral-delay'))
    );

    // Fresh paths: the seed folds in a per-lap count and a return salt.
    check('lap counter ref exists', fieldSrc.includes('lapsRef'));
    check('return-salt ref exists', fieldSrc.includes('pathSaltsRef'));
    check('lap handler listens for rise-loop iterations', fieldSrc.includes("e.animationName !== 'rise'"));
    check('seed folds in the lap count', fieldSrc.includes('lap * 7919'));
    check('seed folds in the return salt', fieldSrc.includes('salt * 31337'));
    check('salt bumps when a balloon leaves the sky', fieldSrc.includes('pathSaltsRef.current.set'));
    // No-repeat wiring (Dec 10, Bug 2): the lane slot is the path.
    check(
      'slot refs exist (slotByKey, lastPathByDish, pathLastDish)',
      fieldSrc.includes('slotByKeyRef') &&
        fieldSrc.includes('lastPathByDishRef') &&
        fieldSrc.includes('pathLastDishRef')
    );
    check('render deals lane slots for the visible set', fieldSrc.includes('assignSlotsForVisible('));
    check('sky deals one more lane than balloons', fieldSrc.includes('const slotCount = visible.length + 1;'));
    check(
      'render seeds the path from the dealt slot',
      fieldSrc.includes('pathSeedFor({ dishId: b.dish.id, index: b.index, slot, lap, salt })')
    );
    check(
      'render starts the balloon from its slot lane',
      fieldSrc.includes('laneStartFor({ seed, slot, slotCount, skyWidth, size })')
    );
    check('lap handler moves the balloon into a free lane', fieldSrc.includes('dealSlotForLap({'));
    check('departed balloons free their lane slot', fieldSrc.includes('slotByKeyRef.current.delete(key);'));

    // Per-lap re-deal (Dec 9, Dish 5 repeating its route): merely
    // updating the running animation's CSS variables left a balloon
    // tracing its first route every lap — worst for a lone balloon
    // that never rotates out, which was also pinned to the panel's
    // centre line by a start spot dealt only ±1% around the lane
    // centre. Every lap and every return now remounts the balloon
    // (its key carries the lap count and return salt) so the rise
    // restarts with a freshly dealt path, the start is re-dealt
    // across the lane's whole slack, and the drift cap accounts for
    // the start offset.
    check(
      'balloon key carries lap and return salt (remount per lap)',
      fieldSrc.includes('key={`${entryKey}:${lap}:${salt}`}')
    );
    check(
      'cannon hit test still reads the plain entry key',
      fieldSrc.includes('data-balloon={entryKey}')
    );
    check(
      'start spot is re-dealt across the lane slack',
      fieldSrc.includes('const startJitterPx =') &&
        fieldSrc.includes('(laneSlackPx / 2) * 0.55')
    );
    check(
      'drift cap subtracts the start offset',
      fieldSrc.includes('laneSlackPx / 2 - 2 - Math.abs(startJitterPx)')
    );
    check(
      'mid-pop balloon is exempt from the lap remount',
      /if \(popped\.has\(entryKey\)\) return;/.test(fieldSrc)
    );

    // Deterministic replay of the seed math: a lone very-fast dish
    // (Dish 5, 1 serving — the reported case) on a 390px phone
    // panel, laps 0–9. Replicates the component's rand01 + lane math
    // exactly; the source checks above pin those formulas in place.
    const replayRand01 = (seed) => {
      const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    const replayPath = (dishId, index, slot, lap, salt, skyWidth, laneCount, speed) => {
      const seed = dishId * 1009 + index * 917 + slot * 131 + lap * 7919 + salt * 31337;
      const laneWidthPx = skyWidth / laneCount;
      const laneCentre = ((slot + 0.5) / laneCount) * 100;
      const size = Math.round(64 + replayRand01(seed + 15) * 20); // phone, >= 380px
      const halfPct = (size / 2 / skyWidth) * 100;
      const laneSlackPx = Math.max(0, laneWidthPx - size);
      const startJitterPx = (replayRand01(seed + 1) - 0.5) * 2 * (laneSlackPx / 2) * 0.55;
      const lane = Math.min(100 - halfPct, Math.max(halfPct, laneCentre + (startJitterPx / skyWidth) * 100));
      const maxDriftPx = Math.max(2, Math.min(22, laneSlackPx / 2 - 2 - Math.abs(startJitterPx)));
      const driftPx = (replayRand01(seed + 4) - 0.5) * 2 * maxDriftPx;
      const riseSeconds = 1.7 + replayRand01(seed + 2) * 1.2; // very_fast
      const maxWander = Math.max(2, Math.min(10, maxDriftPx));
      const zig = 2 + replayRand01(seed + 5) * maxWander;
      const sway = 0.45 + replayRand01(seed + 6) * 0.4; // very_fast wander pace
      return { size, laneSlackPx, startJitterPx, lane, maxDriftPx, driftPx, riseSeconds, zig, sway };
    };
    const phoneSky = 358; // 390px viewport, panel fallback width
    // The sky deals one more lane than balloons (Dec 10, Bug 2), so a
    // lone balloon has 2 lanes and alternates between them lap to lap
    // (slot = lap % 2, as the lap handler deals); the replay follows
    // that, so the spread comes from the lane change, not just jitter.
    const loneLaps = Array.from({ length: 10 }, (_, lap) =>
      replayPath(5, 0, lap % 2, lap, 0, phoneSky, 2, 'very_fast')
    );
    const loneStarts = loneLaps.map((p) => p.lane);
    const loneSpread = Math.max(...loneStarts) - Math.min(...loneStarts);
    check(
      'lone very-fast dish deals a different start each lap (wide spread)',
      loneSpread > 15,
      `starts ${loneStarts.map((s) => s.toFixed(1)).join(', ')} (spread ${loneSpread.toFixed(1)}pp)`
    );
    check(
      'starts are distinct lap to lap (no repeated route)',
      new Set(loneStarts.map((s) => s.toFixed(1))).size >= 8,
      `${new Set(loneStarts.map((s) => s.toFixed(1))).size} distinct starts in 10 laps`
    );
    // The old ±1% centre jitter would have held every lap within a
    // 2pp band — the replay must discriminate the fix from it.
    const oldStarts = loneLaps.map((_, lap) => {
      const seed = 5 * 1009 + 0 * 917 + 0 * 131 + lap * 7919 + 0 * 31337;
      return 50 + (replayRand01(seed + 1) - 0.5) * 2;
    });
    const oldSpread = Math.max(...oldStarts) - Math.min(...oldStarts);
    check(
      'old centre jitter would have given a <= 2pp spread (check discriminates)',
      oldSpread <= 2.01,
      `old spread ${oldSpread.toFixed(2)}pp vs new ${loneSpread.toFixed(1)}pp`
    );
    const distinct = (vals) => new Set(vals.map((v) => v.toFixed(3))).size;
    check(
      'rise time differs across laps',
      distinct(loneLaps.map((p) => p.riseSeconds)) >= 5,
      `${distinct(loneLaps.map((p) => p.riseSeconds))} distinct rise times`
    );
    check(
      'drift differs across laps',
      distinct(loneLaps.map((p) => p.driftPx)) >= 5,
      `${distinct(loneLaps.map((p) => p.driftPx))} distinct drifts`
    );
    check(
      'wander differs across laps',
      distinct(loneLaps.map((p) => p.zig)) >= 5,
      `${distinct(loneLaps.map((p) => p.zig))} distinct wanders`
    );
    check(
      'start offset + drift cap never exceeds the lane slack',
      loneLaps.every(
        (p) =>
          p.maxDriftPx === 2 ||
          Math.abs(p.startJitterPx) + p.maxDriftPx <= p.laneSlackPx / 2 - 2 + 1e-9
      ),
      `worst ${Math.max(...loneLaps.map((p) => Math.abs(p.startJitterPx) + p.maxDriftPx)).toFixed(1)}px vs slack/2 - 2`
    );
    check(
      'every start stays inside the panel',
      loneLaps.every((p) => p.lane >= (p.size / 2 / phoneSky) * 100 && p.lane <= 100 - (p.size / 2 / phoneSky) * 100)
    );

    // Lane separation on a 4-balloon phone menu: each balloon's start
    // must stay inside its own lane, so starts never cross into a
    // neighbour's lane even though each lap re-deals them. Five lanes
    // for four balloons (one spare), so each lane is 20% of the sky.
    const fourMenu = [
      { id: 1, speed: 'normal' },
      { id: 2, speed: 'fast' },
      { id: 3, speed: 'very_fast' },
      { id: 4, speed: 'normal' },
    ];
    const fourStarts = fourMenu.map((d, slot) => replayPath(d.id, 0, slot, 0, 0, phoneSky, 5, d.speed).lane);
    check(
      'each start stays inside its own lane',
      fourStarts.every((lane, slot) => lane > slot * 20 && lane < (slot + 1) * 20),
      `starts ${fourStarts.map((s) => s.toFixed(1)).join(', ')}`
    );
    check(
      'starts follow lane order (no crossing)',
      fourStarts.every((lane, i) => i === 0 || lane > fourStarts[i - 1]),
      `starts ${fourStarts.map((s) => s.toFixed(1)).join(', ')}`
    );

    // No-immediate-repeat path rule (Dec 10, Bug 2): the same dish
    // kept flying the same line because the path was seeded from the
    // array index, stable within a wave — the start only jittered
    // ~±0.5pp around the same lane centre, lap after lap (live probe:
    // Chicken Biriyani at ~27–28% on three separate laps). A
    // balloon's path is now its lane slot, and the sky deals one more
    // lane than balloons, so a balloon finishing a lap moves into the
    // empty lane. These checks drive the real exported helpers and
    // assert on observed start positions, not internal state.
    const slotSeed = (dishId, index, slot, lap, salt) =>
      pathSeedFor({ dishId, index, slot, lap, salt });
    // Same slot across laps: the start barely moves (the old-bug
    // mechanism — this is what the probe saw). Desktop sky 828px,
    // 8 lanes, 90px balloon.
    const sameSlotStarts = Array.from({ length: 6 }, (_, lap) => {
      const seed = slotSeed(77, 0, 2, lap, 0);
      return laneStartFor({ seed, slot: 2, slotCount: 8, skyWidth: 828, size: 90 }).lane;
    });
    const sameSlotSpread = Math.max(...sameSlotStarts) - Math.min(...sameSlotStarts);
    check(
      'same slot across laps barely moves the start (old-bug mechanism, <= 2pp)',
      sameSlotSpread <= 2,
      `starts ${sameSlotStarts.map((s) => s.toFixed(2)).join(', ')} (spread ${sameSlotSpread.toFixed(2)}pp)`
    );
    // Different slots: successive laps start a whole lane apart.
    const slotStarts = [0, 1, 2, 3, 4, 5, 6, 7].map((slot) => {
      const seed = slotSeed(77, 0, slot, 0, 0);
      return laneStartFor({ seed, slot, slotCount: 8, skyWidth: 828, size: 90 }).lane;
    });
    const slotGaps = slotStarts.slice(1).map((s, i) => s - slotStarts[i]);
    check(
      'adjacent slots start a whole lane apart (> 8pp)',
      slotGaps.every((g) => g > 8),
      `starts ${slotStarts.map((s) => s.toFixed(1)).join(', ')}`
    );
    check(
      'lane centres are one lane width apart (12.5pp at 8 lanes)',
      Math.abs(slotStarts[1] - slotStarts[0] - 12.5) < 2,
      `gap ${(slotStarts[1] - slotStarts[0]).toFixed(2)}pp`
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
    const entryOf = (dish, index) => ({ key: `${dish.id}-${index}`, dish, index });

    // Slot dealing: unique slots, one left free.
    const sevenDishes = makeDishes(7);
    const sevenVisible = sevenDishes.map((d) => entryOf(d, 0));
    const slotByKey = new Map();
    const lastPathByDish = new Map();
    const pathLastDish = new Map();
    assignSlotsForVisible(sevenVisible, slotByKey, lastPathByDish, pathLastDish, mulberry32(11));
    const dealtSlots = sevenVisible.map((e) => slotByKey.get(e.key));
    check(
      '7 balloons deal 7 unique slots in 0..7 (one lane left free)',
      new Set(dealtSlots).size === 7 && dealtSlots.every((s) => s >= 0 && s <= 7),
      `slots ${dealtSlots.join(',')}`
    );
    const freeSlot = [0, 1, 2, 3, 4, 5, 6, 7].find((s) => !dealtSlots.includes(s));
    check('exactly one lane stands empty', freeSlot !== undefined, `free slot ${freeSlot}`);

    // A returning dish is not re-dealt its last lane when a released
    // lane is free: the other six balloons hold slots 0,1,3,4,5,6,
    // so the free lanes are 2 and 7. Dish 3's last lane is 2
    // (unreleased — dish 3 last flew it); lane 7 was last flown by
    // dish 5 (released for dish 3). Dish 3 must take lane 7.
    const retSlots = new Map([
      ['1-0', 0],
      ['2-0', 1],
      ['4-0', 3],
      ['5-0', 4],
      ['6-0', 5],
      ['7-0', 6],
    ]);
    const retLastPath = new Map([[3, 2]]);
    const retPathLast = new Map([
      [2, 3],
      [7, 5],
    ]);
    assignSlotsForVisible(sevenVisible, retSlots, retLastPath, retPathLast, mulberry32(5), 8);
    check(
      'returning dish takes the released lane, not its last lane',
      retSlots.get('3-0') === 7,
      `dish 3 dealt slot ${retSlots.get('3-0')}`
    );
    // Fallback: the only free lane is dish 3's own last lane (dish 1
    // holds slot 0, two lanes total, dish 3's last lane is 1 and
    // nobody has flown it since) — the deal still hands dish 3 that
    // lane instead of stalling.
    const fbSlots = new Map([['1-0', 0]]);
    const fbLastPath = new Map([[3, 1]]);
    const fbPathLast = new Map([[1, 3]]);
    const fbVisible = [entryOf(sevenDishes[2], 0), entryOf(sevenDishes[0], 0)];
    assignSlotsForVisible(fbVisible, fbSlots, fbLastPath, fbPathLast, mulberry32(5), 2);
    check(
      'returning dish still gets a lane when only its last lane is free (fallback)',
      fbSlots.get('3-0') === 1,
      `dish 3 dealt slot ${fbSlots.get('3-0')}`
    );
    // Single dish in play: still deals a lane, sky never stalls.
    const soloSlots = new Map();
    assignSlotsForVisible(
      [entryOf(sevenDishes[0], 0)],
      soloSlots,
      new Map(),
      new Map(),
      mulberry32(5)
    );
    check(
      'single dish still gets a lane (one of two)',
      soloSlots.get('1-0') === 0 || soloSlots.get('1-0') === 1,
      `solo slot ${soloSlots.get('1-0')}`
    );

    // Lap dealing: prefer a released lane, fall back to any free lane,
    // null when none free. 7 balloons in slots 0..6, lane 7 free.
    const lapSlots = new Map(sevenVisible.map((e, i) => [e.key, i]));
    const lapLastDish = new Map([[7, 1]]); // lane 7 last flown by dish 1
    const moveReleased = dealSlotForLap({
      dishId: 2,
      visible: sevenVisible,
      slotByKey: lapSlots,
      pathLastDish: lapLastDish,
      slotCount: 8,
      rng: mulberry32(3),
    });
    check(
      'lap move takes the released free lane',
      moveReleased !== null && moveReleased.slot === 7,
      `got ${moveReleased && moveReleased.slot}`
    );
    const moveFallback = dealSlotForLap({
      dishId: 1,
      visible: sevenVisible,
      slotByKey: lapSlots,
      pathLastDish: lapLastDish,
      slotCount: 8,
      rng: mulberry32(3),
    });
    check(
      'lap move falls back to the unreleased free lane (never stalls)',
      moveFallback !== null && moveFallback.slot === 7,
      `got ${moveFallback && moveFallback.slot}`
    );
    const moveNone = dealSlotForLap({
      dishId: 2,
      visible: sevenVisible,
      slotByKey: lapSlots,
      pathLastDish: lapLastDish,
      slotCount: 7,
      rng: mulberry32(3),
    });
    check('lap move returns null when no lane is free', moveNone === null);
    // Two free lanes: the released one is preferred over the
    // unreleased one.
    const lapSlots2 = new Map(sevenVisible.slice(0, 6).map((e, i) => [e.key, i]));
    const lapLastDish2 = new Map([
      [6, 2],
      [7, 4],
    ]);
    const moveChoice = dealSlotForLap({
      dishId: 2,
      visible: sevenVisible.slice(0, 6),
      slotByKey: lapSlots2,
      pathLastDish: lapLastDish2,
      slotCount: 8,
      rng: mulberry32(3),
    });
    check(
      'lap move prefers the released lane when two are free',
      moveChoice !== null && moveChoice.slot === 7,
      `got ${moveChoice && moveChoice.slot}`
    );

    // Full lap simulation: 7 dishes, 1 serving each, 8 lanes, 200
    // laps with a seeded lapper. After every lap the sky must still
    // hold one balloon per lane, every balloon's successive laps must
    // be in different lanes, and the observed start x (laneStartFor,
    // desktop sky) must jump by more than a lane width — the exact
    // property the live probe found broken (starts repeating within
    // ~1pp). Whenever a released lane was available the move must
    // have taken one; when only an unreleased lane was free the
    // fallback still changes the lane.
    const simVisible = sevenVisible;
    const simSlots = new Map();
    const simLastPath = new Map();
    const simPathLast = new Map();
    const simRng = mulberry32(99);
    assignSlotsForVisible(simVisible, simSlots, simLastPath, simPathLast, simRng);
    let laneCollisions = 0;
    let sameLaneRepeats = 0;
    let smallStartJumps = 0;
    let fallbackMoves = 0;
    let releasedIgnored = 0;
    let nullMoves = 0;
    const lastStartByKey = new Map();
    for (let step = 0; step < 200; step++) {
      const entry = simVisible[Math.floor(simRng() * simVisible.length)];
      const occupiedBefore = new Set(simVisible.map((e) => simSlots.get(e.key)));
      const freeBefore = [];
      for (let s = 0; s < 8; s++) if (!occupiedBefore.has(s)) freeBefore.push(s);
      const releasedAvailable = freeBefore.some((s) => simPathLast.get(s) !== entry.dish.id);
      const move = dealSlotForLap({
        dishId: entry.dish.id,
        visible: simVisible,
        slotByKey: simSlots,
        pathLastDish: simPathLast,
        slotCount: 8,
        rng: simRng,
      });
      if (!move) {
        nullMoves++;
        continue;
      }
      const prevSlot = simSlots.get(entry.key);
      if (move.slot === prevSlot) sameLaneRepeats++;
      if (simPathLast.get(move.slot) === entry.dish.id) {
        if (releasedAvailable) releasedIgnored++;
        else fallbackMoves++;
      }
      simSlots.set(entry.key, move.slot);
      simLastPath.set(entry.dish.id, move.slot);
      simPathLast.set(move.slot, entry.dish.id);
      const slotsNow = simVisible.map((e) => simSlots.get(e.key));
      if (new Set(slotsNow).size !== slotsNow.length) laneCollisions++;
      const seed = pathSeedFor({ dishId: entry.dish.id, index: 0, slot: move.slot, lap: step, salt: 0 });
      const start = laneStartFor({ seed, slot: move.slot, slotCount: 8, skyWidth: 828, size: 90 }).lane;
      const prevStart = lastStartByKey.get(entry.key);
      if (prevStart !== undefined && Math.abs(start - prevStart) <= 8) smallStartJumps++;
      lastStartByKey.set(entry.key, start);
    }
    check('lap sim: a move is always available (never stalls)', nullMoves === 0, `${nullMoves} null move(s)`);
    check('lap sim: no two balloons ever share a lane', laneCollisions === 0, `${laneCollisions} collision(s)`);
    check('lap sim: no balloon repeats its lane on successive laps', sameLaneRepeats === 0, `${sameLaneRepeats} repeat(s)`);
    check(
      'lap sim: successive observed starts jump by more than a lane width (> 8pp)',
      smallStartJumps === 0,
      `${smallStartJumps} small jump(s)`
    );
    check(
      'lap sim: a released lane is taken whenever one is available',
      releasedIgnored === 0,
      `${releasedIgnored} ignored`
    );
    check(
      'lap sim: fallback moves happen (single unreleased lane) and still change the lane',
      fallbackMoves > 0 && sameLaneRepeats === 0,
      `${fallbackMoves} fallback move(s)`
    );

    // Render level: the balloons on screen actually start in different
    // lanes. Parse --leftA from the rendered HTML.
    const leftAOf = (html) => {
      const out = [];
      const re = /--leftA:([\d.]+)%/g;
      let m;
      while ((m = re.exec(html))) out.push(parseFloat(m[1]));
      return out;
    };
    globalThis.window.innerWidth = 1024;
    const laneHtml = renderField(makeDishes(7), null);
    const desktopLefts = leftAOf(laneHtml).sort((a, b) => a - b);
    const desktopGaps = desktopLefts.slice(1).map((v, i) => v - desktopLefts[i]);
    check(
      'rendered desktop starts are a lane apart (min gap > 8pp)',
      desktopLefts.length === 7 && desktopGaps.every((g) => g > 8),
      `starts ${desktopLefts.map((s) => s.toFixed(1)).join(', ')}`
    );
    check(
      'rendered desktop starts span the sky',
      desktopLefts.length === 7 &&
        desktopLefts[0] < 25 &&
        desktopLefts[desktopLefts.length - 1] > 75,
      `span ${desktopLefts[0] != null ? desktopLefts[0].toFixed(1) : '?'}–${desktopLefts[desktopLefts.length - 1] != null ? desktopLefts[desktopLefts.length - 1].toFixed(1) : '?'}`
    );
    globalThis.window.innerWidth = 360;
    const phoneLaneHtml = renderField(makeDishes(7), null);
    const phoneLefts = leftAOf(phoneLaneHtml).sort((a, b) => a - b);
    const phoneGaps = phoneLefts.slice(1).map((v, i) => v - phoneLefts[i]);
    check(
      'rendered phone starts are a lane apart (min gap > 8pp)',
      phoneLefts.length === 4 && phoneGaps.every((g) => g > 8),
      `starts ${phoneLefts.map((s) => s.toFixed(1)).join(', ')}`
    );
    globalThis.window.innerWidth = 1024;

    // Speed weighting: 6 normal + 6 fast dishes, 1 serving each — the
    // desktop visible set must be 5 normal + 2 fast (about one slot
    // in three for the fast dishes), not an even split.
    const weighted = [
      ...makeDishes(6, 'normal', 1, 1),
      ...makeDishes(6, 'fast', 1, 7),
    ];
    const weightedHtml = renderField(weighted, null);
    const weightedIds = [...weightedHtml.matchAll(/data-dish-id="(\d+)"/g)].map((m) => Number(m[1]));
    const normalShown = weightedIds.filter((id) => id <= 6).length;
    const fastShown = weightedIds.filter((id) => id > 6).length;
    check(
      'fast dishes take about one slot in three (5 normal + 2 fast)',
      normalShown === 5 && fastShown === 2,
      `got ${normalShown} normal + ${fastShown} fast`
    );

    // Very-fast split: the old combined "quick" tier is gone — fast
    // merges into normal at 2:1, then very-fast merges into that
    // queue at 8:1, so exactly one very-fast entry per 9 queue slots.
    check('no isQuick identifier in BalloonField', !fieldSrc.includes('isQuick'));
    check('no quickEntries identifier in BalloonField', !fieldSrc.includes('quickEntries'));
    check(
      'fast merges into normal at 2:1',
      fieldSrc.includes('mergeSparing(normalEntries, fastEntries, 2)')
    );
    check(
      'very-fast merges into the queue at 8:1',
      /mergeSparing\(\s*mergeSparing\(normalEntries, fastEntries, 2\),\s*veryFastEntries,\s*8,?\s*\)/.test(fieldSrc)
    );

    // Render-level: 6 normal + 6 fast + 6 very-fast dishes, 1 serving
    // each — the first screen (7 slots) must be 5 normal + 2 fast +
    // 0 very-fast, because the very-fast entry only lands in slot 9.
    const allTiers = [
      ...makeDishes(6, 'normal', 1, 1),
      ...makeDishes(6, 'fast', 1, 7),
      ...makeDishes(6, 'very_fast', 1, 13),
    ];
    const allTiersHtml = renderField(allTiers, null);
    const allTiersIds = [...allTiersHtml.matchAll(/data-dish-id="(\d+)"/g)].map((m) => Number(m[1]));
    const tiersNormal = allTiersIds.filter((id) => id <= 6).length;
    const tiersFast = allTiersIds.filter((id) => id > 6 && id <= 12).length;
    const tiersVeryFast = allTiersIds.filter((id) => id > 12).length;
    check(
      'very-fast takes only one slot in nine (0 in first screen)',
      tiersNormal === 5 && tiersFast === 2 && tiersVeryFast === 0,
      `got ${tiersNormal} normal + ${tiersFast} fast + ${tiersVeryFast} very-fast`
    );

    // Short queue: 2 normal + 1 fast + 1 very-fast, 1 serving each —
    // once the slower tiers are dealt out the very-fast dish still
    // appears (all 4 balloons, including the very-fast one).
    const shortQueue = [
      ...makeDishes(2, 'normal', 1, 1),
      ...makeDishes(1, 'fast', 1, 3),
      ...makeDishes(1, 'very_fast', 1, 4),
    ];
    const shortHtml = renderField(shortQueue, null);
    check(
      'very-fast still appears once slower tiers run out',
      countBalloons(shortHtml) === 4 && hasDish(shortHtml, 4),
      `got ${countBalloons(shortHtml)} balloons, very-fast shown: ${hasDish(shortHtml, 4)}`
    );

    // Once only fast dishes remain, they rotate at full frequency.
    const fastOnly = makeDishes(6, 'very_fast', 2, 1);
    const fastOnlyHtml = renderField(fastOnly, null);
    check(
      'only fast dishes left fill all 7 slots',
      countBalloons(fastOnlyHtml) === 7,
      `got ${countBalloons(fastOnlyHtml)}`
    );

    // Regression (Dec 8, blank guest page on the deployed site): a
    // sparse tier that runs out first must not deal undefined entries
    // into the queue. With 10 normal servings and only 2 fast ones,
    // the fast tier is exhausted after 2 deals while 6 normal entries
    // remain — the old unguarded merge pushed sparse[2] (undefined)
    // into the queue and the whole guest view crashed to a blank page
    // when the queue was read. The render must not throw, and every
    // serving must survive the merge.
    const sparseRunsOut = [
      ...makeDishes(5, 'normal', 2, 1),
      ...makeDishes(2, 'fast', 1, 6),
    ];
    let sparseHtml = null;
    let sparseThrew = null;
    try {
      sparseHtml = renderField(sparseRunsOut, null);
    } catch (e) {
      sparseThrew = e;
    }
    check(
      'fast tier running out first does not crash the field',
      sparseThrew === null && sparseHtml !== null,
      sparseThrew ? String(sparseThrew.message || sparseThrew) : ''
    );
    if (sparseHtml) {
      check(
        'all 12 servings survive the merge (no holes)',
        sparseHtml.includes('12 servings up for grabs'),
        'wave note present: ' + sparseHtml.includes('12 servings up for grabs')
      );
    }

    // Same for the 8:1 very-fast merge: 18 normal entries and a
    // single very-fast serving — the very-fast tier is exhausted after
    // the first deal while 10 main entries remain.
    const veryFastRunsOut = [
      ...makeDishes(9, 'normal', 2, 1),
      ...makeDishes(1, 'very_fast', 1, 10),
    ];
    let vfHtml = null;
    let vfThrew = null;
    try {
      vfHtml = renderField(veryFastRunsOut, null);
    } catch (e) {
      vfThrew = e;
    }
    check(
      'very-fast tier running out first does not crash the field',
      vfThrew === null && vfHtml !== null,
      vfThrew ? String(vfThrew.message || vfThrew) : ''
    );
    if (vfHtml) {
      check(
        'all 19 servings survive the very-fast merge (no holes)',
        vfHtml.includes('19 servings up for grabs'),
        'wave note present: ' + vfHtml.includes('19 servings up for grabs')
      );
    }

    // While a sign-up form is open no shot can be fired, so no bullet
    // can be in flight when a sign-up completes and land on another
    // balloon afterwards: the standalone pops immediately on a cannon
    // hit (there is no 380ms pop timer to cancel, as the app has), so
    // this is the equivalent guard.
    const formOpenHtml = renderField(dishes, null, true);
    const formClosedHtml = renderField(dishes, null, false);
    check(
      'Fire button is disabled while a sign-up form is open',
      /class="fire-btn"[^>]*disabled/.test(formOpenHtml),
      'fire button must carry disabled while a form is open'
    );
    check(
      'Fire button is enabled once the form closes',
      formClosedHtml.includes('fire-btn') && !/class="fire-btn"[^>]*disabled/.test(formClosedHtml)
    );
    check(
      'fire() refuses to shoot while a form is open',
      fieldSrc.includes('if (formOpen) return;')
    );

    // The guard itself, in source: every merge push checks the entry
    // before dealing it into the queue.
    check(
      'mergeSparing guards the sparse push',
      /const item = sparse\[si\+\+\];\s*if \(item\) out\.push\(item\);/.test(fieldSrc)
    );

    // Preview guest link (mirror of the app): the admin panel offers a
    // Preview guest link that closes the panel and loads the event
    // through its own share token, so the preview renders from the
    // live guest snapshot — never from the admin's copy.
    const appSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'App.jsx'), 'utf8');
    const panelSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'AdminPanel.jsx'),
      'utf8'
    );
    check('guest view has a preview entry point (onPreview)', appSrc.includes('onPreview'));
    check(
      'preview loads the event by its share token and leaves admin mode',
      appSrc.includes('setCurrentEventToken(token)') && appSrc.includes("setMode('guest')")
    );
    check(
      'preview updates the URL to the guest link',
      appSrc.includes('window.history.replaceState') && appSrc.includes('?event=${token}')
    );
    check(
      'admin panel threads onPreview into the event manager',
      panelSrc.includes('onPreview') && panelSrc.includes('Preview guest link')
    );
    check(
      'preview button opens the live guest snapshot for that event',
      panelSrc.includes('onPreview(event.share_token)')
    );
    check(
      'guest view reads only the live public-event snapshot',
      appSrc.includes("publicEvent?.status === 'released'") && !/adminEvent/.test(appSrc)
    );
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
