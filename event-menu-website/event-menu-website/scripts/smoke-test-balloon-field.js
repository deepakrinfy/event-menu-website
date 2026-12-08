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
 *  - desktop (1024px): 7 dishes x 1 serving -> 6 balloons at a time
 *  - pinned dish: the pinned dish's balloon is in the sky in 20/20 renders
 *    even though only 6 of 7 dishes fit (the 7th would otherwise rotate out)
 *  - phone (360px): 3 balloons at a time, note says "3 balloons float at
 *    a time on this screen"
 *  - small tablet (600px): 4 balloons at a time
 *  - the pinned balloon replaces (not adds to) the visible set, so the
 *    count stays at the per-screen cap
 *  - cannon-only popping: balloons render as plain <div role="img">
 *    targets (never <button>), with no tap/click-to-pop handler — the
 *    only popBalloon call site is the cannon's hit test in fire() — and
 *    the hint says tapping a balloon doesn't pop it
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kittiyaal-render-'));
  // The entry must live inside the project so esbuild resolves react
  // from the project's node_modules.
  const entry = path.join(ROOT, 'scripts', '.render-entry.jsx');
  const bundle = path.join(dir, 'bundle.cjs');
  fs.writeFileSync(
    entry,
    `import React from 'react';
import { renderToString } from 'react-dom/server';
import BalloonField from ${JSON.stringify(path.join(ROOT, 'client', 'src', 'components', 'BalloonField.jsx'))};
export function renderField(dishes, pinnedDishId) {
  return renderToString(React.createElement(BalloonField, { dishes, onPop: () => {}, pinnedDishId }));
}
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
    const { renderField } = require(bundle);

    const dishes = Array.from({ length: 7 }, (_, i) => ({
      id: i + 1,
      event_id: 1,
      name: `Dish ${i + 1}`,
      description: '',
      total_servings: 1,
      remaining: 1,
      float_speed: 'normal',
    }));

    console.log('\n== balloon field rendering ==');

    // Desktop: 6 at a time.
    globalThis.window.innerWidth = 1024;
    const desktopHtml = renderField(dishes, null);
    check('desktop shows 6 balloons at a time', countBalloons(desktopHtml) === 6, `got ${countBalloons(desktopHtml)}`);
    check('desktop note states 6 per screen', desktopHtml.includes('6 balloons float at a time on this screen'));

    // Pinned: dish 7 must be in the sky in every render, even though
    // only 6 of 7 dishes fit on screen at once.
    let pinnedHits = 0;
    let pinnedCountsOk = true;
    for (let i = 0; i < 20; i++) {
      const html = renderField(dishes, 7);
      if (hasDish(html, 7)) pinnedHits += 1;
      if (countBalloons(html) !== 6) pinnedCountsOk = false;
    }
    check('pinned dish stays in the sky (20/20 renders)', pinnedHits === 20, `${pinnedHits}/20`);
    check('pinned balloon replaces, not adds (still 6)', pinnedCountsOk);

    // Phone: 3 at a time.
    globalThis.window.innerWidth = 360;
    const phoneHtml = renderField(dishes, null);
    check('phone shows 3 balloons at a time', countBalloons(phoneHtml) === 3, `got ${countBalloons(phoneHtml)}`);
    check('phone note states 3 per screen', phoneHtml.includes('3 balloons float at a time on this screen'));

    // Small tablet: 4 at a time.
    globalThis.window.innerWidth = 600;
    const tabletHtml = renderField(dishes, null);
    check('small tablet shows 4 balloons at a time', countBalloons(tabletHtml) === 4, `got ${countBalloons(tabletHtml)}`);
    check('tablet note states 4 per screen', tabletHtml.includes('4 balloons float at a time on this screen'));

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
