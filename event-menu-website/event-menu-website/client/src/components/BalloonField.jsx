import { useEffect, useMemo, useRef, useState } from 'react';
import { dishColor, riseRangeFor, wanderRangeFor } from '../api';

const ROTATE_MS = 15000;

// Per-dish serving cooldown (fast and very-fast dishes only). Pure
// helpers, exported so the smoke tests can drive them with explicit
// timestamps instead of real wall-clock time.
export const FAST_COOLDOWN_MS = 10_000;
export const VERY_FAST_COOLDOWN_MS = 20_000;
export const MIN_BALLOONS_ON_SCREEN = 3;

export function speedOfDish(dish) {
  return dish.float_speed ?? 'normal';
}

export function cooldownMsFor(dish) {
  const sp = speedOfDish(dish);
  return sp === 'very_fast' ? VERY_FAST_COOLDOWN_MS : sp === 'fast' ? FAST_COOLDOWN_MS : 0;
}

// The cooldown rule switches off entirely when either no dish with
// servings remaining is normal speed (only fast and very-fast dishes
// are left) or five or fewer dishes still have servings remaining.
export function cooldownActiveFor(dishes) {
  const withServings = dishes.filter((d) => d.remaining > 0);
  return withServings.length > 5 && withServings.some((d) => speedOfDish(d) === 'normal');
}

// Record mounts for the cooldown clock: a serving that just entered
// the sky starts (or restarts) its dish's cooldown clock. `visible`
// is the picked set of { dish, index } entries, `prevVisibleKeys`
// the entry keys visible on the previous render, `lastMount` a
// Map<dishId, { index, at }> mutated in place.
export function recordMounts(visible, prevVisibleKeys, lastMount, now) {
  for (const entry of visible) {
    const key = `${entry.dish.id}-${entry.index}`;
    if (!prevVisibleKeys.has(key)) {
      lastMount.set(entry.dish.id, { index: entry.index, at: now });
    }
  }
}

// Choose the visible set from the rotation queue. With cooldowns on,
// entries whose dish is still cooling down are skipped; the caller
// retries with `ignoreCooldown` when skipping would empty the sky or
// thin it below the guaranteed minimum, so the sky never stalls.
// `lastMount` maps each dish to its most recently mounted serving
// and when it mounted; `prevVisibleKeys` holds the entry keys
// visible on the previous render, so servings that mount as part of
// THIS pick also start their dish's cooldown and two servings of a
// fast or very-fast dish can never mount in the same pick.
export function pickVisibleSet({
  entries,
  start,
  count,
  lastMount,
  prevVisibleKeys,
  now,
  cooldownActive,
}) {
  const pick = (ignoreCooldown) => {
    const picked = [];
    if (count <= 0 || entries.length === 0) return picked;
    const freshMounts = new Map();
    const notePicked = (entry) => {
      const key = `${entry.dish.id}-${entry.index}`;
      if (!prevVisibleKeys.has(key)) freshMounts.set(entry.dish.id, entry.index);
    };
    const onCooldown = (entry) => {
      if (ignoreCooldown || !cooldownActive) return false;
      const cd = cooldownMsFor(entry.dish);
      if (cd <= 0) return false;
      const last = lastMount.get(entry.dish.id);
      if (last && last.index !== entry.index && now - last.at < cd) return true;
      const fresh = freshMounts.get(entry.dish.id);
      return fresh !== undefined && fresh !== entry.index;
    };
    // First pass: at most one balloon per dish, so multiple servings
    // of the same dish never float together while other dishes are
    // still waiting for a turn on screen.
    const seenDishes = new Set();
    for (let step = 0; step < entries.length && picked.length < count; step++) {
      const entry = entries[(start + step) % entries.length];
      if (!entry || seenDishes.has(entry.dish.id)) continue;
      if (onCooldown(entry)) continue;
      seenDishes.add(entry.dish.id);
      picked.push(entry);
      notePicked(entry);
    }
    // Second pass: only when there aren't enough different dishes to
    // fill the screen do extra servings of a dish join in, taken in
    // the spread order so they still arrive one at a time per dish.
    if (picked.length < count) {
      const shown = new Set(picked.map((v) => `${v.dish.id}-${v.index}`));
      for (let step = 0; step < entries.length && picked.length < count; step++) {
        const entry = entries[(start + step) % entries.length];
        if (!entry) continue;
        const key = `${entry.dish.id}-${entry.index}`;
        if (shown.has(key)) continue;
        if (onCooldown(entry)) continue;
        shown.add(key);
        picked.push(entry);
        notePicked(entry);
      }
    }
    return picked;
  };
  let picked = pick(false);
  if (picked.length === 0 && entries.length > 0) {
    // Every dish was on cooldown at once — never leave the sky
    // empty: ignore the cooldown for this pick.
    picked = pick(true);
  } else if (picked.length < Math.min(MIN_BALLOONS_ON_SCREEN, count)) {
    // Keep the guaranteed minimum of balloons in the sky: top the
    // set up from the no-cooldown pick rather than let cooldowns
    // thin the sky below that minimum.
    const floor = Math.min(MIN_BALLOONS_ON_SCREEN, count);
    const extra = pick(true);
    const have = new Set(picked.map((v) => `${v.dish.id}-${v.index}`));
    for (const entry of extra) {
      if (picked.length >= floor) break;
      const key = `${entry.dish.id}-${entry.index}`;
      if (have.has(key)) continue;
      have.add(key);
      picked.push(entry);
    }
  }
  return picked;
}

