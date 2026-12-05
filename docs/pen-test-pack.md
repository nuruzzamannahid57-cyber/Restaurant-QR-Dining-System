# Penetration-test pack (external tester)

Hand this file to the tester. It is the whole briefing: scope, access, what we
already know, and how findings are tracked.

## 1. Engagement

| Item                | Value                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Target              | staging only: `https://staging.<domain>` (never production)                                                                                |
| Window              | agreed in writing; no active testing during service hours                                                                                  |
| Contact             | technical owner (`docs/launch-blockers.md`) — 15-minute response during the window                                                         |
| Authorisation       | signed scope letter required before any active scan; production is **out of scope**                                                        |
| Rules of engagement | no DoS beyond the load profiles in `loadtest/`, no social engineering of staff, no data exfiltration beyond proof (screenshot + record ID) |

## 2. Architecture in one page

```
browser (guest PWA / staff consoles, Next.js 15)
   │  HTTPS, nonce CSP, CSRF double-submit
   ▼
Caddy (TLS 1.2+, HSTS, body/time limits)  ──▶  Cloudflare WAF in front
   │ /api/*  and  /*  (same origin proxy)
   ▼
NestJS API :4000  ── PostgreSQL 16 (private network, least-privilege roles)
                  ── ClamAV (uploads fail closed)
                  ── SSLCommerz (hosted checkout + signed webhook)
                  ── SMTP (e-bill)
```

Full details: `docs/architecture.md`, `docs/threat-model.md`, `docs/deployment.md`.

## 3. Accounts and fixtures

| Role                               | How to get one                                                              | MFA                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Guest                              | open `/t/<token>`; tokens for 3 seeded tables are in the engagement sheet   | PIN `246810` on staging                                             |
| WAITER / KITCHEN / CASHIER / ADMIN | staging seed, one account per role                                          | TOTP; the tester enrols their own device during the onboarding call |
| Payment                            | SSLCommerz **sandbox** credentials; the mock gateway is disabled on staging | —                                                                   |

Staging data is seeded and contains no real guest PII. Test payments are sandbox
only.

## 4. Endpoint inventory

`docs/openapi.yaml` (94 paths) is the authoritative list; every route is also listed
in `apps/api/src/security/authz-matrix.ts` with the roles allowed to reach it. The
matrix is worth reading first — a route reachable by a role it excludes is the
highest-value finding you can report.

Suggested priority order:

1. Authorization: cross-table access, role boundaries, step-up bypass.
2. Payments: idempotency, webhook forgery/replay, refund and coupon abuse.
3. Session handling: refresh reuse, CSRF, token lifetimes, logout propagation.
4. Input handling: menu fields, review text, e-bill address, upload pipeline.
5. Upload pipeline: type confusion, polyglots, archive bombs, oversized images.
6. Games: win-trading, seat identity, prize budget exhaustion.
7. Rate limiting and enumeration: table tokens, PINs, (410)-style differences.

## 5. Known residual risks — please try to break these

We would rather you spend the budget here than rediscover what is documented.

| Area                             | What we know                                                   | What we want tested                                        |
| -------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------- |
| Table token as a physical secret | a photographed QR code works off-site until rotated            | how much can be done with a token alone; rotation UX       |
| Prize coupons                    | bound to session + bill, one use, budget counted at worst case | race the budget across two tables                          |
| Staff device left open           | access token is memory-only; 10-minute TTL                     | session fixation, tab duplication                          |
| E-bill                           | no user markup in the template                                 | header injection, template injection, SSRF via attachments |
| Realtime                         | per-socket budget, no guest-controlled payloads                | socket flooding, event abuse                               |
| Rate limits                      | per IP and per traffic class                                   | distributing across venue vs off-site addresses            |

## 6. Findings: how they are tracked and fixed

One row per finding, in `docs/pen-test-findings.csv` (template ships with columns:
id, title, severity, area, endpoint, repro, evidence, owner, SLA due, status,
fix commit, retest date).

| Severity            | Fix SLA (from the report)                         | Retest                    |
| ------------------- | ------------------------------------------------- | ------------------------- |
| Critical            | 24 hours, or the venue goes cash-only until fixed | by the tester             |
| High                | 5 working days                                    | by the tester             |
| Medium              | 30 days                                           | self-retest with evidence |
| Low / informational | next scheduled release                            | none                      |

A finding is not closed by a fix alone: the retest result and the commit that fixed
it go in the same row. Findings that are accepted rather than fixed are recorded in
`docs/traceability.md` with an owner and a compensating control.

## 7. AI-agent assist (PentAGI)

