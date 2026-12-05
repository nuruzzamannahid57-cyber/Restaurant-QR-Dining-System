#!/usr/bin/env node
/**
 * Fails the build if any dependency in any workspace uses a range (`^`, `~`, `>`, `*`,
 * `latest`, a git URL or a tag).
 *
 * Why this is a gate and not a convention: a caret on a font package means the bytes a
 * guest downloads can change without a commit, a review, or a Lighthouse run — and this
 * app's performance budget is measured in kilobytes. Exact versions make `npm ci`
 * reproducible and make a dependency update a visible diff.
 *
 * `@qrdining/shared` is a workspace link and is exempt by being an exact `0.1.0`.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RANGE = /^(?:\^|~|>=?|<=?|\*|latest$|next$|workspace:|\S+:\/\/)/;

function manifests() {
  const found = [join(ROOT, 'package.json')];
  for (const group of ['apps', 'packages']) {
    const dir = join(ROOT, group);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const manifest = join(dir, entry, 'package.json');
      if (existsSync(manifest)) found.push(manifest);
    }
  }
  return found;
}

const violations = [];
const seen = new Set();
let checked = 0;

for (const manifest of manifests()) {
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, version] of Object.entries(pkg[section] ?? {})) {
      if (typeof version !== 'string') continue;
      if (version.startsWith('file:') || version.startsWith('workspace:')) continue;
      checked += 1;
      if (RANGE.test(version) || !/^\d+\.\d+\.\d+(?:-[\w.]+)?$/.test(version)) {
        const key = `${name}@${version}`;
        if (seen.has(key)) continue;
        seen.add(key);
        violations.push(`${manifest.replace(`${ROOT}/`, '')} → ${name}: "${version}"`);
      }
    }
  }
}

if (violations.length > 0) {
  console.error('check-pinned-deps: every dependency must be an exact version');
  for (const line of violations) console.error(`  ✗ ${line}`);
  process.exit(1);
}

console.log(`check-pinned-deps: ${checked} dependencies checked — every one is exact`);