// Hit test: a balloon only counts as hit while its centre is actually
// inside the field's visible bounds (the sky panel rect, on all four
// edges). One that has floated or drifted outside the panel — past
// any edge — cannot be shot, even if the bullet passes within the
// usual tolerance of its centre.
export function balloonCentreInField(cx, cy, panelRect) {
  return !(
    cx < panelRect.left ||
    cx > panelRect.right ||
    cy < panelRect.top ||
    cy > panelRect.bottom
  );
}

// The balloon queue: one entry per remaining serving, spread
// round-robin across dishes and merged so fast dishes take ~1 slot
// in 3 and very-fast dishes ~1 slot in 9 while slower tiers remain.
// `rng` is injectable so tests can drive the shuffle deterministically.
export function buildBalloonQueue(dishes, rng = Math.random) {
  const spread = (list) => {
    const buckets = list
      .filter((d) => d.remaining > 0)
      .map((dish) => {
        const entries = [];
        for (let i = 0; i < dish.remaining; i++) {
          entries.push({ key: `${dish.id}-${i}`, dish, index: i });
        }
        return entries;
      });
    // Fisher–Yates shuffle of the dish order.
    for (let i = buckets.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [buckets[i], buckets[j]] = [buckets[j], buckets[i]];
    }
    const queue = [];
    const maxLen = buckets.reduce((m, b) => Math.max(m, b.length), 0);
    for (let r = 0; r < maxLen; r++) {
      for (let k = 0; k < buckets.length; k++) {
        const entry = buckets[(r + k) % buckets.length][r];
        if (entry) queue.push(entry);
      }
    }
    return queue;
  };
  const speedOf = (d) => d.float_speed ?? 'normal';
  const normalEntries = spread(dishes.filter((d) => speedOf(d) === 'normal'));
  const fastEntries = spread(dishes.filter((d) => speedOf(d) === 'fast'));
  const veryFastEntries = spread(dishes.filter((d) => speedOf(d) === 'very_fast'));
  const mergeSparing = (main, sparse, per) => {
    if (main.length === 0 || sparse.length === 0) {
      return [...main, ...sparse];
    }
    const out = [];
    let mi = 0;
    let si = 0;
    while (mi < main.length || si < sparse.length) {
      for (let k = 0; k < per && mi < main.length; k++) {
        const item = main[mi++];
        if (item) out.push(item);
      }
      if (mi >= main.length) {
        // Main entries dealt out — the rest of the queue is the
        // sparse tier at full density.
        while (si < sparse.length) {
          const item = sparse[si++];
          if (item) out.push(item);
        }
        break;
      }
      // The sparse tier can run out first (fewer fast servings than
      // the deal needs): never push past its end, or an undefined
      // entry lands in the queue and the whole guest view crashes to
      // a blank page when the queue is read.
      const item = sparse[si++];
      if (item) out.push(item);
    }
    return out;
  };
  return mergeSparing(
    mergeSparing(normalEntries, fastEntries, 2),
    veryFastEntries,
    8,
  );
}

// A balloon's path (the line it flies) is the dealt parameter set
// that fixes its trajectory. The lane slot dominates what the eye
// reads as "the line": the start x is the lane centre ± ~1pt of
// seed-dealt jitter, and the drift, wander and lateral sweep are all
// capped to a few px inside the lane, so two laps in the same slot
// trace the same line even though the seed re-deals the continuous
// parameters every lap. The slot is therefore the path identity the
// no-repeat rule tracks; the seed-derived parameters already vary
// per lap via the lap count and return salt folded into the seed.
export function pathSeedFor({ dishId, index, slot, lap, salt }) {
  return dishId * 1009 + index * 917 + slot * 131 + lap * 7919 + salt * 31337;
}

// Start position for a balloon in `slot` of `slotCount` lanes:
// the lane centre plus the seed-dealt jitter inside the lane's free
// slack. `size` is the balloon's rendered width in px (viewport
// dependent, computed by the caller from the seed). Returns
// { lane, halfPct, laneSlackPx, laneWidthPx, laneWidthPct,
//   startJitterPx } with `lane` the start x in percent.
export function laneStartFor({ seed, slot, slotCount, skyWidth, size }) {
  const laneWidthPct = 100 / slotCount;
  const laneCenter = ((slot + 0.5) * 100) / slotCount;
  const laneWidthPx = skyWidth / slotCount;
  const halfPct = (size / 2 / skyWidth) * 100;
  const laneSlackPx = Math.max(0, laneWidthPx - size);
  const startJitterPx =
    (rand01(seed + 1) - 0.5) * 2 * (laneSlackPx / 2) * 0.55;
  const lane = clamp(
    laneCenter + (startJitterPx / skyWidth) * 100,
    halfPct,
    100 - halfPct
  );
  return { lane, halfPct, laneSlackPx, laneWidthPx, laneWidthPct, startJitterPx };
}

