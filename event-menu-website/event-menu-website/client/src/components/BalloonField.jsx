import { useEffect, useMemo, useRef, useState } from 'react';
import { dishColor, riseRangeFor, wanderRangeFor } from '../api';

const ROTATE_MS = 15000;

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/**
 * Guest balloon game.
 * - One balloon per REMAINING serving, labelled with the dish name.
 * - Servings are shuffled and interleaved round-robin across dishes, so
 *   multiple servings of one dish never float together while other dishes
 *   are waiting; the on-screen set is filled one balloon per dish first.
 * - Balloons float in from the bottom, rise, fly off the top, then loop
 *   back after a dwell. Sets rotate every 15s when more servings exist.
 * - Each balloon rises at its dish's float speed: normal 13–20s, fast
 *   3.75–5.75s, very fast 1.7–2.9s of visible rising (much tougher to
 *   shoot). The sideways zigzag keeps pace too: normal 2.6–4.6s,
 *   fast 0.85–1.45s, very fast 0.45–0.85s per half-sway.
 *   Hovering a balloon pauses its rise and sway, so the cannon can be
 *   lined up under it.
 * - Balloons never overlap: each visible balloon gets its own lane across
 *   the sky, its sideways drift and wander are capped to the slack inside
 *   that lane (lane width minus balloon width), and float start times are
 *   staggered evenly across the visible set with only a small random
 *   jitter, so starts can't bunch together. On narrow screens fewer
 *   balloons show at once — 3 on phones, 4 on small tablets, 6 on wider
 *   screens — and balloons are slightly smaller on phones.
 * - While a dish's sign-up form is open, one of that dish's balloons is
 *   pinned to the sky: the popped balloon comes back after its burst and
 *   keeps floating until the guest submits or cancels.
 * - A movable cannon at the bottom fires a bullet straight up; the first
 *   balloon the bullet touches pops. Firing the cannon is the ONLY way
 *   to pop a balloon — tapping a balloon does nothing.
 */