[PentAGI](https://github.com/vxcontrol/pentagi) is a self-hosted, multi-agent pentest
platform: a Go backend, a React console, and a Docker stack (PostgreSQL/pgvector, a headless
scraper, optionally Neo4j for Graphiti memory and Langfuse for tracing) whose agents plan and
execute reconnaissance and exploitation against a **running target** with an LLM driving the
loop. It is a force multiplier for the engagement in §1. It is not a substitute for it: an
agent's finding is a lead, and only a reproduced one is a finding.

### 7.1 What it cannot do, and where it was not run

It was **not installed in the repository's CI and not run to check this codebase**. That is a
statement about capability, not a choice:

| Requirement (from its README)     | This project's CI                                                         | The environment this branch was written in            |
| --------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------- |
| Docker + Compose                  | `ubuntu-latest` runners have Docker, but a scan needs a live staging host | no `docker`, `podman`, `docker-compose` or `/dev/kvm` |
| ≥ 2 vCPU, 4 GB RAM, 20 GB disk    | not provisioned for a scan job                                            | not provisioned                                       |
| An LLM provider key with a budget | would be a credential in a PR pipeline                                    | not available, and never requested                    |
| A deployed target to attack       | staging exists only after `docs/go-live.md`                               | none                                                  |

Two consequences worth writing down, because both are tempting mistakes:

- **Pointing it at this repository does nothing.** It does not read source; static analysis
  is what `semgrep`, CodeQL, Trivy and `secretlint` already do on every push, and those are
  clean on this branch (see §7.4).
- **Pointing it at production is out of scope** (see §1) and would be indistinguishable from
  an attack: it runs destructive tooling by design.

### 7.2 Running it (technical owner, on the engagement host)

```bash
# 1. A host of its own, not the staging host: the stack publishes ports and runs scanners.
mkdir pentagi && cd pentagi
git clone --depth 1 https://github.com/vxcontrol/pentagi.git .

# 2. Configuration. One LLM provider is enough; the key is the budget control.
cp .env.example .env
#    OPEN_AI_KEY=…        or ANTHROPIC_API_KEY=…  or GEMINI_API_KEY=…
#    PENTAGI_LISTEN_IP=127.0.0.1   (the console listens on :8443; reach it over an SSH tunnel)
#    plus the three example*.provider.yml files the compose file mounts

# 3. Start, then open http://127.0.0.1:8443 through the tunnel.
docker compose up -d
docker compose ps
```

The upstream installer (`./installer`) does the same steps with a TUI, including provider
tests; the manual path above is what this document assumes, because it leaves a `.env` a
reviewer can read.

### 7.3 Rules of engagement for an agent

An autonomous agent will not ask whether it is allowed. So the guardrails are set before the
first flow starts:

| Guardrail   | How                                                                                                                                                                                      |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Target      | staging URL only (§1). Never production, never the SSLCommerz panel, never the mail provider — third parties are not in scope and a scan of them is an attack on someone else's systems. |
| Network     | the engagement host reaches staging and nothing else it does not need; no credentials for the production database or Cloudflare account on that host.                                    |
| Money       | a dedicated LLM key with a hard spend cap and no other use. An autonomous run can consume tokens for hours.                                                                              |
| Payments    | staging uses `SSLCOMMERZ_SANDBOX=true` and the sandbox credential only. Live payment keys are never present on staging.                                                                  |
| Window      | the same agreed window as the human test; a scanner in the flow during service is indistinguishable from an incident.                                                                    |
| Kill switch | `docker compose down` (and revoking the LLM key) stops everything; agreed with the technical owner before the first flow.                                                                |
| Evidence    | every finding is captured with its flow id, request/response and a screenshot, because an agent's narration is not evidence.                                                             |
| Disclosure  | the agent's report is an internal artefact. The owner-facing report stays the human tester's signed one (launch blocker #1).                                                             |

### 7.4 What to point it at first

The same list as §5, ordered by what an agent is actually good at: crawling the guest PWA and
staff consoles, then hammering the endpoints that carry state. Add the surface this branch
introduced:

- `x-qrdining-edge`: try to reach the API Worker directly, then try to forge or replay an
  assertion, then smuggle `X-Forwarded-For` past the web tier. Expected: `403
UNTRUSTED_EDGE`, or a connection that never comes back (the Worker has no public hostname).
- `/api/*` through the web tier with a body larger than the API's ceiling, and with a
  `Content-Type` the API does not accept.
- Socket.IO: connect without a session, then flood a room; the per-socket budget is the
  control (§5).
- Uploads: a file that is not an image, an image that is also an archive, and a request that
  arrives while clamd is down (uploads must fail closed, not open).
- Coupons and payment velocity across two tables sharing an address, which is the case an
  agent's parallelism actually finds and a human test rarely races.

### 7.5 Static gates that did run here

Recorded so nobody re-runs them to find out: `semgrep` with the `p/secrets` and OWASP rule
sets, plus the dockerfile/bash/yaml/json packs, at ERROR severity over the whole repository —
no findings on this branch; `npm audit --omit=dev` — 0 vulnerabilities; and the CI gates
(CodeQL, Trivy, secretlint, dependency audit) green. Those cover the classes of defect a
source reader can see. What PentAGI adds is the classes only a running target shows:
authorisation gaps across sessions, races, and state machines pushed into corners.
