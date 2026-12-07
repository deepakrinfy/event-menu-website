import { useEffect, useMemo, useRef, useState } from 'react';
import { dishColor } from '../api';

const MAX_VISIBLE = 6;
const ROTATE_MS = 15000;

function rand(min, max) {
  return min + Math.random() * (max - min);
}

/**
 * Guest balloon game.
 * - One balloon per REMAINING serving, labelled with the dish name.
 * - Servings are shuffled and interleaved round-robin across dishes, so
 *   multiple servings of one dish never float together while other dishes
 *   are waiting; the on-screen set is filled one balloon per dish first.
 * - Balloons float in from the bottom, rise, fly off the top, then loop
 *   back after a dwell. At most 6 on screen; sets rotate every 15s when
 *   more servings exist.
 * - Each balloon rises at its own random speed (visible rise 5.5–14s), with
 *   random sideways drift + zigzag (full zigzag cycle 1.4–4s). Hover/touch
 *   pauses it so it can be tapped.
 * - A movable cannon at the bottom fires a bullet straight up; the first
 *   balloon the bullet touches pops. Tapping a balloon also pops it.
 */
export default function BalloonField({ dishes, onPop }) {
  const panelRef = useRef(null);
  const bulletRef = useRef(null);
  const rafRef = useRef(null);
  const dragRef = useRef(false);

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
          const rise = 5.5 + Math.random() * 8.5; // seconds of visible rising
          entries.push({
            key: `${dish.id}-${i}`,
            dish,
            leftA: rand(4, 86),
            leftB: rand(4, 86),
            // keyframes rise during the first 70% of the cycle, then dwell invisible
            duration: rise / 0.7,
            delay: rand(0, 4),
            zig: rand(6, 22),
            sway: rand(0.7, 2), // full back-and-forth zigzag cycle: 1.4–4s
            size: Math.round(rand(84, 118)),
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
  }, [signature]);

  const pages = Math.max(1, Math.ceil(balloons.length / MAX_VISIBLE));
  const [wave, setWave] = useState(0);
  const [popped, setPopped] = useState(() => new Set());

  useEffect(() => {
    setWave(0);
    setPopped(new Set());
  }, [signature]);

  useEffect(() => {
    if (balloons.length <= MAX_VISIBLE) return undefined;
    const t = setInterval(() => setWave((w) => (w + 1) % pages), ROTATE_MS);
    return () => clearInterval(t);
  }, [balloons.length, pages]);

  // Visible set: walk the queue from the wave offset (wrapping). First pass
  // takes at most one balloon per dish; only backfill with extra servings
  // of a dish when fewer distinct dishes than slots are waiting.
  const alive = balloons.filter((b) => !popped.has(b.key));
  const visible = (() => {
    if (alive.length === 0) return [];
    const start = (wave * MAX_VISIBLE) % alive.length;
    const ordered = [];
    for (let i = 0; i < alive.length; i++) ordered.push(alive[(start + i) % alive.length]);
    const picked = [];
    const seen = new Set();
    for (const b of ordered) {
      if (picked.length >= MAX_VISIBLE) break;
      if (!seen.has(b.dish.id)) {
        seen.add(b.dish.id);
        picked.push(b);
      }
    }
    if (picked.length < MAX_VISIBLE) {
      for (const b of ordered) {
        if (picked.length >= MAX_VISIBLE) break;
        if (!picked.includes(b)) picked.push(b);
      }
    }
    return picked;
  })();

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
        Pop a balloon to reserve one serving — every balloon is one serving. One dish per guest,
        so pick your favorite! Or aim the cannon and fire.
      </p>

      <div className="sky" ref={panelRef}>
        {visible.map((b) => (
          <button
            key={b.key}
            type="button"
            className="balloon"
            data-balloon={b.key}
            data-dish-id={b.dish.id}
            style={{
              '--leftA': `${b.leftA}%`,
              '--leftB': `${b.leftB}%`,
              '--rise': `${b.duration}s`,
              '--delay': `${b.delay}s`,
              '--zig': `${b.zig}px`,
              '--sway': `${b.sway}s`,
              width: b.size,
              height: Math.round(b.size * 1.18),
              background: dishColor(dishes, b.dish.id),
            }}
            onClick={() => popBalloon(b)}
            aria-label={`Pop a balloon to reserve one serving of ${b.dish.name}`}
          >
            <span className="balloon-sway">
              <span className="balloon-label">{b.dish.name}</span>
            </span>
          </button>
        ))}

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
      {balloons.length > MAX_VISIBLE && (
        <p className="wave-note">
          {balloons.length} servings up for grabs — a new set of balloons drifts in every few seconds.
        </p>
      )}
    </div>
  );
}
