#!/usr/bin/env node
/**
 * Gate for the ZAP baseline report.
 *
 * ZAP's own exit code treats "a warning exists" as failure, which makes it useless
 * as a merge gate. This reads the JSON report and fails on what we actually care
 * about: High/Medium findings on our own origin, excluding the documented,
 * accepted ones below — each of which must name an owner in docs/dast.md.
 */
import { readFileSync } from 'node:fs';

const ACCEPTED = new Set([
  // Populated deliberately empty: an accepted finding must be written down in
  // docs/dast.md with a reason, and only then added here.
]);

const path = process.argv[2] ?? 'zap-report/baseline.json';
let report;
try {
  report = JSON.parse(readFileSync(path, 'utf8'));
} catch (error) {
  console.error(`dast-gate: cannot read ${path}: ${error.message}`);
  process.exit(2);
}

const sites = report.site ?? [];
const findings = [];
for (const site of sites) {
  for (const alert of site.alerts ?? []) {
    const risk = String(alert.riskdesc ?? '').split(' ')[0];
    if (risk !== 'High' && risk !== 'Medium') continue;
    if (ACCEPTED.has(alert.pluginid) || ACCEPTED.has(alert.alert)) continue;
    findings.push({ risk, name: alert.alert, url: alert.instances?.[0]?.uri ?? site['@name'] });
  }
}

if (findings.length === 0) {
  console.log(`dast-gate: no High/Medium findings in ${path}`);
  process.exit(0);
}

console.error(`dast-gate: ${findings.length} finding(s) need a fix or a documented exception:`);
for (const finding of findings) {
  console.error(`  [${finding.risk}] ${finding.name} — ${finding.url}`);
}
console.error('Record accepted risks in docs/dast.md; anything else must be fixed.');
process.exit(1);