export default function BalloonField({ dishes, onPop, pinnedDishId = null }) {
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
  const maxVisible = tier === 'phone' ? 3 : tier === 'tablet' ? 4 : 6;
  const compact = tier === 'phone';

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

  // Build the balloon queue: bucket remaining servings per dish, shuffle
  // the dish order, then interleave round-robin with a rotating lead dish
  // per round, so servings of one dish spread through the queue.
  const signature = dishes.map((d) => `${d.id}:${d.remaining}`).join('|');
  const balloons = useMemo(() => {
    const buckets = dishes
      .filter((d) => d.remaining > 0)
      .map((dish) => {
        const entries = [];
        for (let i = 0; i < dish.remaining; i++) {
          // Rise time comes from the dish's float speed (see api.js).
          const [riseMin, riseMax] = riseRangeFor(dish.float_speed);
          const rise = riseMin + Math.random() * (riseMax - riseMin); // seconds of visible rising
          // Sideways-zigzag pace also follows the dish's float speed.
          const [wanderMin, wanderMax] = wanderRangeFor(dish.float_speed);
          const sway = wanderMin + Math.random() * (wanderMax - wanderMin); // seconds per half-sway
          entries.push({
            key: `${dish.id}-${i}`,
            dish,
            // Sideways drift in px, capped at render time to the slack
            // inside the balloon's own lane (lane width minus balloon
            // width), so a balloon can never slide into its neighbour.
            jitterA: rand(-8, 8),
            jitterB: rand(-8, 8),
            // Staggered start height: balloons begin their rise from
            // different heights instead of all lining up at the bottom.
            startBottom: Math.round(rand(70, 200)),
            // keyframes rise during the first 70% of the cycle, then dwell invisible
            duration: rise / 0.7,
            // Small random jitter only — the start time itself is
            // staggered evenly across the visible set at render time,
            // so starts can't bunch together.
            delayJitter: rand(0, 0.25),
            zig: rand(3, 9),
            sway, // sideways-zigzag pace; a full back-and-forth cycle is 2x this
            // Slightly smaller balloons on phones, where the sky is narrow.
            size: compact ? Math.round(rand(64, 84)) : Math.round(rand(84, 118)),
          });
        }
        return entries;
      });
    // Fisher–Yates shuffle of the dish order.
    for (let i = buckets.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, compact]);

  const pages = Math.max(1, Math.ceil(balloons.length / maxVisible));
  const [wave, setWave] = useState(0);
  const [popped, setPopped] = useState(() => new Set());

  useEffect(() => {
    setWave(0);
    setPopped(new Set());
  }, [signature, maxVisible]);

  useEffect(() => {
    if (balloons.length <= maxVisible) return undefined;
    const t = setInterval(() => setWave((w) => (w + 1) % pages), ROTATE_MS);
    return () => clearInterval(t);
  }, [balloons.length, pages, maxVisible]);

  // Visible set: walk the queue from the wave offset (wrapping). First pass
  // takes at most one balloon per dish; only backfill with extra servings
  // of a dish when fewer distinct dishes than slots are waiting.
  const alive = balloons.filter((b) => !popped.has(b.key));
  const visible = (() => {
    if (alive.length === 0) return [];
    const start = (wave * maxVisible) % alive.length;
    const ordered = [];
    for (let i = 0; i < alive.length; i++) ordered.push(alive[(start + i) % alive.length]);
    const picked = [];
    const seen = new Set();
    for (const b of ordered) {
      if (picked.length >= maxVisible) break;
      if (!seen.has(b.dish.id)) {
        seen.add(b.dish.id);
        picked.push(b);
      }
    }
    if (picked.length < maxVisible) {
      for (const b of ordered) {
        if (picked.length >= maxVisible) break;
        if (!picked.includes(b)) picked.push(b);
      }
    }
    return picked;
  })();

  // Pinned balloon: while a dish's sign-up form is open, one of that
  // dish's balloons stays in the sky — the popped balloon comes back
  // after its burst and keeps floating until the guest submits or
  // cancels, even as the other sets rotate. Prefer a balloon that
  // hasn't been popped; fall back to the popped one itself.
  if (pinnedDishId != null && !visible.some((b) => b.dish.id === pinnedDishId)) {
    const candidates = balloons.filter((b) => b.dish.id === pinnedDishId);
    const pinned = candidates.find((b) => !popped.has(b.key)) || candidates[0];
    if (pinned) {
      if (visible.length >= maxVisible) visible[visible.length - 1] = pinned;
      else visible.push(pinned);
    }
  }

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
        const nodes = panelRef.current.querySelectorAll('[data-balloon]');
        for (const node of nodes) {
          const r = node.getBoundingClientRect();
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

  return (
    <div className="game">
      <p className="game-hint">
        Drag the cannon (or use the slider) to line it up under a balloon, then tap Fire — the
        bullet pops the first balloon it hits and opens its sign-up form. Tapping a balloon
        doesn&rsquo;t pop it; only a cannon hit does.
      </p>

      <div className="sky" ref={panelRef}>
        {visible.map((b, i) => {
          // One lane per visible balloon, spread evenly across the sky.
          // The lane centre is clamped so the balloon never hangs off the
          // panel edge, and the sideways drift is capped to the slack
          // inside the lane (lane width minus balloon width), so a balloon
          // can never slide into its neighbour — even on a phone.
          const laneWidthPct = 100 / visible.length;
          const laneCenter = ((i + 0.5) * 100) / visible.length;
          const halfPct = (b.size / 2 / skyWidth) * 100;
          const lane = clamp(laneCenter, halfPct, 100 - halfPct);
          const maxDriftPct = Math.max(0, laneWidthPct / 2 - halfPct);
          const driftA = clamp((b.jitterA / skyWidth) * 100, -maxDriftPct, maxDriftPct);
          const driftB = clamp((b.jitterB / skyWidth) * 100, -maxDriftPct, maxDriftPct);
          // Float start times are staggered evenly across the visible set
          // (slot / count of the rise time) plus a tiny random jitter.
          const riseSeconds = b.duration * 0.7;
          const delay = (i / visible.length) * riseSeconds + b.delayJitter;
          const maxDriftPx = (maxDriftPct / 100) * skyWidth;
          // Not a button and not clickable: tapping or clicking a
          // balloon does nothing. Only a cannon hit pops it (the
          // cannon's hit test reads this element's position via its
          // data-balloon attribute) and opens the sign-up form.
          return (
            <div
              key={b.key}
              role="img"
              className="balloon"
              data-balloon={b.key}
              data-dish-id={b.dish.id}
              style={{
                '--leftA': `${lane + driftA}%`,
                '--leftB': `${lane + driftB}%`,
                '--startBottom': `${b.startBottom}px`,
                '--rise': `${b.duration}s`,
                '--delay': `${delay}s`,
                '--zig': `${Math.min(b.zig, maxDriftPx)}px`,
                '--sway': `${b.sway}s`,
                width: b.size,
                height: Math.round(b.size * 1.18),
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
        <button type="button" className="fire-btn" onClick={fire} disabled={!!bullet}>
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
          {`${balloons.length} serving${balloons.length === 1 ? '' : 's'} up for grabs — ${maxVisible} balloon${maxVisible === 1 ? '' : 's'} float at a time on this screen${balloons.length > maxVisible ? ', and a new set drifts in every few seconds' : ''}.`}
        </p>
      )}
    </div>
  );
}