// No-immediate-repeat path rule, lap handler: a balloon that
// completes a lap moves into a lane no balloon is currently flying.
// There is always at least one free lane, because the sky deals one
// more lane than there are balloons (slotCount = visible + 1), so
// the move never needs a partner to vacate a lane first and no two
// balloons ever share a lane — the moving balloon is the only one
// that remounts, and every other balloon keeps flying the lane it
// is already in, so nothing teleports mid-flight. A lane is
// "released" for a dish when another dish has flown it since this
// dish last did — tracked by `pathLastDish` (lane -> dish that last
// flew it): a lane whose last dish is not this dish is released
// (either another dish flew it since, or this dish never flew it).
// The move prefers a released lane; if the only free lane is one
// this dish itself last flew, it takes that lane anyway, so the sky
// never stalls and successive laps still fly different lines (the
// free lane is never the lane the balloon is flying now). Returns
// { slot } for the move, or null when no lane is free at all (only
// possible if slotCount <= visible count): the balloon keeps its
// slot so the sky never stalls.
export function dealSlotForLap({ dishId, visible, slotByKey, pathLastDish, slotCount, rng = Math.random }) {
  const occupied = new Set();
  for (const entry of visible) {
    const s = slotByKey.get(entry.key);
    if (s !== undefined) occupied.add(s);
  }
  const free = [];
  for (let s = 0; s < slotCount; s++) {
    if (!occupied.has(s)) free.push(s);
  }
  if (free.length === 0) return null;
  // Prefer a released lane; fall back to any free lane so the sky
  // never stalls.
  const released = free.filter((s) => pathLastDish.get(s) !== dishId);
  const pool = released.length > 0 ? released : free;
  return { slot: pool[Math.floor(rng() * pool.length)] };
}

