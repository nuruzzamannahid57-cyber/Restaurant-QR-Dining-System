# Breach notification

Bangladesh's data-protection regime (and the restaurant's contracts with its payment
aggregator and bank) require notification "without undue delay". This document is the
checklist; the legal text wins where they differ, and the owner signs off.

## Step 0 — decide whether it is a breach

A breach is unauthorised access to, or loss of, personal data. Examples: guest names
and email addresses from e-bills, staff credentials, payment references linked to a
person, review content with identity.

Not every incident is a breach: an outage, a failed payment, or a defaced page with
no data access is an incident (`docs/incident-response.md`), not a notification.

## Step 1 — contain and record (hour 0–4)

- Follow `docs/incident-response.md` phases 2–3.
- Start the breach log: time detected, data categories, approximate number of people,
  systems, and the containment steps already taken.
- Do **not** contact affected individuals before the owner has decided the wording.

## Step 2 — assess (hour 4–24)

| Question                            | If yes                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------- |
| Are guest contact details involved? | notify those guests directly (email or SMS), plainly                        |
| Are payment credentials involved?   | notify the aggregator and the bank **first** — they have contractual clocks |
| Are staff credentials involved?     | force rotation, notify staff, monitor for misuse                            |
| Is there a risk of identity fraud?  | notify the regulator and offer guidance                                     |

## Step 3 — notify

| Who                       | When                                             | By whom |
| ------------------------- | ------------------------------------------------ | ------- |
| Payment aggregator / bank | within the contract's window (usually 24 h)      | owner   |
| Data-protection authority | without undue delay after awareness              | owner   |
| Affected individuals      | without undue delay, in plain Bangla and English | owner   |
| Insurer / legal counsel   | same day                                         | owner   |

The notification states: what happened, what data, what we have done, what the person
should do, and a contact who will answer.

## Step 4 — after

- Publish a short note on the venue's site if more than a handful of guests are
  affected.
- Post-incident review within five working days, with an action list.
- Update `docs/threat-model.md` and the traceability table so the control that failed
  is covered by a test or a named manual check.

## Contacts

Filled in at launch by the owner — deliberately not in this repository. Blocking
item: `docs/launch-blockers.md` _legal/privacy notice and incident contacts_.
