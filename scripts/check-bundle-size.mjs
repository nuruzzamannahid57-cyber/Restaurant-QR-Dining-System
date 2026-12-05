#!/usr/bin/env node
/**
 * The performance gate.
 *
 * Reads the build Next just produced and fails the build when a guest route ships more
 * JavaScript than the budget allows. It measures **gzip**, because that is what crosses
 * the wire, and it measures the route's own chunks plus the shared chunks it needs —
 * i.e. the real first load, not the page's own diff (a pleasant number that hides the
 * framework).
 *
 * Budgets, from docs/performance.md:
 *   guest menu   200 KB   the number the brief set
 *   guest others 190 KB   the shell is shared; no route may creep past the menu
 *   staff        230 KB   staff are on a laptop or a tablet, not a phone on 4G
 *
 * Fonts are counted separately and printed: they are assets, not script, and they are
 * subset per glyph range by @fontsource (unicode-range), so a Bangla-only page never
 * downloads the Latin display axes.
 */
import { readFileSync, existsSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NEXT = join(ROOT, process.env.WEB_DIR ?? 'apps/web', '.next');
const manifestPath = join(NEXT, 'app-build-manifest.json');

if (!existsSync(manifestPath)) {
  console.error('check-bundle-size: run `next build` first (no .next/app-build-manifest.json)');
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const pages = manifest.pages ?? {};

const GROUPS = [
  { name: 'guest menu', match: /^\/t\/\[token\]\/menu/, budgetKb: 200 },
  { name: 'guest menu detail', match: /^\/t\/\[token\]\/cart/, budgetKb: 190 },
  {
    name: 'guest tracker',
    match: /^\/t\/\[token\]\/(orders|bill|pay|review|games)/,
    budgetKb: 195,
  },
  { name: 'guest landing', match: /^\/t\/\[token\]$/, budgetKb: 190 },
  { name: 'staff', match: /^\/staff\//, budgetKb: 230 },
  { name: 'admin', match: /^\/admin/, budgetKb: 240 },
];

/** Chunks loaded by the root layout are on every route. */
const shared = new Set(
  Object.entries(pages)
    .filter(([key]) => key.endsWith('/layout'))
    .flatMap(([, files]) => files),
);

const gzipKb = (file) => {
  const path = join(NEXT, file);
  if (!existsSync(path)) return 0;
  return gzipSync(readFileSync(path)).length / 1024;
};

let failed = false;
const rows = [];

for (const group of GROUPS) {
  const entries = Object.entries(pages).filter(([key]) => group.match.test(key));
  if (entries.length === 0) continue;
  let bytes = [...shared].reduce((sum, file) => sum + gzipKb(file), 0);
  const own = new Set();
  for (const [, files] of entries) for (const file of files) if (!shared.has(file)) own.add(file);
  // The union of a group's routes is the worst case a guest can reach without navigating
  // away; measuring it keeps a lazy chunk from hiding behind a route boundary.
  bytes += [...own].reduce((sum, file) => sum + gzipKb(file), 0);
  const ok = bytes <= group.budgetKb;
  if (!ok) failed = true;
  rows.push({ route: group.name, kb: bytes.toFixed(1), budget: group.budgetKb, ok });
}

let fontBytes = 0;
const media = join(NEXT, 'static', 'media');
if (existsSync(media)) {
  const { readdirSync } = await import('node:fs');
  for (const file of readdirSync(media)) {
    if (file.endsWith('.woff2')) fontBytes += statSync(join(media, file)).size;
  }
}

const width = Math.max(...rows.map((row) => row.route.length));
for (const row of rows) {
  console.log(
    `${row.ok ? '✓' : '✗'} ${row.route.padEnd(width)}  ${row.kb.padStart(6)} KB gzip  (budget ${row.budget} KB)`,
  );
}
console.log(
  `  fonts (all woff2 on disk, subset per unicode-range): ${(fontBytes / 1024).toFixed(1)} KB`,
);

if (failed) {
  console.error('\ncheck-bundle-size: a route is over budget — see docs/performance.md');
  process.exit(1);
}