// Deal lane slots for the current visible set. Reuses a stored slot
// where it is still in range and unique; deals a free slot to the
// rest, preferring a slot other than the dish's last path (unless
// that path has been released by another dish flying it since);
// falls back to the entry's array index when no free slot exists.
// One slot is always left free (slotCount defaults to one more lane
// than balloons), so a balloon finishing a lap has an empty lane to
// move into. Mutates slotByKey and records each deal in
// lastPathByDish / pathLastDish. Returns slotByKey. `rng` is
// injectable for tests.
export function assignSlotsForVisible(visible, slotByKey, lastPathByDish, pathLastDish, rng = Math.random, slotCount = visible.length + 1) {
  const n = visible.length;
  const total = Math.max(slotCount, n);
  const used = new Map(); // slot -> entryKey (first holder wins)
  const need = [];
  visible.forEach((entry, i) => {
    const stored = slotByKey.get(entry.key);
    if (stored !== undefined && stored >= 0 && stored < total && !used.has(stored)) {
      used.set(stored, entry.key);
    } else {
      need.push({ entry, i });
    }
  });
  for (const { entry, i } of need) {
    const free = [];
    for (let s = 0; s < total; s++) if (!used.has(s)) free.push(s);
    let slot;
    if (free.length === 0) {
      slot = i; // no free slot: fall back to the array index (never stall)
    } else {
      const lastSlot = lastPathByDish.get(entry.dish.id);
      const released = lastSlot === undefined || pathLastDish.get(lastSlot) !== entry.dish.id;
      const allowed = free.filter((s) => released || s !== lastSlot);
      const pool = allowed.length > 0 ? allowed : free;
      slot = pool[Math.floor(rng() * pool.length)];
    }
    slotByKey.set(entry.key, slot);
    used.set(slot, entry.key);
    lastPathByDish.set(entry.dish.id, slot);
    pathLastDish.set(slot, entry.dish.id);
  }
  return slotByKey;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

// Deterministic pseudo-random in [0, 1) from an integer seed, so each
// balloon's path is stable between re-renders until its lap count or
// return salt changes. Same formula as the app.
function rand01(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Guest balloon game.
 * - One balloon per REMAINING serving, labelled with the dish name.
 * - Servings are shuffled and interleaved round-robin across dishes, so
 *   multiple servings of one dish never float together while other dishes
 *   are waiting; the on-screen set is filled one balloon per dish first.
 *   While any normal-speed dish still has servings, fast and very-fast
 *   dishes are dealt into the rotation sparingly — about one slot in
 *   three — so they come up much less often; once only fast dishes
 *   remain, they rotate at full frequency again.
 * - Balloons float in from the bottom, rise, fly off the top, then loop
 *   back after a dwell. Sets rotate every 15s when more servings exist.
 * - Each balloon rises at its dish's float speed: normal 13–20s, fast
 *   3.75–5.75s, very fast 1.7–2.9s of visible rising (much tougher to
 *   shoot). The sideways zigzag keeps pace too: normal 2.6–4.6s,
 *   fast 0.85–1.45s, very fast 0.45–0.85s per half-sway. Slow-rising
 *   balloons also get a wide side-to-side lateral sweep layered on top,
 *   so their path curves as they climb; fast balloons get only a small
 *   sweep. Nothing pauses a balloon — touching or hovering one never
 *   freezes it, or even the fastest balloon would sit still as an easy
 *   target.
 * - Every balloon gets a fresh random path each time it completes a lap
 *   (flies off the top and starts again) and each time it rotates back
 *   into the sky, so the same dish never floats the same route twice.
 *   A balloon's path (line) is its lane slot: the start x is the
 *   lane centre plus a small seed-dealt jitter, and the drift, wander
 *   and lateral sweep are all capped inside the lane — so two laps in
 *   the same slot trace the same line even though the continuous
 *   parameters re-deal every lap. The sky deals one more lane than
 *   there are balloons, so one lane always stands empty; a balloon
 *   finishing a lap moves into that empty lane (never the lane it
 *   just flew), and the lane it vacates becomes the empty one. A
 *   dish never flies the same line twice in a row: a lane is only
 *   re-dealt to a dish once another dish has flown it since (its
 *   last-used path is tracked and excluded until released), with a
 *   fallback to any free lane so the sky never stalls. Each re-deal
 *   remounts the balloon (its key carries the lap count and return
 *   salt), so the rise restarts with the new path and a new starting
 *   spot a whole lane away — merely updating the running animation's
 *   CSS variables would leave it tracing the route it started with.
 *   A balloon mid-pop is exempt from the remount so the pop is never
 *   cut short.
 * - Balloons never overlap: each visible balloon gets its own lane across
 *   the sky (with one spare lane left empty, as above), its sideways
 *   drift and wander are capped to the slack inside that lane (lane
 *   width minus balloon width), and float start times are staggered
 *   evenly across the visible set with only a small random jitter, so
 *   starts can't bunch together. On narrow screens fewer balloons
 *   show at once — 3 on phones, 4 on small tablets, 6 on wider
 *   screens — plus a spare balloon whenever it fits, so at least 3
 *   balloons are on screen at any moment; balloons are slightly smaller
 *   on phones, and shrink to 64px on very narrow phones so the spare
 *   still fits.
 * - While a dish's sign-up form is open, one of that dish's balloons is
 *   pinned to the sky: the popped balloon comes back after its burst and
 *   keeps floating until the guest submits or cancels.
 * - Per-dish serving cooldown (fast and very-fast dishes only): once a
 *   serving of a dish mounts, no OTHER serving of the same dish may
 *   mount for a while — 10 seconds for a fast dish, 20 seconds for a
 *   very-fast dish; normal dishes never wait. The clock starts when
 *   the serving mounts and applies per dish across all its servings.
 *   The rule switches off entirely once either no dish with servings
 *   remaining is normal speed (only fast and very-fast dishes are
 *   left) or five or fewer dishes still have servings remaining. If
 *   skipping on-cooldown dishes would empty the sky, the cooldown is
 *   ignored for that pick, and the set is topped up to the guaranteed
 *   minimum of 3 balloons from the no-cooldown pick.
 * - Sold-out dishes (0 servings left) show as compact greyed pills
 *   in a strip at the very top of the field, above the balloon flight
 *   area and clear of the cannon, its aim line and the bullet path.
 *   The strip follows the live menu data and renders nothing when no
 *   dish is sold out.
 * - A movable cannon at the bottom fires a bullet straight up; the first
 *   balloon the bullet touches pops. Firing the cannon is the ONLY way
 *   to pop a balloon — tapping a balloon does nothing. A balloon only
 *   counts as hit while its centre is actually inside the field's
 *   visible bounds: one that has floated outside the panel cannot be
 *   shot, even if the bullet passes close to it.
 */
export default function BalloonField({ dishes, onPop, pinnedDishId = null, formOpen = false }) {
  const panelRef = useRef(null);
  const bulletRef = useRef(null);
  const rafRef = useRef(null);
  const dragRef = useRef(false);

  // Viewport-responsive balloon count: 3 on phones, 4 on small tablets,
  // 6 on wider screens. Track the tier (not raw pixels) so the balloon
  // queue only rebuilds when a breakpoint is crossed.
  const [viewportWidth, setViewportWidth] = useState(() =>
    typeof window === 'undefined' ? 1024 : window.innerWidth
  );
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const tier = viewportWidth < 480 ? 'phone' : viewportWidth < 768 ? 'tablet' : 'desktop';
  // Aim for fewer up at once on narrow screens: 3 on phones, 4 on small
  // tablets, 6 only on wider screens. The rest still rotate in every
  // ROTATE_MS, so every serving still gets its turn in the sky.
  const onScreenTarget = tier === 'phone' ? 3 : tier === 'tablet' ? 4 : 6;
  // Keep at least 3 balloons on screen at any moment: every balloon
  // spends a small part of its loop fading out at the top and back in
  // at the bottom, so the set that is mounted carries one spare balloon
  // beyond the on-screen target whenever the panel is wide enough to
  // fit it. The balloons' phases are staggered a full set apart (see the
  // render below), so no two balloons are ever in their brief fade at
  // the same time — at most one is fading, the spare covers for it, and
  // the target number stay fully visible.
  // Balloon element width for fit purposes: the app's fixed widths
  // (90px, 76px on phones, 64px on very narrow phones, where balloons
  // shrink so the spare still fits).
  const balloonWidth = viewportWidth < 380 ? 64 : tier === 'phone' ? 76 : 90;

  // Measured sky width, for capping sideways drift to the slack inside
  // each balloon's own lane. Falls back to the viewport width until the
  // first measurement lands.
  const [panelWidth, setPanelWidth] = useState(0);
  useEffect(() => {
    const el = panelRef.current;
    if (!el) return undefined;
    const measure = () => setPanelWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const skyWidth =
    panelWidth > 0 ? panelWidth : Math.max(280, Math.min(viewportWidth - 32, 828));
  // How many balloons fit side by side in the panel, and how many are
  // mounted: the on-screen target plus the spare, whenever the panel is
  // wide enough to fit it.
  const fitCount = Math.max(
    onScreenTarget,
    Math.floor(skyWidth / balloonWidth)
  );
  const mountLimit = Math.min(onScreenTarget + 1, fitCount);

  // Build the balloon queue: one entry per remaining serving (the random
  // path values are dealt at render time from the seed, so a lap or a
  // return to the sky can re-deal them). Servings are spread round-robin
  // across dishes, so servings of one dish spread through the queue.
  const signature = dishes.map((d) => `${d.id}:${d.remaining}`).join('|');
  const balloons = useMemo(
    () => buildBalloonQueue(dishes),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature]
  );

  const pages = Math.max(1, Math.ceil(balloons.length / mountLimit));
  const [wave, setWave] = useState(0);
  const [popped, setPopped] = useState(() => new Set());

  // Fresh paths: lapsRef counts how many rise loops each balloon has
  // completed since it floated in — every lap re-deals its random
  // path, so a dish never floats the same route twice in a row.
  // pathSaltsRef bumps each time a balloon leaves the sky, so when it
  // rotates back in later it starts on a different path from the one
  // it had last time. The lap handler also moves the balloon into the
  // empty lane (slotByKeyRef, see dealSlotForLap), so the re-deal is
  // a whole lane away, not a re-jitter inside the same lane. All
  // three fold into the balloon's seed AND into its React key (see
  // the render below), so completing a lap or rotating back in
  // remounts the balloon and its rise animation restarts carrying the
  // freshly dealt path. Restarting matters: updating the CSS
  // variables on an already-running animation is not enough,
  // because the browser resolves the drift baked into the rise
  // keyframes from the values the animation started with — without
  // the remount a balloon traces its first route every lap, which is
  // exactly what happened to a lone balloon that never rotated out
  // (it kept its original path forever). lapTick only forces a
  // re-render when a lap completes (the counts themselves live in the
  // refs).
  const lapsRef = useRef(new Map());
  const pathSaltsRef = useRef(new Map());
  const [, setLapTick] = useState(0);
  // Lane slots — the path identity (see pathSeedFor / dealSlotForLap):
  // which lane slot each visible balloon is flying, which slot each
  // dish last flew, and which dish last flew each slot (for the
  // no-immediate-repeat release rule).
  const slotByKeyRef = useRef(new Map());
  const lastPathByDishRef = useRef(new Map());
  const pathLastDishRef = useRef(new Map());
  // Keys of the balloons mounted on the previous render, so the effect
  // below can tell which balloons just left the sky.
  const prevVisibleRef = useRef(new Set());
  // Per-dish serving cooldown clock: for each dish, which serving most
  // recently mounted and when (written by the mount/departure effect
  // below, which diffs the visible set on every render).
  const lastMountRef = useRef(new Map());

  useEffect(() => {
    setWave(0);
    setPopped(new Set());
  }, [signature, mountLimit]);

  useEffect(() => {
    if (balloons.length <= mountLimit) return undefined;
    const t = setInterval(() => setWave((w) => (w + 1) % pages), ROTATE_MS);
    return () => clearInterval(t);
  }, [balloons.length, pages, mountLimit]);

  // Visible set: walk the queue from the wave offset (wrapping). First pass
  // takes at most one balloon per dish; only backfill with extra servings
  // of a dish when fewer distinct dishes than slots are waiting. The
  // pick also enforces the per-dish serving cooldown for fast and
  // very-fast dishes (see pickVisibleSet): a dish whose serving just
  // mounted holds its other servings back for 10s (fast) or 20s
  // (very fast), unless the rule is switched off or the sky would
  // otherwise stall or thin below the guaranteed minimum.
  const cooldownActive = cooldownActiveFor(dishes);
  const alive = balloons.filter((b) => !popped.has(b.key));
  const visibleStart = alive.length === 0 ? 0 : (wave * mountLimit) % alive.length;
  const visible = pickVisibleSet({
    entries: alive,
    start: visibleStart,
    count: mountLimit,
    lastMount: lastMountRef.current,
    prevVisibleKeys: prevVisibleRef.current,
    now: Date.now(),
    cooldownActive,
  });

  // Pinned balloon: while a dish's sign-up form is open, one of that
  // dish's balloons stays in the sky — the popped balloon comes back
  // after its burst and keeps floating until the guest submits or
  // cancels, even as the other sets rotate. Prefer a balloon that
  // hasn't been popped; fall back to the popped one itself.
  if (pinnedDishId != null && !visible.some((b) => b.dish.id === pinnedDishId)) {
    const candidates = balloons.filter((b) => b.dish.id === pinnedDishId);
    const pinned = candidates.find((b) => !popped.has(b.key)) || candidates[0];
    if (pinned) {
      if (visible.length >= mountLimit) visible[visible.length - 1] = pinned;
      else visible.push(pinned);
    }
  }

  // Deal lane slots for this render's visible set: one more lane
  // than balloons, so one lane always stands empty and a balloon
  // finishing a lap has an empty lane to move into (see
  // dealSlotForLap). Runs after the pinned adjustment, so the pinned
  // balloon gets a slot too.
  const slotCount = visible.length + 1;
  assignSlotsForVisible(
    visible,
    slotByKeyRef.current,
    lastPathByDishRef.current,
    pathLastDishRef.current,
    Math.random,
    slotCount
  );

  // A balloon that just left the sky gets a fresh path salt (and its
  // lap count resets), so the next time it rotates back in it floats a
  // different route. Runs after every render; only balloons that
  // actually departed are touched.
  useEffect(() => {
    const now = new Set(visible.map((b) => b.key));
    const prev = prevVisibleRef.current;
    for (const key of prev) {
      if (!now.has(key)) {
        lapsRef.current.delete(key);
        pathSaltsRef.current.set(key, (pathSaltsRef.current.get(key) ?? 0) + 1);
        // Free its lane slot, so the slot can be dealt to another
        // balloon — but keep the dish's last-path record (and which
        // dish last flew the slot), which is what the no-repeat
        // release rule reads.
        slotByKeyRef.current.delete(key);
      }
    }
    // Cooldown clock: a serving that just entered the sky starts (or
    // restarts) its dish's cooldown clock.
    recordMounts(visible, prev, lastMountRef.current, Date.now());
    prevVisibleRef.current = now;
  });

  // When the pinned dish is unpinned (form closed without booking), put
  // its popped balloon back in the sky instead of leaving it hidden.
  const prevPinnedRef = useRef(pinnedDishId);
  useEffect(() => {
    const prev = prevPinnedRef.current;
    prevPinnedRef.current = pinnedDishId;
    if (prev != null && prev !== pinnedDishId) {
      setPopped((old) => {
        if ([...old].every((k) => !k.startsWith(`${prev}-`))) return old;
        const next = new Set(old);
        for (const k of next) {
          if (k.startsWith(`${prev}-`)) next.delete(k);
        }
        return next;
      });
    }
  }, [pinnedDishId]);

  function popBalloon(b) {
    if (popped.has(b.key)) return;
    setPopped((prev) => new Set(prev).add(b.key));
    onPop(b.dish);
  }

  /* ---------------- cannon ---------------- */
  const [cannonX, setCannonX] = useState(50);
  const [bullet, setBullet] = useState(null);
  const [miss, setMiss] = useState('');
  const [flash, setFlash] = useState(false);
  const bulletFlying = useRef(false);

  const clampX = (v) => Math.min(95, Math.max(5, v));

  function moveCannonFromClientX(clientX) {
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    setCannonX(clampX(((clientX - rect.left) / rect.width) * 100));
  }

  function fire() {
    // No shot while a sign-up form is open: the standalone pops
    // immediately on a cannon hit (there is no 380ms pop timer to
    // cancel, as the app has), so the only way to keep a completed
    // sign-up from being followed by a form reopened by a pending
    // shot is to never let a shot be fired mid-form. The next
    // sign-up can only begin with a fresh cannon shot once the form
    // has closed.
    if (formOpen) return;
    if (bulletFlying.current) return;
    setMiss('');
    setFlash(true);
    setTimeout(() => setFlash(false), 140);
    const panel = panelRef.current;
    const height = panel ? panel.clientHeight : 460;
    const start = performance.now();
    const DURATION = 650;
    const x = cannonX;
    bulletFlying.current = true;

    const step = (now) => {
      const p = Math.min(1, (now - start) / DURATION);
      const y = 56 + p * (height - 40);
      setBullet({ x, y });
      const bEl = bulletRef.current;
      if (bEl && panelRef.current) {
        const br = bEl.getBoundingClientRect();
        const panelRect = panelRef.current.getBoundingClientRect();
        const nodes = panelRef.current.querySelectorAll('[data-balloon]');
        for (const node of nodes) {
          const r = node.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          // A balloon only counts as hit while its centre is actually
          // inside the field's visible bounds: one that has floated
          // or drifted outside the panel — past any edge — cannot be
          // shot, even if the bullet passes within the usual
          // tolerance of its centre.
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          if (!balloonCentreInField(cx, cy, panelRect)) continue;
          if (br.left < r.right && br.right > r.left && br.top < r.bottom && br.bottom > r.top) {
            const dishId = Number(node.getAttribute('data-dish-id'));
            const key = node.getAttribute('data-balloon');
            const dish = dishes.find((d) => d.id === dishId);
            bulletFlying.current = false;
            setBullet(null);
            if (dish) popBalloon({ key, dish });
            return;
          }
        }
      }
      if (p >= 1) {
        bulletFlying.current = false;
        setBullet(null);
        setMiss('Missed — nudge the cannon and fire again!');
        return;
      }
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
  }

  useEffect(
    () => () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    },
    []
  );

  // Dishes with no servings left, for the sold-out strip at the top of
  // the field. It renders from the same live `dishes` prop the balloons
  // do, so the 4-second menu refresh adds a dish here as soon as it
  // sells out and removes it again if a serving is freed.
  const soldOut = dishes.filter((d) => d.remaining <= 0);

  return (
    <div className="game">
      <p className="game-hint">
        Drag the cannon (or use the slider) to line it up under a balloon, then tap Fire — the
        bullet pops the first balloon it hits and opens its sign-up form. Tapping a balloon
        doesn&rsquo;t pop it; only a cannon hit does.
      </p>

      {/* Sold-out strip: dishes with no servings left, in a compact
          strip at the very top of the field, above the balloon flight
          area — clear of the balloon lanes, the cannon, its aim line
          and the bullet path. It follows the live menu data: a dish
          appears here as soon as it sells out and leaves again if a
          serving is freed. Nothing renders when no dish is sold out. */}
      {soldOut.length > 0 && (
        <div aria-label="Sold out dishes" className="sold-out-strip">
          {soldOut.map((dish) => (
            <span key={dish.id} className="sold-out-pill">
              <span className="sold-out-pill-name">{dish.name}</span>
              <span className="sold-out-pill-tag">· Sold out</span>
            </span>
          ))}
        </div>
      )}

      <div className="sky" ref={panelRef}>
        {visible.map((b, i) => {
          const entryKey = b.key;
          const lap = lapsRef.current.get(entryKey) ?? 0;
          const salt = pathSaltsRef.current.get(entryKey) ?? 0;
          // The lane slot IS the balloon's path (line): the seed folds
          // in the dealt slot, the lap count and the return salt, so
          // every lap and every return to the sky deals a fresh path —
          // and the no-repeat rule (dealSlotForLap) guarantees the
          // slot differs from the dish's last one, so successive laps
          // start a whole lane apart instead of at the same spot.
          // (The old code seeded from the array index `i`, which is
          // stable within a wave — so the start only jittered by
          // ~±0.5pt around the same lane centre, lap after lap.)
          const slot = slotByKeyRef.current.get(entryKey) ?? i;
          const seed = pathSeedFor({ dishId: b.dish.id, index: b.index, slot, lap, salt });
          // Slightly smaller balloons on phones, where the sky is narrow;
          // on very narrow phones they shrink to 64px so the spare
          // balloon still fits side by side with the rest.
          const size =
            viewportWidth < 380
              ? 64
              : tier === 'phone'
                ? Math.round(64 + rand01(seed + 15) * 20)
                : Math.round(84 + rand01(seed + 15) * 34);
          // One lane per slot, spread evenly across the sky — one more
          // lane than balloons, so one lane always stands empty. The
          // lane centre is clamped so the balloon never hangs off the
          // panel edge, and the sideways drift is capped to the slack
          // inside the lane (lane width minus balloon width), so a balloon
          // can never slide into its neighbour — even on a phone.
          // The starting spot is re-dealt with the path: the balloon
          // may start anywhere within the free slack of its lane
          // (lane width minus the balloon's own width), not just at
          // the lane centre. The sideways drift below is capped by
          // whatever slack this start offset leaves unused, so start
          // offset + drift together can never carry the balloon into
          // a neighbouring lane.
          const { lane, halfPct, laneSlackPx, laneWidthPx, laneWidthPct, startJitterPx } =
            laneStartFor({ seed, slot, slotCount, skyWidth, size });
          const maxDriftPct = Math.max(0, laneWidthPct / 2 - halfPct);
          // Per-dish float speed, set by the admin for THIS dish:
          // normal is a gentle rise, fast is quicker, and very_fast
          // zips up in a few seconds so its servings are genuinely
          // harder to shoot. A little per-balloon variation keeps
          // balloons of the same dish from moving in sync.
          const speed = b.dish.float_speed ?? 'normal';
          // Rise time comes from the dish's float speed (see api.js);
          // keyframes rise during the first 70% of the cycle, then
          // dwell invisible.
          const [riseMin, riseMax] = riseRangeFor(speed);
          const riseSeconds = riseMin + rand01(seed + 2) * (riseMax - riseMin);
          const duration = riseSeconds / 0.7;
          // Sideways drift capped to the slack inside this balloon's own
          // lane (lane width minus balloon width) that its starting
          // offset didn't already use: on a phone the lanes are ~100px
          // wide, so the drift shrinks to a few pixels instead of
          // pushing balloons into each other.
          const maxDriftPx = Math.max(
            2,
            Math.min(22, laneSlackPx / 2 - 2 - Math.abs(startJitterPx))
          );
          let driftPx = (rand01(seed + 4) - 0.5) * 2 * maxDriftPx;
          if (lane < 22) driftPx = Math.abs(driftPx) * 0.6;
          if (lane > 78) driftPx = -Math.abs(driftPx) * 0.6;
          const driftPct = clamp(
            (driftPx / skyWidth) * 100,
            -maxDriftPct,
            maxDriftPct
          );
          // The lateral sweep: a slow side-to-side glide layered on the
          // rise, so the balloon's path curves as it climbs instead of
          // only drifting one way. Slow-rising balloons get a wide sweep
          // — up to about a third of their lane each way — while fast
          // balloons get a small one and very-fast balloons barely any:
          // they are hard to hit because of their speed, not their path.
          const lateralMax =
            speed === 'normal'
              ? Math.min(
                  34,
                  laneWidthPx * 0.3,
                  (laneWidthPx - balloonWidth) / 2 + 14
                )
              : speed === 'fast'
                ? Math.min(12, laneWidthPx * 0.12)
                : 3;
          const lateralX =
            (speed === 'normal' ? 6 : 1) + rand01(seed + 8) * lateralMax;
          const lateralDuration =
            speed === 'normal'
              ? 5.5 + rand01(seed + 9) * 4
              : speed === 'fast'
                ? 3 + rand01(seed + 9) * 2
                : 1.8 + rand01(seed + 9);
          const lateralDelay = -rand01(seed + 10) * 6;
          // The wander: a small left-right zigzag layered on the rise,
          // capped to the same lane slack as the drift — on a phone it
          // shrinks to a few pixels so it never crosses into a
          // neighbouring lane. Very-fast dishes wander faster.
          // Sideways-zigzag pace also follows the dish's float speed.
          const [wanderMin, wanderMax] = wanderRangeFor(speed);
          const sway = wanderMin + rand01(seed + 6) * (wanderMax - wanderMin);
          const maxWander = Math.max(2, Math.min(10, maxDriftPx));
          const zig = 2 + rand01(seed + 5) * maxWander;
          // Staggered start height: balloons begin their rise from
          // different heights instead of all lining up at the bottom.
          const startBottom = Math.round(70 + rand01(seed + 3) * 130);
          // Float start times are staggered evenly across the visible set
          // (slot / count of the rise time) plus a tiny random jitter,
          // so starts can't bunch together. A balloon starting a fresh
          // lap has just flown off the top, so it starts again right at
          // the bottom.
          const delay =
            lap > 0
              ? 0
              : (i / visible.length) * riseSeconds + rand01(seed + 16) * 0.25;
          // Not a button and not clickable: tapping or clicking a
          // balloon does nothing. Only a cannon hit pops it (the
          // cannon's hit test reads this element's position via its
          // data-balloon attribute) and opens the sign-up form.
          return (
            <div
              // The lap count and path salt are part of the key: when
              // either changes, the balloon remounts and its rise
              // animation restarts from the bottom carrying the freshly
              // dealt path. Merely updating the running animation's CSS
              // variables is not enough — the browser resolves the
              // drift baked into the rise keyframes from the values
              // the animation started with — so without the remount a
              // balloon traces its first route every lap, which is
              // exactly what happened to a lone balloon that never
              // rotated out (it kept its original path forever).
              key={`${entryKey}:${lap}:${salt}`}
              role="img"
              className="balloon"
              data-balloon={entryKey}
              data-dish-id={b.dish.id}
              onAnimationIteration={(e) => {
                // Only the rise loop counts as a lap — the lateral loop
                // runs on the same element and fires too.
                if (e.animationName !== 'rise') return;
                // A balloon mid-pop is about to open the sign-up form
                // (its key is in the popped set and it is pinned to the
                // sky while the form is open); let this lap pass
                // without a remount so the pop is not cut short — the
                // next lap re-deals its path. (The app exempts the
                // balloon whose poppingKey matches; here the popped
                // set is the equivalent marker.)
                if (popped.has(entryKey)) return;
                // No-immediate-repeat: move into a lane no balloon is
                // flying (preferring one released for this dish), then
                // remount on the new line. The move is recorded before
                // the lap count bumps, so the remount carries the new
                // slot in its seed. The other balloons keep their
                // lanes — only this balloon remounts, so nothing
                // teleports mid-flight.
                const move = dealSlotForLap({
                  dishId: b.dish.id,
                  visible,
                  slotByKey: slotByKeyRef.current,
                  pathLastDish: pathLastDishRef.current,
                  slotCount,
                });
                if (move) {
                  slotByKeyRef.current.set(entryKey, move.slot);
                  lastPathByDishRef.current.set(b.dish.id, move.slot);
                  pathLastDishRef.current.set(move.slot, b.dish.id);
                }
                lapsRef.current.set(
                  entryKey,
                  (lapsRef.current.get(entryKey) ?? 0) + 1
                );
                setLapTick((t) => t + 1);
              }}
              style={{
                '--leftA': `${lane}%`,
                '--leftB': `${clamp(lane + driftPct, halfPct, 100 - halfPct)}%`,
                '--startBottom': `${startBottom}px`,
                '--rise': `${duration}s`,
                '--delay': `${delay}s`,
                '--zig': `${zig}px`,
                '--sway': `${sway}s`,
                '--lateral-x': `${lateralX}px`,
                '--lateral-duration': `${lateralDuration}s`,
                '--lateral-delay': `${lateralDelay}s`,
                width: size,
                height: Math.round(size * 1.18),
                background: dishColor(dishes, b.dish.id),
              }}
              aria-label={`${b.dish.name} balloon — fire the cannon at it to reserve a serving`}
            >
              <span className="balloon-sway">
                <span className="balloon-label">{b.dish.name}</span>
              </span>
            </div>
          );
        })}

        <div className="aim-line" style={{ left: `${cannonX}%` }} aria-hidden="true" />

        {bullet && (
          <div
            ref={bulletRef}
            className="bullet"
            style={{ left: `${bullet.x}%`, bottom: bullet.y }}
            aria-hidden="true"
          />
        )}

        <div
          className={`cannon${flash ? ' recoil' : ''}`}
          style={{ left: `${cannonX}%` }}
          role="slider"
          tabIndex={0}
          aria-label="Cannon position — drag, use arrow keys, or the slider below"
          aria-valuemin={5}
          aria-valuemax={95}
          aria-valuenow={Math.round(cannonX)}
          onPointerDown={(e) => {
            e.preventDefault();
            dragRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            moveCannonFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (dragRef.current) moveCannonFromClientX(e.clientX);
          }}
          onPointerUp={() => {
            dragRef.current = false;
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setCannonX((x) => clampX(x - 3));
            }
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              setCannonX((x) => clampX(x + 3));
            }
          }}
        >
          <div className="cannon-barrel" />
          <div className="cannon-base" />
          {flash && <div className="muzzle-flash" />}
        </div>
      </div>

      <div className="cannon-controls">
        <button type="button" onClick={() => setCannonX((x) => clampX(x - 5))} aria-label="Move cannon left">
          ◀
        </button>
        <input
          type="range"
          min={5}
          max={95}
          value={cannonX}
          onChange={(e) => setCannonX(Number(e.target.value))}
          aria-label="Aim the cannon"
        />
        <button type="button" onClick={() => setCannonX((x) => clampX(x + 5))} aria-label="Move cannon right">
          ▶
        </button>
        <button type="button" className="fire-btn" onClick={fire} disabled={formOpen || !!bullet}>
          Fire!
        </button>
      </div>
      {miss && (
        <p className="miss-msg" role="status">
          {miss}
        </p>
      )}
      {balloons.length > 0 && (
        <p className="wave-note">
          {`${balloons.length} serving${balloons.length === 1 ? '' : 's'} up for grabs — ${visible.length} balloon${visible.length === 1 ? '' : 's'} float at a time on this screen${balloons.length > mountLimit ? ', and a new set drifts in every few seconds' : ''}.`}
        </p>
      )}
    </div>
  );
}
