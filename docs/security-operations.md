# Security operations: the recurring work

Security is not a phase. This is the calendar that keeps the controls in
`docs/security.md` true after launch.

## Weekly

| Task                                                             | Owner           | Evidence        |
| ---------------------------------------------------------------- | --------------- | --------------- |
| Review alerts that fired; close or escalate                      | on-call         | operations log  |
| `GET /admin/audit/verify` — audit chain intact                   | on-call         | recorded result |
| Check `npm audit --omit=dev`, Dependabot PRs                     | technical owner | PR history      |
| Confirm the nightly backup exists **and** the drill job is green | technical owner | CI + S3 listing |

## Monthly

| Task                                                        | Why                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| Restore drill from the off-site copy (not the local one)    | proves the off-site copy is usable                   |
| Review staff accounts: leavers removed, roles still correct | the most common real-world breach                    |
| Review firewall/WAF rules and blocked-address list          | avoid stale allowlists                               |
| Dependency refresh: merge the minor/patch Dependabot PRs    | small, frequent updates are safer than a yearly jump |

## Quarterly

| Task                                                                      | Why                                  |
| ------------------------------------------------------------------------- | ------------------------------------ |
| Table-token rotation for all tables                                       | a photographed QR code stops working |
| Re-read `docs/threat-model.md` against what changed                       | threats drift with features          |
| Tabletop exercise: run one drill from `docs/failure-drills.md` on staging | an untested runbook is a wish        |
| Review access to secrets, backups and the Cloudflare account              | two-person rule still holds          |
| Re-run the load test on current data size                                 | performance regressions are silent   |

## Annually

- External penetration test (retest of previous findings included).
- Rotate every long-lived credential in `docs/key-rotation.md`.
- Review the privacy notice and the retention periods with the owner.
- Renegotiate/refresh the vendor list: aggregator, mail, CDN, hosting.

## Dependency-update policy

1. **Security fixes**: merge within 7 days of a published advisory (24 hours if the
   advisory is actively exploited and the package is on a request path).
2. **Patch/minor**: batched weekly; the full CI suite (including the PostgreSQL job,
   the ClamAV job, the restore drill and Playwright) is the gate.
3. **Major**: scheduled, never mixed with a feature release.
4. Every dependency is pinned exactly; upgrades are a reviewed diff, not a floating
   range. `overrides` entries exist only with a comment explaining the pin (see
   `package.json` — postcss, vite, jsdom).
5. No package may run install scripts in this repository: CI installs with
   `--ignore-scripts` and rebuilds the one package that needs a native binary
   (`esbuild`) explicitly.
6. A dependency that is unmaintained for 12 months, or has an unpatched advisory we
   cannot work around, is replaced rather than tolerated.

## Metrics we actually watch

Failed logins per day, lockouts per week, payment failures per day, reconciliation
mismatches (must be zero), e-bill delivery success rate, mean time to restore from the
last drill, and the count of open findings older than their SLA (must be zero).
