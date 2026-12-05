# Incident response

## Severities

| Sev | Definition                                                        | Notify                                |
| --- | ----------------------------------------------------------------- | ------------------------------------- |
| S1  | money or guest data at risk, or the restaurant cannot take orders | owner by phone immediately; all staff |
| S2  | one console broken, or payments degraded                          | owner within 30 minutes               |
| S3  | cosmetic, single device                                           | next business day                     |

## Phases

1. **Detect** — an alert (`docs/oncall.md`), a report from staff, or a guest complaint
   pattern. Record the time; every later step references it.
2. **Contain** — the smallest action that stops the harm: revoke sessions, disable a
   device, switch the room to cash, block an address at Cloudflare. Containment does
   not require knowing the cause.
3. **Preserve** — before fixing anything: snapshot the database, keep the log archive,
   and do not delete "suspicious" rows. The audit chain is evidence.
4. **Eradicate** — rotate the credential or remove the access that caused it. A
   compromised admin account is treated as fully compromised: password, TOTP,
   sessions, step-up.
5. **Recover** — restore service, verify with `docs/deployment.md §11`, watch error
   rates for one service cycle.
6. **Learn** — a written post-incident review within five working days: timeline,
   contributing causes, what was detected and what was not, one owner per action.

## Decision guide

| Situation                           | Action                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Staff account suspected compromised | revoke all sessions (`logout_all`), reset password, re-enrol TOTP, review that user's admin actions for 30 days |
| Guest data exposed                  | S1; follow `docs/breach-notification.md`                                                                        |
| Payment fraud suspected             | cash-only, freeze affected bills, reconcile the day before closing it                                           |
| Database corrupted                  | restore drill first (`deploy/backup/README.md`), then restore production                                        |
| Device lost (staff tablet)          | revoke the user's sessions; the token was memory-only, so a locked screen is already useless                    |

## Evidence handling

- Keep the audit log export, the container logs from the S3 archive, and the
  PostgreSQL snapshot, each with a hash recorded in the incident notes.
- Never edit an audit row; the chain verifier is what makes the record credible.
- Access to evidence is restricted to the owner and the incident commander.

## Communications

Guests: a short, factual sign at the table ("we are taking orders at the counter
for a few minutes"). Staff: the floor lead, in person. Owner: as per severity. No
public statement about a breach without the owner and legal advice.
