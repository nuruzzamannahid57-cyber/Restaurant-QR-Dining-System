#!/usr/bin/env node
/**
 * Generates the two Lottie files the app ships, so they are reviewable source rather
 * than opaque binaries: a cooked-pan scene and a waiter-call bell.
 *
 * Why generate instead of hand-authoring in a design tool: these are simple, and a
 * generation script keeps them in git as readable JSON, regenerable when the palette
 * changes (the shapes reference the same ink/ember/moss roles as the CSS).
 *
 * 240×80, 30 fps, 3 s loop. Boundaries: no images, no expressions, no fonts — nothing
 * that lottie-web would have to fetch, and nothing the CSP would block.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'apps/web/public/motion');

// Palette as 0–1 RGBA, matching lib/brand.ts (ink, paper, ember, saffron, moss).
const INK = [0.086, 0.071, 0.055, 1];
const PAPER = [0.937, 0.914, 0.875, 1];
const EMBER = [0.698, 0.227, 0.122, 1];
const SAFFRON = [0.851, 0.604, 0.169, 1];

const base = (ind, nm, extra = {}) => ({
  ddd: 0,
  ind,
  ty: 4,
  nm,
  sr: 1,
  ks: {
    o: { a: 0, k: 100 },
    r: { a: 0, k: 0 },
    p: { a: 0, k: [120, 40, 0] },
    a: { a: 0, k: [0, 0, 0] },
    s: { a: 0, k: [100, 100, 100] },
  },
  ao: 0,
  ip: 0,
  op: 90,
  st: 0,
  bm: 0,
  ...extra,
});

const rect = (w, h, r, colour) => ({
  ty: 'gr',
  it: [
    { ty: 'rc', d: 1, s: { a: 0, k: [w, h] }, p: { a: 0, k: [0, 0] }, r: { a: 0, k: r } },
    { ty: 'fl', c: { a: 0, k: colour }, o: { a: 0, k: 100 } },
    {
      ty: 'tr',
      p: { a: 0, k: [0, 0] },
      a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      r: { a: 0, k: 0 },
      o: { a: 0, k: 100 },
    },
  ],
});

const ellipse = (w, h, colour) => ({
  ty: 'gr',
  it: [
    { ty: 'el', d: 1, s: { a: 0, k: [w, h] }, p: { a: 0, k: [0, 0] } },
    { ty: 'fl', c: { a: 0, k: colour }, o: { a: 0, k: 100 } },
    {
      ty: 'tr',
      p: { a: 0, k: [0, 0] },
      a: { a: 0, k: [0, 0] },
      s: { a: 0, k: [100, 100] },
      r: { a: 0, k: 0 },
      o: { a: 0, k: 100 },
    },
  ],
});

/** A steam wisp: rises, stretches and fades, offset by `delay` frames. */
function steam(ind, x, delay) {
  const layer = base(ind, `steam-${ind}`);
  layer.ks.p = {
    a: 1,
    k: [
      { t: delay, s: [x, 62, 0], e: [x, 26, 0], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
      { t: delay + 60, s: [x, 26, 0] },
    ],
  };
  layer.ks.o = {
    a: 1,
    k: [
      { t: delay, s: [0], e: [55], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
      { t: delay + 26, s: [55], e: [0], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
      { t: delay + 60, s: [0] },
    ],
  };
  layer.shapes = [ellipse(7, 7, INK)];
  return layer;
}

const cooking = {
  v: '5.9.0',
  fr: 30,
  ip: 0,
  op: 90,
  w: 240,
  h: 80,
  nm: 'cooking',
  ddd: 0,
  assets: [],
  layers: [
    steam(4, 104, 6),
    steam(3, 120, 24),
    steam(2, 136, 42),
    // flame under the pan
    (() => {
      const flame = base(5, 'flame');
      flame.ks.p = { a: 0, k: [120, 60, 0] };
      flame.ks.s = {
        a: 1,
        k: [
          {
            t: 0,
            s: [100, 100, 100],
            e: [108, 118, 100],
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
          },
          {
            t: 22,
            s: [108, 118, 100],
            e: [96, 94, 100],
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
          },
          {
            t: 46,
            s: [96, 94, 100],
            e: [104, 106, 100],
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
          },
          {
            t: 70,
            s: [104, 106, 100],
            e: [100, 100, 100],
            i: { x: [0.4], y: [1] },
            o: { x: [0.6], y: [0] },
          },
          { t: 90, s: [100, 100, 100] },
        ],
      };
      flame.shapes = [ellipse(52, 16, SAFFRON), ellipse(26, 9, EMBER)];
      return flame;
    })(),
    // the pan
    (() => {
      const pan = base(6, 'pan');
      pan.shapes = [rect(132, 10, 5, INK), rect(118, 16, 8, PAPER)];
      return pan;
    })(),
  ],
  markers: [],
};

const waiterCall = {
  v: '5.9.0',
  fr: 30,
  ip: 0,
  op: 60,
  w: 120,
  h: 120,
  nm: 'waiter-call',
  ddd: 0,
  assets: [],
  layers: [
    // two ripples expanding and fading
    ...[0, 15].map((delay, index) => {
      const ripple = base(index + 2, `ripple-${index}`);
      ripple.ks.p = { a: 0, k: [60, 56, 0] };
      ripple.ks.s = {
        a: 1,
        k: [
          {
            t: delay,
            s: [60, 60, 100],
            e: [150, 150, 100],
            i: { x: [0.2], y: [1] },
            o: { x: [0.6], y: [0] },
          },
          { t: delay + 45, s: [150, 150, 100] },
        ],
      };
      ripple.ks.o = {
        a: 1,
        k: [
          { t: delay, s: [0], e: [38], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: delay + 18, s: [38], e: [0], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: delay + 45, s: [0] },
        ],
      };
      ripple.shapes = [ellipse(120, 120, EMBER)];
      return ripple;
    }),
    // the bell
    (() => {
      const bell = base(1, 'bell');
      bell.ks.p = { a: 0, k: [60, 58, 0] };
      bell.ks.r = {
        a: 1,
        k: [
          { t: 0, s: [-7], e: [7], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: 10, s: [7], e: [-5], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: 20, s: [-5], e: [3], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: 30, s: [3], e: [0], i: { x: [0.4], y: [1] }, o: { x: [0.6], y: [0] } },
          { t: 40, s: [0] },
        ],
      };
      bell.shapes = [ellipse(46, 34, INK), rect(10, 8, 4, INK), rect(56, 6, 3, INK)];
      return bell;
    })(),
  ],
  markers: [],
};

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, 'cooking.json'), JSON.stringify(cooking, null, 2) + '\n');
writeFileSync(join(OUT, 'waiter-call.json'), JSON.stringify(waiterCall, null, 2) + '\n');
console.log(`wrote ${join(OUT, 'cooking.json')} and waiter-call.json`);
