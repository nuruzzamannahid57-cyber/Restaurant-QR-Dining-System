# Go-live: staged rollout

Soft launch, then three tables, then the room. Each stage has an exit criterion; a
stage that has not met its criterion does not advance because the date arrived.

## Stage 0 — ready to try (before any guest)

- CI green on the release commit (all jobs, including PostgreSQL, ClamAV, the restore
  drill and Playwright).
- Staging UAT signed (`docs/uat-checklist.md`).
- Every blocking item in `docs/launch-blockers.md` closed **or** explicitly accepted
  by the owner in writing.
- Backups running, drill green, and one restore done by a human.
- Alerting delivers to a phone that rings.

## Stage 1 — staff-only soft launch (2–3 days)

Tables are opened by staff; QR cards are printed but guests use the paper menu, and
staff place orders in the console.

_Exit criteria:_ no open bill left at close for two nights, kitchen queue keeps up,
no stuck payment, day close matches the drawer, average console response under 1 s.

## Stage 2 — three tables (3–5 days)

Three tables get live QR cards; everything else stays paper.

_Exit criteria:_ every guest in those tables completes the journey unaided; e-bill
delivery above 95 %; no more than one support call per table; prizes still off.

_Watch closely:_ the first-time guest confusion (PIN, language), and whether the
waiter still needs to intervene. If a waiter has to explain the QR for half the
tables, the card design is wrong, not the guests.

## Stage 3 — whole room

_Exit criteria for staying there:_ reconciliation mismatch zero for 14 consecutive
days, no P1 incidents, load test on production-sized data passes its thresholds, and
the quarter's security review has happened.

## First day checklist (hour by hour)

| Time                  | Check                                                               |
| --------------------- | ------------------------------------------------------------------- |
| 30 min before opening | stack healthy, backup completed overnight, alert test delivered     |
| Opening               | first table opened end-to-end by the floor lead, not by an engineer |
| Lunch peak            | no error spike, kitchen queue under 10 minutes, payments succeeding |
| Mid-afternoon         | review the audit log for anything unexpected; check disk            |
| Close                 | reconciliation run, day summary matches, mismatch count recorded    |
| +1 hour               | a written note: what broke, what was worked around, what to fix     |

## Rollback trigger

Any of: payments failing more than 20 % for 15 minutes; data loss or a suspected
breach; the API down more than 10 minutes during service.

Procedure: [rollback.md](rollback.md). The owner can call it; nobody needs permission
to make the room cash-only.

## What "launched" does not mean

Launch is stage 3 surviving two weeks, not the first successful order. The
first-30-days plan (`docs/monitoring-30-days.md`) is the actual finish line.
