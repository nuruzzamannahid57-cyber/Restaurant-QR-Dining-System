# Observability: what is watched, and what is not

## Pipeline

```
API / web / Caddy / backup logs ──▶ Vector ──▶ S3 (versioned + object lock, 90 days)
                                        └────▶ webhook (security events only)

API health ────────────────▶ blackbox_exporter ──┐
PostgreSQL ────────────────▶ postgres_exporter ──┼──▶ Prometheus ──▶ Alertmanager ──▶ on-call
Host ──────────────────────▶ node_exporter ──────┤
cAdvisor ──────────────────▶ container metrics ──┘
```

Files here:

| File                             | Purpose                                                                  |
| -------------------------------- | ------------------------------------------------------------------------ |
| `vector.toml`                    | log shipping; redaction; security events to the pager                    |
| `prometheus.yml`                 | scrape configuration (internal network only)                             |
| `alerts.yml`                     | alert rules with severity, control reference and runbook link            |
| `postgres-exporter-queries.yaml` | metrics derived from the audit log, e-bill queue and reconciliation runs |

## Metrics this stack is honest about

`postgres-exporter-queries.yaml` reads the tables the application already writes.
That is deliberate: a separate counter would be a second source of truth and could
disagree with the audit trail during exactly the incident you are investigating.

| Metric                                                          | Source table                    | Used by                                                     |
| --------------------------------------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| `qrdining_audit_events_total{action}`                           | `"AuditLog"`                    | failed-login spike, lockouts, token replay, velocity alerts |
| `qrdining_audit_last_event_seconds{action}`                     | `"AuditLog"`                    | "has anything happened at all" checks                       |
| `qrdining_ebill_queue_{queued,backlog,failed}`                  | `bill_emails`                   | e-bill backlog and delivery failures                        |
| `qrdining_reconciliation_{last_finished_seconds,mismatches_3d}` | `reconciliation_runs`           | mismatch, and "no run in 48 h"                              |
| `qrdining_payments_{pending,failed_24h}`                        | `payments`                      | gateway errors, stuck payments                              |
| `qrdining_backup_last_success_seconds`                          | textfile written by `backup.sh` | backup missing                                              |

`probe_success`, `probe_ssl_earliest_cert_expiry`, `pg_up`, `node_filesystem_*`,
`container_start_time_seconds` are stock exporter metrics.

## Known gaps (documented, not pretended)

| Gap                                                   | Why                                                                                           | Until it is closed                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Container restart counts need cAdvisor                | not part of the compose file yet                                                              | `ContainerRestarting` stays silent; `docker ps` + the restart policy cover it     |
| Caddy metrics need `metrics` enabled in the Caddyfile | the admin API is off, so metrics are scraped from the public listener on the internal network | `EdgeRejectionSpike` stays silent; Cloudflare's WAF dashboard is the primary view |
| Audit hash-chain verification is on demand            | it is an O(n) walk over the whole chain, not a scrape                                         | the daily check in `docs/oncall.md#audit-chain` records its result                |

An alert that can never fire is worse than no alert: these three are named here so
the traceability table in `docs/traceability.md` can mark them **manual**, not
green.
