# DAST: OWASP ZAP baseline

`.github/workflows/dast.yml` builds the same compose stack production uses (memory
driver, mock gateway, seeded data), waits for `/healthz`, and runs the ZAP **baseline**
scan against the web origin. The report is uploaded as an artifact for 30 days.

## Why baseline and not a full scan

- **Baseline (passive + spider)** runs on every pull request touching the app or the
  deployment files. It finds missing headers, cookie flags, information disclosure,
  directory listing and passive XSS vectors — the misconfigurations a reviewer would
  otherwise have to notice by eye.
- **Active scanning** (attack payloads against live endpoints) needs a written
  authorisation and a maintenance window. It is part of the external penetration test
  (`docs/launch-blockers.md`), not of a pull request.

## What gates a merge

`scripts/dast-gate.mjs` reads the ZAP JSON and fails on High/Medium findings on our
own origin. Low/Informational findings are reported, not gated. An exception is
possible only by adding the rule id to that script **and** recording it below with a
reason and an owner — an exception nobody can read is how a scanner gets ignored.

The gate itself is tested (a synthetic report with a High finding exits 1, a clean
report exits 0) so a broken gate cannot silently pass everything.

## Status of the first run

**Not executed in this environment.** The build sandbox for this step cannot pull the
`ghcr.io/zaproxy/zap-stable` image (egress is limited to the package registries and
GitHub), so the workflow is written, its gate script is unit-tested, and the first
real run happens on the first pull request that touches the app.

Expected findings on the first run, and the intended disposition:

| Likely finding                          | Disposition                                                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy` on `/healthz` | Fixed already: the web headers apply to every route; verify, then close                                          |
| Cookie without `SameSite` on the API    | Already `SameSite=Strict` + `__Host-`; if ZAP flags a cookie set by the mock gateway, accept with a reason       |
| `X-Powered-By` disclosure               | Not present (`poweredByHeader: false`, `app.disable('x-powered-by')`) — a finding here means a proxy re-added it |
| Directory listing on static assets      | Should not occur with Next's static handler                                                                      |
| Missing `Cross-Origin-Opener-Policy`    | Candidate for a real fix on the web tier                                                                         |

## Accepted risks

_(Empty. Every accepted finding must be added here with a reason and an owner, and
mirrored in `scripts/dast-gate.mjs`'s `ACCEPTED` set.)_
