# First 30 days

The plan is not "watch dashboards". It is a short list of questions, each with a
number that answers it, reviewed on a schedule.

## Daily (5 minutes, at open)

| Question                                  | Where                                               | Threshold that triggers action          |
| ----------------------------------------- | --------------------------------------------------- | --------------------------------------- |
| Did last night's backup succeed?          | backup log / `qrdining_backup_last_success_seconds` | missing or older than 36 h → run it now |
| Did reconciliation finish and match?      | `reconciliation_runs` / alert                       | any mismatch → investigate that day     |
| Any failed logins from outside the venue? | audit log `auth.login_failed`                       | more than 10 → review addresses         |
| Any payment stuck pending?                | `qrdining_payments_pending`                         | more than 10 → gateway check            |
| Disk and memory headroom                  | node exporter                                       | disk under 25 % → act before it is 15 % |

## Weekly (20 minutes, Mondays)

- Read the week's alerts: which fired, which were noise. Tune the noisy one, do not
  ignore it.
- Merge the Dependabot patch/minor batch; let the full CI suite decide.
- Check the e-bill success rate; a slow decline is usually an SPF/DKIM problem
  building up.
- Look at the slowest 5 % of guest requests and decide whether it is the app or the
  venue network.

## Day 14 review (with the owner)

| Metric                                  | Healthy              |
| --------------------------------------- | -------------------- |
| Guest journey completion (scan → order) | above 70 % of scans  |
| Staff interventions per table           | under 0.5            |
| Average bill vs. paper baseline         | no drop              |
| P1 incidents                            | 0                    |
| Mean time to restore (from drills)      | under the RTO of 2 h |
| E-bill delivery                         | above 95 %           |

## Day 30 review (with the owner)

1. Re-read `docs/launch-blockers.md`: which item is still open, and is it still
   acceptable?
2. Run the quarter's security review items that are already due.
3. Decide whether to enable prizes for real (with the terms tested in stage 2).
4. Re-run the load test at current data size and record the numbers in
   `docs/performance.md`.
5. Schedule the external penetration test if it has not happened.

## What to stop worrying about after 30 days

- Individual failed payments (guests mistype; the rate is what matters).
- Individual locked accounts (that is the control working).
- Single container restarts (the restart policy handles them).

## What to keep worrying about

- Reconciliation mismatches: they never fix themselves.
- Anything that makes an alert "expected". That is how a real one is missed.
