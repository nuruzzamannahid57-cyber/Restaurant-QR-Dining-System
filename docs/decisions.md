# Design decisions & review resolutions

Short ADR log. Each entry: the concern, the decision, and where it lives in the schema/docs.

## D-01 — ~~Table activation PIN printed on the card~~ → superseded by D-07

**Original concern (round 1):** the QR token is static and printed, so a photo of a table card lets someone order from home.
**Original decision:** a 4-digit PIN printed on the same card, valid until rotated.
**Superseded in round 2** — a PIN on the same card as the QR is one photograph away from both secrets, and a PIN that never changes is valid indefinitely. See **D-07** (staff-open default, per-seating code) and **D-08** (lockout that can't be weaponised). Kept here so the history is explicit.

## D-02 — Session reachable from the URL, cart survives the cookie jar

**Concern:** captive-portal mini-browsers on phones often don't share cookies with the real browser, so the guest loses the cart on handoff.

**Decision:** every activated session also gets a **256-bit bearer token**, stored only as `table_sessions.client_token_hash`, exposed as `?st=` in the session URL and in `localStorage`.

- Cookie and URL token are interchangeable; the URL token has its own `client_token_expires_at`.
- The client rewrites the URL to carry `st` on first load so copy/paste or an "open in browser" handoff keeps the same session.
- Cart and notes live in `localStorage` keyed by table session, not in React state.
- Token is cleared on session close, never logged, `Referrer-Policy: same-origin`, and guest routes are `noindex`.

**Where:** `docs/architecture.md` §4/§9, `TableSession.clientTokenHash`.

## D-03 — Cash payments expire, cancel and de-duplicate

**Concern:** a guest taps "Pay Cash" and nobody confirms; the table is stranded in PAYING.

**Decision:** `payments.expires_at = now + cash_timeout_minutes` (default 10).

- A scheduler sweeps expired `PENDING` cash rows to `CANCELLED (TIMEOUT)`, drops the bill back to `OPEN`/`REQUESTED`, and releases the table from `PAYING`, emitting `payment.expired`.
- Guest can cancel an unconfirmed cash request (`cancelled_at`, `cancel_reason`); cashier can confirm as before.
- Repeat taps reuse the pending row under `SELECT … FOR UPDATE` (no duplicate rows) and are rate-limited to 3 per 10 min per session.
- Guarded in the service layer rather than with a `(bill_id, method, status)` unique index, because split-by-equal legitimately creates several CASH/PENDING rows for one bill.

**Where:** `docs/architecture.md` §7, `Payment.expiresAt/cancelledAt/cancelReason`, `RestaurantSettings.cashTimeoutMinutes`.

## D-04 — Settlement through an aggregator, not direct MFS APIs

**Concern:** bKash/Nagad/Rocket direct merchant APIs each need a separate provider agreement; the design implied they were just integrations to build.

**Decision:** **one agreement with SSLCommerz _or_ aamarPay**, whose hosted checkout carries card, bank and the three wallets. No direct provider integration.

- `payments.gateway` records the aggregator; `payments.method` records the guest's choice. The provider's reported brand wins on the receipt and mismatches are logged.
- One live aggregator per deployment (`PAYMENT_PROVIDER` env).
- The `PaymentAdapter` interface keeps a direct provider or second aggregator as a drop-in later — no API or table change.
- Refunds are manual in v1; the app records `REFUNDED` plus an audit note.

**Where:** `docs/architecture.md` §1/§7.

## D-05 — CSRF is enforced, not assumed from SameSite

**Concern:** `SameSite=Lax` is insufficient protection for cookie-authenticated staff mutations.

**Decision:** double-submit CSRF on every cookie-authenticated unsafe request: random value in a readable `csrf` cookie + `X-CSRF-Token` header, constant-time compare, bound to the refresh-token family; `SameSite=Strict` for staff cookies as defence in depth; `Origin`/`Referer` checks on all unsafe methods. Bearer `?st=` requests are exempt because they don't ride cookies.

**Where:** `docs/architecture.md` §4 (staff auth) and §9.

## D-06 — ETA is per station and based on measured times

**Concern:** `avg_prep_minutes(queue_ahead)` was vague, and one kitchen-wide "parallel slots" number ignores stations.

**Decision:** each menu item carries `station` (MAIN/GRILL/FRYER/DRINKS/DESSERT). The estimator uses the **median measured** `cooking_at → ready_at` per item over `prep_window_days` (falling back to `prep_time_minutes` under 5 samples), divides queued work by `station_capacity[station]`, takes the slowest station as the order ETA, and still lets a kitchen override win (`order_items.estimated_minutes`).

Displayed with a range, not false precision. Out of scope for v1: per-cook routing, dish dependencies, ML.

**Where:** `docs/architecture.md` §6, `MenuItem.station`, `RestaurantSettings.stationCapacity/prepWindowDays`.

## D-07 — Activation: staff-open by default, per-seating PIN never printed

**Concern:** the round-1 design printed a 4-digit PIN on the card **beside the QR**. One photo captured both secrets, and "valid all day" meant a code overheard at lunch worked at dinner. The card was self-defeating.

**Decision:**

- **Default path is staff-open.** A waiter or cashier taps _Open table_ when the party is seated → `table_session(origin = STAFF_OPEN)`. Nothing is printed, nothing is reused.
- **Fallback path is a per-seating code:** **6 digits**, `crypto.randomInt`, **argon2id** hash in `table_sessions.activation_pin_hash`, **single-use** (`activation_pin_used_at`), **15-minute TTL** (`activation_pin_expires_at`, `pin_ttl_minutes`), bound to that seating only.
- The code is displayed **only on the waiter/cashier console**, issued by a named staff member (`activation_pin_issued_by_id`), given verbally or on a slip. It is **never** printed on the card and **never** logged.
- `allow_guest_pin_activation` lets an operator turn the fallback off entirely; `allow_staff_open_table` stays on for both modes.
- Removed all "card stays valid all day" language from the architecture docs; the card now carries only the QR + full domain + restaurant name.

**Where:** `docs/architecture.md` §4, `TableSession.activationPin*`, `RestaurantSettings.pinTtlMinutes/allowGuestPinActivation`, ERD §4.

## D-08 — Lockout that cannot be used to deny service to the guests at the table

**Concern:** a per-table lockout is a remote DoS primitive — an attacker at home sprays wrong PINs at table 7 and locks the real guests out of ordering.

**Decision:** counters at three scopes with different authority.

- **Per IP** (`activation_attempts.ip_hash`, HMAC not raw): `activation_max_attempts_per_ip` (10/hour) + **exponential backoff** (`activation_backoff_base_seconds` doubling to 60 s, returned as `Retry-After`). This is where an attacker is actually stopped.
- **Per table** (`dining_tables.activation_fail_count` / `activation_locked_until`): raised **only by attempts from an IP already associated with that table** (the IP that activated it earlier, or the venue network), capped at `activation_table_lock_minutes` (5). A foreign IP can therefore never lock a table.
- **Per attempt record** (`activation_attempts`): full history with outcome (`SUCCESS`, `WRONG_PIN`, `EXPIRED_PIN`, `ALREADY_USED`, `LOCKED`, `RATE_LIMITED`) for alerts and forensics.
- **One-tap staff recovery:** waiter/cashier console action _Clear lock / re-issue PIN_ resets table counters and mints a fresh seating code, audited (`auth.lock_cleared`, `auth.pin_reissued`).
- **No CAPTCHA.** A proof-of-work/CAPTCHA in front of a 1-in-10⁶ single-use code that expires in 15 minutes adds no meaningful protection over an attempt ceiling, and it degrades a seated guest on 3G. Backoff + per-IP caps + short TTL are the control; this deviation is recorded in security.md §6.

**Where:** `DiningTable.activation*`, `ActivationAttempt`, `RestaurantSettings.activation*`, security.md §4.5 (D2), architecture.md §4.

## D-09 — MFA: mandatory for every staff role, step-up for sensitive actions

**Concern:** a single stolen staff password gives full money-moving capability; 2FA that is "available" is 2FA that is off.

**Decision:** TOTP (RFC 6238) enforced for **every staff role** — `ADMIN`, `CASHIER`, `WAITER`, `KITCHEN` — with no role exemption.

- `mfaRequired` is true for all staff accounts; a password alone never yields a session. `ADMIN`/`CASHIER` mattered most (money), but a waiter account can void a line and a kitchen account can mark food served: every role can move a table or a bill, so every role gets a second factor. Shared shift devices are the reason this was once scoped to two roles; the friction is paid once per device per shift, not per action.
- **First-enrolment grace window** (`RestaurantSettings.mfaEnrolmentGraceHours`, default **72 h**, 0–168): a new or MFA-reset account gets `User.mfaGraceEndsAt = now + grace`. Inside the window a password login returns a challenge with `mfaEnrolmentRequired: true` and **no access token** — only `/auth/mfa/enroll` and `/auth/mfa/confirm` accept that state. After it, login fails closed with **403 `MFA_ENROLMENT_REQUIRED`** until enrolment is confirmed. Grace is per account, never per role, and an admin can set it to 0 to require enrolment before a first session.
- `mfaRecoveryCodes` (argon2id hashes, single use, all invalidated when the last one is used or MFA is reset).
- TOTP seed stored **envelope-encrypted** (`mfa_secret_encrypted`, AES-GCM with a KMS-held key), never in plaintext, never logged.
- **Step-up re-auth (MFA re-prompt)** for: price/menu changes, refunds/voids/discounts, user create/role change/deactivate, table token or PIN regeneration, settings changes, large cash confirmation (`large_cash_mfa_threshold`). Recorded as `step_up_verified` on the affected row (`payments.step_up_verified`, `refunds.mfa_verified`).
- **One-time-code hygiene:** a TOTP step can be used once per account (`mfaLastUsedStep`); replaying the same 30-second window returns 401, and ±1 step drift is accepted so a slightly-off phone clock is not a support call.
- Enrolment, verification, recovery-code use and MFA reset are audited (`auth.mfa_enrolled`, `auth.mfa_verified`, `auth.mfa_recovery_used`, `user.mfa_reset`) and alerted on repeated verification failures.

**Where:** `User.mfa*` (incl. `mfaGraceEndsAt`), `MfaRecoveryCode`, `RestaurantSettings.mfaEnrolmentGraceHours`/`largeCashMfaThreshold`, `auth/mfa.service.ts`, `security/mfa.guard.ts`, `security/step-up.guard.ts`.

## D-10 — Password and token handling

**Concern:** weak hashing, long-lived tokens, and refresh tokens that never die.

**Decision:**

- **argon2id** (m=64 MiB, t=3, p=1) for passwords, PINs and recovery codes; params stored alongside the hash so they can be raised without invalidating accounts.
- **12-character minimum**, breach-list check (k-anonymity range query, no password leaves the server in clear), no composition rules, no rotation schedule (NIST-style).
- **JWT**: algorithm **pinned** (`HS256` verify with explicit alg allowlist — never `none`, never algorithm taken from the header), **10-minute** access tokens carrying `sub`, `role`, `jti`; **rotating refresh** (7 days) with **reuse detection**: presenting a rotated token revokes the entire `familyId`.
- **Revoke-all on password change** (`passwordChangedAt` compared to token `iat`), per-device revoke from the staff session list (`refresh_tokens.deviceLabel/lastUsedAt`).
- Tokens/PINs/`?st=` are compared in constant time and stored only as hashes.

**Where:** `User.password*`, `RefreshToken.familyId`, `auth/password.service.ts`, `auth/auth.tokens.ts`, security.md §5 A02/A07.

## D-11 — Login throttling: account+IP pair first, account lockout as the real defence

**Concern:** credential stuffing and timing-based account discovery.

**Decision:** three layers, with the **composite key as the primary limit**:

1. **Account + IP pair** (`scope: account_ip`, 5 attempts / 5 min) — the primary limit. Failures against `cashier@` never slow `waiter2@` signing in from the same address, and vice versa. Applies to `/auth/login`, `/auth/mfa/verify` and (as `session_ip`) `/auth/refresh`.
2. **Per-IP ceiling** — coarse second layer: strict off-site (10 / 5 min) and **looser for venue traffic** (**20 logins / min**), because a venue address legitimately carries a shift change, several terminals and the office PC at once. 20/min clears an eight-person shift change inside ten seconds and still bounds a scripted flood from one address; the same ceiling applies to `/auth/mfa/verify`, since every login now has two halves (D-09). It exists to stop a flood, never to arbitrate one account.
3. **Per-account lockout with exponential backoff** — the real anti-guessing control. `users.failed_login_count` + `locked_until` follow the _account_ regardless of address, so rotating IPs buys an attacker nothing. Short, self-clearing, clearable by a user-administering role, audited and alerted on spikes.

Also **generic** `INVALID_CREDENTIALS` for both wrong password and unknown email, with the same code path cost (dummy argon2id verify for unknown users so timing is uniform), and no "this email exists" anywhere (password reset is admin-initiated only).

**Where:** `auth/throttle.ts` (composite-key limiter + backoff), `User.failedLoginCount/lockedUntil`, `x-rate-limit` on `/auth/login`, `/auth/mfa/verify`, `/auth/refresh`, security.md §5 (A07).

## D-12 — Payment integrity: hosted checkout, server-side money, replay-proof webhooks, dual control

**Concern:** amount tampering, double payment, forged/replayed callbacks, refund abuse, card-data exposure.

**Decision:**

- **Hosted checkout only** (SAQ A). We never render a card field; no PAN, CVV or wallet credential reaches our servers, logs or error reports. A log **scrubber** and a CI test fail the build if PAN-like data appears.
- **Money is always computed server-side** from `order_items` + bill snapshot; a client-sent amount is compared and rejected with `AMOUNT_MISMATCH` (logged as an anomaly). `payments.gateway_amount/gateway_currency/amount_matches` record what the aggregator asserted.
- **Webhook/IPN**: signature verification, timestamp tolerance, server-side **re-query** of the aggregator (never trust the callback body alone), match on transaction id + amount + currency + bill, raw-body capture, optional source-IP allowlist, and a **replay store** (`processed_webhook_events` unique on `(provider, external_event_id)`) inserted before any state change.
- **Concurrency**: `SELECT … FOR UPDATE` on the bill, serializable retry for split allocation, idempotency keys on initiate/confirm/refund, `amount_paid >= total` as the only close condition. Double-pay is a failing test, not a hope.
- **Reconciliation**: nightly `reconciliation_runs` (expected vs settled, mismatch count, detail JSON) with alerting.
- **Cash**: staff confirmation only, audited (`confirmed_by_id`, `step_up_verified` above `largeCashMfaThreshold`), TTL expiry.
- **Refunds/voids/discounts**: admin + MFA step-up + reason, **dual control** above `dualControlRefundThreshold` (`refunds.secondApproverId`, `bills.discountSecondApproverId`), full hash-chained audit.
- **Fraud limits**: `maxPaymentAttemptsPerSession`, per-method/IP velocity, anomaly alerts on repeated mismatches/failures.

**Where:** `Payment.gateway*`, `Refund`, `ProcessedWebhookEvent`, `ReconciliationRun`, `Bill.discount*`, `payments/*`, security.md §8.

## D-13 — Uploads: magic bytes, re-encode, ClamAV, separate origin

**Concern:** an image upload is the classic trojan/polyglot route into the admin UI and the guest browser.

**Decision:** menu images only (no documents, no SVG).

- Allow-list by **magic bytes** (JPEG/PNG/WebP), never by extension or `Content-Type`; `uploads.declaredType` vs `detectedType` recorded and mismatches rejected.
- Size cap (5 MB), pixel-dimension cap, **re-encode with sharp** (strips EXIF, ICC oddities and embedded payloads), random storage key (no user-controlled path, no traversal).
- **ClamAV scan** before availability; `uploads.status` moves `PENDING → SCANNING → CLEAN|QUARANTINED|REJECTED`; only `CLEAN` is ever served; quarantined bytes stay in a private bucket.
- Served from **object storage on a separate cookieless host** with `Content-Disposition: inline; filename="…"` (safe), `X-Content-Type-Options: nosniff`, long cache + immutable, never from the app origin (so a compromised image can't touch app cookies).
- Alt text is operator-supplied and rendered as text.

**Where:** `Upload`, `UploadStatus`, `uploads/*`, security.md §4.2 (T-9).

## D-14 — QR tampering (sticker swap)

**Concern:** an attacker prints their own QR sticker over the table card and harvests payments or credentials.

**Decision:** make the swap visible and the clone useless.

- Card prints the **full short domain** in plain text (e.g. `qr.bhojondine.com/t/7fA2…`) plus the restaurant name — a guest can see a different domain on the sticker.
- Guest page header renders **verified** restaurant name, logo and table number from the server before any payment step.
- Payment only on our domain; redirects restricted to `allowed_payment_hosts`; **no client-supplied redirect URL is ever honoured** (open-redirect protection).
- Tamper-evident/void stickers or lamination; daily QR inspection in the opening checklist.
- `POST /admin/tables/:id/rotate-token` revokes every printed copy instantly; rotation is audited.
- HSTS preload, `CAA` record, look-alike-domain watch, `security.txt` for reports.

**Where:** `DiningTable.token/tokenRevokedAt`, `RestaurantSettings.verifiedDomain/allowedPaymentHosts`, deployment.md §8.

## D-15 — Hash-chained, append-only audit log

**Concern:** an insider who can edit the audit trail can hide fraud.

**Decision:** every money/menu/user/settings change appends a row whose `hash = H(prev_hash ‖ seq ‖ actor ‖ action ‖ entity ‖ before ‖ after ‖ timestamp)`. `seq` is a monotonic `BigInt`; `prevHash` links to the previous row.

- Appends only: the DB role has `INSERT` and `SELECT` on `audit_logs` — no `UPDATE`/`DELETE` grant (migration role can, as break-glass, but that itself is audited and alarmed).
- A verifier (`GET /admin/audit/verify`) walks the chain and reports the first break.
- Logs are shipped off-host to an append-only store (deployment.md §7), so deleting the local table is detectable.
- Recorded fields: actor (`userId` + `actorType`), `action`, `entity`/`entityId`, `before`/`after`, `metadata`, `ip`, `userAgent`, `requestId`.
- This is the non-repudiation backbone for R1–R4 in the threat model.

**Where:** `AuditLog.seq/prevHash/hash/before/after/requestId`, `audit/audit.chain.ts`, `audit/audit.verify.ts`.

## D-16 — Realtime authorization and abuse limits

**Concern:** sockets are a second, easily-forgotten authorization surface; a client that can join any room can watch or forge other tables' state.

**Decision:** authenticate on connect (staff access token or guest session cookie/`?st=`); authorize **every** room join server-side (guests only their own `session:`/`table:`/`game:` rooms, staff by role); strict origin check; `maxHttpBufferSize` cap; per-socket event budgets; zod-validate every inbound event; disconnect + temporary ban on abuse. Game state stays server-authoritative — clients send intents, never state.

**Where:** `realtime/gateway.ts`, `realtime/room-authz.ts`, security.md §4.6 (E3) and §4.5 (D5).

## D-17 — Privacy: minimise, retain, anonymise

**Concern:** collecting guest data "just in case" creates liability with no product value.

**Decision:** no guest accounts; email only when the guest requests an e-bill, with consent text and `bill_emails.consentAt`; optional name. Retention is configuration: `sessionRetentionDays` (90) and `billEmailRetentionDays` (365), enforced by a daily job that nulls emails/device fingerprints/review comments and stamps `reviews.anonymizedAt`. IPs are stored only as HMACs (`activation_attempts.ipHash`), analytics are aggregated, and export/delete-on-request is a documented admin flow. Local data-protection law applies with the venue as controller.

**Where:** `BillEmail.consentAt`, `Review.anonymizedAt`, `RestaurantSettings.sessionRetentionDays/billEmailRetentionDays`, deployment.md §11.

## D-18 — Validation, injection and output safety rules

**Concern:** the cheapest way for an attacker in is an input the code trusts.

**Decision:**

- **Every** REST input validated by zod (shared package) / `class-validator` with `forbidNonWhitelisted`, type/format/length/range checks and UUID validation — unknown fields are rejected, which also kills mass assignment.
- **Prisma only.** `$queryRawUnsafe` and `$executeRawUnsafe` are banned by an ESLint rule; the only raw SQL permitted is `$queryRaw` with tagged-template bound parameters, and each such use must be listed in security.md §16 with a justification.
- No `exec`/`spawn`, no `eval`/`new Function`, no dynamic `require`, no string-built SQL/paths/filenames from user input.
- **CSV/Excel**: cells starting with `= + - @` (or tab/CR) are prefixed with `'`.
- **Email**: CR/LF stripped from every header field, addresses parsed and re-serialised.
- **PDF**: user text escaped; no HTML→PDF with unsanitised input.
- **XSS**: React text rendering only; no `dangerouslySetInnerHTML`; if rich text ever appears, DOMPurify with an allowlist. CSP with per-request nonce, no `unsafe-inline`, Trusted Types where the browser supports it; `nosniff`, `frame-ancestors 'none'`, `Referrer-Policy: same-origin`.

**Where:** `common/validation/*`, `.eslintrc.cjs`, `security/headers.ts`, `analytics/export.service.ts`, `mail/transport.ts`.

## D-19 — Deny-by-default authorization with a CI matrix

**Concern:** "remember to add the guard" is how authorization bugs ship.

**Decision:** a **global** guard denies everything unless a handler is explicitly annotated (`@Public`, `@Roles(...)`, `@GuestScope`). Guest queries are scoped by the server-held session (`session_id` + `table_id` from the cookie/`?st=`, never from a body/query id). Analytics, moderation and staff-rating views are admin-only. A generated **authorization matrix test** enumerates every route × role × ownership combination and **fails the build** if a route has no declared policy or a role accesses something it shouldn't. Postgres RLS is available as an optional second layer.

**Where:** `common/guards/rbac.guard.ts`, `common/policy/*`, `common/scope.guard.ts`, `test/authz-matrix.spec.ts`, security.md §5 A01.

## D-20 — Supply chain and build integrity

**Concern:** a compromised dependency or Action is the most likely route to running someone else's code in production.

**Decision:** committed lockfile; `npm ci` only; exact pins; `--ignore-scripts` unless a package is reviewed and allowlisted; `npm audit` + OSV-Scanner + Trivy + CodeQL/Semgrep + gitleaks in CI, blocking on high/critical; Dependabot with mandatory review; CycloneDX SBOM per release; provenance verification where published; a short, justified dependency list. Repo: signed commits, protected `main`, required review, 2FA on repo and cloud accounts, Actions pinned by commit SHA, least-privilege `GITHUB_TOKEN`.

**Where:** `.github/workflows/*`, `Dockerfile`, `docs/security.md` §11, checklist §6.

## D-21 — Infrastructure, secrets and backup posture

**Concern:** the app is only as strong as the host, the credentials and the ability to recover.

**Decision:** non-root read-only containers with all capabilities dropped; secrets in a platform secret store per environment, rotated on a documented schedule; two DB roles (DML-only app, DDL-only migration); append-only grant on `audit_logs`; DB private with TLS; encrypted, versioned, off-site backups with **RPO 15 min / RTO 2 h** and a monthly restore drill; TLS 1.2+, HSTS preload, CAA, WAF/CDN with bot protection; guest WiFi on an isolated VLAN with client isolation and no route to staff/POS/printers; staff devices in kiosk mode with auto-lock, updates and EDR.

**Where:** `docs/deployment.md` §2–§8, checklist §7.

## D-22 — Availability, degradation and abuse budgets

**Concern:** a single feature being hammered (or broken) must not take down ordering and payment.

**Decision:** three-tier rate limiting (edge WAF → API per IP/session/account → per feature), hard caps on body size/timeouts/pagination/analytics cost, per-feature budgets (orders, calls, payments, activation, reviews, games), review spam controls (one review per item per session, profanity filter, moderation queue with `Review.status` defaulting to `PENDING`), and module isolation so games/analytics failures leave ordering, kitchen, payment and reviews working.

**Where:** `RestaurantSettings.maxPaymentAttemptsPerSession`, `Review.status/moderationReason`, architecture.md §10, security.md §4.5.

## D-23 — Guest "I'm seated" request with one-tap staff approval

**Concern:** staff-open activation is the default, but it depends on a waiter noticing a party sitting down. If nobody notices, the guest stares at a browsing-only page and has no way to ask for attention that isn't the louder (and more rate-limited) waiter-call channel. The opposite failure is equally real: a free-text or unthrottled "seat me" button becomes console spam.

**Decision:** a distinct, low-friction request channel with staff as the approver.

- **Guest side:** with no active session, the guest page offers **I'm seated** (`POST /t/{token}/seating-request`, optional party size). It creates a `seating_requests` row (`PENDING`) with `expires_at = now + seating_request_ttl_minutes` (10) and pushes `seating.requested` to the waiter/floor rooms.
- **Staff side:** the waiter console lists **"Table N — ready to be seated"** oldest-first with request age (and party size when given). **Approve** is one tap → creates the `STAFF_OPEN` session, sets `APPROVED` + `resolved_by_id`/`resolved_at`, emits `seating.approved`. **Decline** sets `DECLINED`. Both are audited (`session.opened_from_request`).
- **Rate limit:** **1 per 2 minutes per table** (`seating_request_cooldown_seconds`, 120). A repeat inside the window returns the existing pending request rather than creating a second one, so double-taps and two guests at one table can't flood the queue. Per-IP caps apply on top.
- **Auto-expiry:** a sweep flips overdue `PENDING` rows to `EXPIRED` and emits `seating.expired`; nothing stale silently occupies the console, and the guest gets a clear "call a waiter" fallback.
- **Already occupied:** if a session is active, the request is rejected with `TABLE_ALREADY_OCCUPIED` — the guest only needs to reload.
- **Why not reuse waiter calls?** A seating request is pre-session (no `session_id` yet), has different semantics (approve vs acknowledge), and needs its own cooldown/expiry. Folding it into `waiter_calls` would have meant nullable sessions and a reason-specific state machine inside a table designed for post-order calls.
- **Why not let the guest self-activate?** That would reopen exactly the gap A1 closed — a QR photo from home ordering food. Approval stays a human decision; the request only shortens the wait.

**Where:** `SeatingRequest` + `SeatingRequestStatus`, `RestaurantSettings.seatingRequestCooldownSeconds/seatingRequestTtlMinutes`, `docs/architecture.md` §4 (activation) and §5 (event catalog), security.md §4.5 (D9), `seating/*` module (Step 2).

## D-24 — Seating-request abuse budget, with staff-visible standing (revised by D-25)

**Concern:** "I'm seated" is cheap to press and cheaper to script. The table cooldown (D-23) caps the rate but not persistence: one device can keep asking for an hour, filling the console with noise and training staff to ignore the queue — the worst outcome for the guests who genuinely need seating. Staff also can't tell a serial requester from a first-time guest, and punishing the table would hit innocent parties.

**Decision:** count strikes against a **budget key**, never against a table as a whole, and show the standing to staff. _(Revised in round 4: the key is an IP for off-site traffic and a device+table for traffic from the venue's own network — see D-25.)_

- Every request records its `source` (`VENUE` / `OFF_SITE`) and the `budget_key_hash` it was counted against. Standing rows live in `seating_request_budgets`, keyed by `keyType` (`IP_ADDRESS` for off-site, `DEVICE_TABLE` for venue traffic) with `declinedCount`, `expiredCount`, `approvedCount`, `blockedUntil`, `blockReason`, `lastSeenAt`. Addresses are only ever stored as HMACs.
- **What counts:** `DECLINED` and `EXPIRED` add a strike. An **approval never penalises** and clears any active block — staff confirming a real party is the strongest possible signal.
- **Threshold:** at `seatingRequestIpStrikeLimit` (default 3) the IP is blocked for `seatingRequestIpBlockMinutes` (default 60) and requests return **429 `SEATING_IP_BLOCKED`** with deliberately generic copy ("ask a member of staff directly") so an attacker learns nothing about the counters.
- **Staff visibility:** the waiter console shows the requesting IP's standing beside each row — "3 declined · 4 expired" plus a fingerprint prefix (`a1b2c3d4`) — and greys out known serial requesters. The count comes from the same row that drives the block, so what staff see and what the system enforces can never disagree.
- **Override:** a manager (CASHIER/ADMIN) can lift a block from the console (`DELETE /staff/seating-budgets/{fingerprint}`), which resets the counters for either key type. Audited — a lift is a decision someone owns, and the shared-address case (carrier NAT, or a venue whose ranges aren't configured yet) is exactly when it's needed.
- **Isolation:** blocking a key never locks the table and never affects other keys. Off-site traffic is blocked per IP; venue traffic is blocked per device+table only (D-25). A shared address that is _not_ in `venueIpRanges` (carrier-grade NAT, a guest hotspot) can still see collateral blocking, which is why the override exists, the limit is configurable (set `0` to disable), and a venue that adds its CIDRs stops being keyed by IP at all.
- **Retention:** standing rows are pruned after 30 days of inactivity; they exist for abuse control, not for profiling.

**Where:** `SeatingRequestBudget`, `SeatingRequest.source/budgetKeyHash`, `RestaurantSettings.seatingRequestIpStrikeLimit/seatingRequestIpBlockMinutes`, `GET /staff/seating-requests` (`standing` block + on-site-first ordering), `DELETE /staff/seating-budgets/{fingerprint}`, socket `seating.standing_changed`, security.md §4.5 (D9).

## D-25 — Venue traffic is never IP-keyed; only tables and devices are

**Concern:** every IP-keyed control assumes an address belongs to one actor. Inside a restaurant it doesn't: the guest WiFi hands hundreds of devices one public address (often carrier-grade NAT in Dhaka), and the staff VLAN adds a few more. Applied literally, the D-24 seating block, the D-08 activation lockout and the global IP throttle would let **one abusive device throttle the entire venue** — the exact opposite of their intent. A guest who fat-fingers a PIN could stop the next table from activating; a scripted seating spammer could lock out every diner on the WiFi.

**Decision:** classify each request, then choose the key by class.

- **Classification.** The resolved client address is matched against `RestaurantSettings.venueIpRanges` (CIDR list, admin-editable, audited on change, empty = everything off-site). A match marks the request `source = VENUE`. Classification only ever _relaxes_ IP-keyed limits — it never grants access to anything, so forging it buys nothing.
- **Keying.** For venue traffic, every IP-keyed control is replaced by a **`tableId` + device id** key (`X-Device-Id`, a first-party random value stored client-side; falls back to `tableId` alone when absent). Concretely: seating budgets become `DEVICE_TABLE` rows, activation lockout counts per device+table instead of per address, and the global IP throttle plus guest endpoint throttles count per session/table.
- **Auth is the same problem, one step further.** Staff share the venue address too, so `/auth/login`, `/auth/mfa/verify` and `/auth/refresh` key **primarily on an account (or session) + IP pair** for everyone — that part needs no classification. The per-IP ceiling behind it _is_ class-aware: strict off-site, looser for venue traffic (20 logins/min), since it only exists to stop a scripted flood and a shift change is not an attack. Account lockout, which follows the account regardless of address, remains the real control (D-11).
- **Never a blanket venue block.** `venueIpRanges` addresses never produce an `IP_ADDRESS` budget row. The only thing that can be blocked is one device at one table, or one table session.
- **Off-set unchanged.** Non-venue traffic keeps strict per-IP limits and the D-24 strike/block rules; nothing was loosened for the internet.
- **Visibility.** Seating requests from off-site addresses are flagged **"off-site"** in the waiter console and ranked **below** on-site requests (on-site first, oldest first within each group). They are not hidden — guests on mobile data are legitimate, they just deserve a second look.
- **Why a device id and not a cookie session:** seating requests happen _before_ a session exists, so there is nothing else stable to key on. The id is explicitly not an authenticator, is never used for authorization, and rotating it only resets that device's own budget — an acceptable trade for keeping the venue's other tables working.

**Where:** `RestaurantSettings.venueIpRanges`, `TrafficSource`, `SeatingBudgetKey`, `SeatingRequestBudget`, `SeatingRequest.source/budgetKeyHash`, `ActivationAttempt.source/budgetKeyHash`, `x-rate-limit.venue` on the affected operations (including the auth endpoints), `GET /staff/seating-requests` ordering, D-11 (revised), D-24 (revised), security.md §4.5 (D10) and §14 (venue-traffic test).

## D-26 — Which address is "the client": trusted proxies only

**Concern:** with venue classification in play, a spoofed address is no longer only a rate-limit nuisance — it decides which keying rules apply. Anything that trusts `X-Forwarded-For` unconditionally lets a client claim any address it likes, including a venue one.

**Decision:**

- The client address is the TCP peer by default. `X-Forwarded-For` is read **only** when the peer is inside a trusted proxy range, configured by `TRUSTED_PROXY_CIDRS` (env, per environment) — deliberately **not** an admin-editable setting, so a compromised admin account cannot widen the trust boundary.
- Parsing walks **from the right** past `trustedProxyHops` entries, using the first untrusted hop; client-supplied left-hand entries are ignored. Malformed values, more than 10 hops, or entries that fail to parse cause the peer address to be used.
- Because spoofing only ever downgrades a request to _off-site_ (the stricter branch), a forged header cannot buy relaxed limits, and the failed match is logged as `traffic.classification_mismatch` for alerting.
- The WAF/CDN must overwrite (not append to) `X-Forwarded-For` at the edge, and the origin security group accepts traffic only from it; these are deployment requirements, tracked in `deployment.md` §8 and the checklist.

**Where:** `RestaurantSettings.trustedProxyHops`, `TRUSTED_PROXY_CIDRS` env, `common/request-context.ts` (Step 3), security.md §4.1 (S9) and §9, deployment.md §8.

## D-27 — Step-up re-authentication does not burn the TOTP window

**Concern:** a TOTP code is valid for 30 seconds and `User.mfaLastUsedStep` records the highest accepted step so a code
cannot be replayed. Step-up (`POST /auth/step-up`, required for price/refund/user/PIN changes) asks for a code again. If
step-up consumed the step, an administrator could not approve two sensitive actions in the same half-minute — the second
attempt would be refused with 401 for a code the server had itself just accepted, and the only workaround would be
"wait 30 seconds", which teaches staff to disable MFA rather than use it.

**Decision:** login consumes the step (`verifyLoginCode` writes `mfaLastUsedStep`); step-up verifies the code against the
current window **without** consuming it (`verifyStepUpCode`). The replay risk this leaves is negligible: step-up already
requires the password _and_ a purpose-bound intent, so a code captured in transit is useless without both. Login replay
protection — the case where an observed code alone would be enough — is unchanged.

**Where:** `auth/mfa.service.ts` (`verifyLoginCode` vs `verifyStepUpCode`), `auth/auth.service.ts → stepUp`,
`test/auth-session.e2e-spec.ts` SESSION-08/09 (two step-ups in the same window), D-09.

## D-28 — The initial migration is written by hand and verified in CI

**Concern:** `prisma generate`/`migrate` need the Prisma engine binaries, which cannot be downloaded in the build
sandbox used for this step. Shipping a schema with no migration means every environment creates its tables ad hoc;
shipping a migration nobody executed means the first `migrate deploy` on a real database is the first test.

**Decision:**

- `apps/api/prisma/migrations/0001_init/migration.sql` is generated from `schema.prisma` by a deterministic script and
  committed. It is normal, reviewable SQL: 28 enum types, 36 tables, 63 foreign keys, indexes — snake_case columns
  matching every `@map`, `CamelCase`-quoted enum types, `ON DELETE` actions as declared in the schema.
- **CI executes it against PostgreSQL 16** (`ci.yml` → `database` job): `migrate deploy`, then `db:seed`, then boots the
  API and requires `/health/ready` to report `driver: prisma`. A migration that does not run cannot merge.
- The same job runs `prisma migrate diff --from-migrations --to-schema-datamodel` and reports drift. It is advisory for
  now because the engine's own diff output includes index decisions we model explicitly; it becomes blocking once the
  first `migrate dev` regeneration has happened against a real database.
- The runtime never runs migrations: `migrate deploy` is a release step (compose `migrate` service, Render pre-deploy
  command, Railway release phase). A read-only container filesystem cannot write a migration journal anyway.

**Where:** `apps/api/prisma/migrations/0001_init/migration.sql`, `.github/workflows/ci.yml` (`database` job),
`docker-compose.yml` (`migrate` service), `docs/deployment.md` §9.

## D-34 — The payment gateway is chosen by validated configuration, never by a default

**Context:** the first cut of the payments module read `process.env` inside a provider factory, fell back to the mock
gateway, and shipped `mock-gateway-secret-for-tests` as its HMAC key. A production deployment with a missing
`PAYMENT_GATEWAY` would therefore have taken money through an in-memory ledger that anybody can forge a webhook for —
the failure mode would have been silent, and only visible in the settlement report.

**Decision:**

- `PAYMENT_GATEWAY`, `MOCK_GATEWAY_SECRET`, `SSLCOMMERZ_STORE_ID`, `SSLCOMMERZ_STORE_PASSWORD`, `SSLCOMMERZ_SANDBOX`
  and `PAYMENT_RETURN_BASE_URL` are part of the validated environment schema, and the resolved values arrive through
  `AppConfigService.payments` — no other code reads them.
- There is **no default**. A missing or misspelled `PAYMENT_GATEWAY` stops the boot with a list of variable names.
- In production the value must be `sslcommerz`; the store ID and password must be present, `SSLCOMMERZ_SANDBOX` must be
  explicitly `false`, and a `MOCK_GATEWAY_SECRET` in the environment is itself a boot error.
- Outside production the mock is available only when asked for by name, with a secret from the environment that passes
  the same entropy checks as other secrets. `RETIRED_MOCK_SECRET` (the value that shipped in git history) is refused by
  the schema _and_ by the gateway constructor, and the constructor also refuses to run under `NODE_ENV=production`, so
  there is no path — config, DI, or a stray `new MockGateway()` — that reaches the mock in production.
- The mock signs webhooks with HMAC-SHA256 over the raw bytes, so the same code path is exercised in tests.

**Trade-off:** a fresh checkout will not boot without `PAYMENT_GATEWAY` and a mock secret. That is the point: the
alternative is a default that is wrong in the one environment where it matters. `.env.example` and
`docker-compose.yml` show the two legal settings, and compose refuses to start without `MOCK_GATEWAY_SECRET`.

**Where:** `apps/api/src/config/env.schema.ts` (`validatePayments`), `apps/api/src/payments/payments.module.ts`,
`apps/api/src/payments/mock.gateway.ts`, `apps/api/test/payments.e2e-spec.ts` (`PAY-11`, `PAY-12`),
`apps/api/src/config/env.schema.spec.ts`.

## D-35 — `val_id` validates, `tran_id` identifies: the SSLCommerz webhook contract

**Context:** an SSLCommerz IPN carries both `val_id` (the validation handle) and `tran_id` (our own reference). The
validation API is keyed by `val_id`; the merchant transaction-ID API is keyed by `tran_id`. Using one where the other
belongs either fails every real webhook or, worse, validates a transaction that is not the one we are settling.

**Decision:**

- `PaymentGatewayPort.fetchTransaction` takes `{ reference, valId }`. With a `valId` (webhook) the adapter calls
  `validationserverAPI.php?val_id=…`; without one (redirect return) it calls `merchantTransIDvalidationAPI.php?tran_id=…`
  and reads the matching entry out of the `element` list.
- Either way the returned `tran_id` must equal the reference we hold, or the adapter raises `REFERENCE_MISMATCH` and the
  service answers 422 without touching the bill.
- The amount and currency always come from the gateway's answer, never from the posted fields — the signature proves the
  post came from SSLCommerz, not that its numbers are ours.
- The redirect-return route (`GET /payments/returns/:provider?tran_id=…`) settles only after the same confirmation, and
  is idempotent, so a guest refreshing the page cannot double-credit a bill.
- The adapter is tested against recorded fixtures of the documented sandbox IPN and both validation responses
  (`apps/api/test/fixtures/sslcommerz/`), and `docs/payments-sandbox.md` is the manual walkthrough that keeps those
  fixtures honest.

**Where:** `apps/api/src/payments/sslcommerz.gateway.ts`, `apps/api/src/payments/gateway.port.ts`,
`apps/api/src/payments/payments.service.ts`, `apps/api/test/fixtures/sslcommerz/`, `docs/payments-sandbox.md`.

## D-36 — Step 5b: money coming back out, the daily check, and the things that were missing

**Context:** the first cut of step 5 shipped bills and payments but stopped at the point money leaves the system.
Refunds, voids, the daily reconciliation, per-address payment velocity limits, the e-bill email/PDF and reviews with
moderation were not built and were not written down as deferred, which made the step look finished when it was not.
This decision records all six, what each one guards against, and where its tests live.

**Decision:**

- **Refunds and voids** (`payments/refunds.service.ts`). Three gates, in order: a step-up token scoped to `REFUND`
  (enforced by the guard, so a stolen session is not enough), dual control when the amount is at or above
  `dualControlRefundThreshold` (a second, _different_, active staff member; self-approval refused), and a reason of at
  least three characters with no control characters. The refund is a row, not a mutated field, so history survives; a
  partial refund leaves the bill `PARTIALLY_PAID` and a full one flips the payment to `REFUNDED` and decrements
  `amountPaid` in paisa. Every refund is audited with both approvers, the reason and the remaining refundable amount.
  A **void** is the same path for an unsettled attempt.
- **Daily reconciliation** (`reconciliation/`). The aggregator does not push a settlement file, so a human downloads
  it; the adapter reads one JSON per provider and business date from `SETTLEMENT_REPORT_DIR`. The comparison is by
  **reference**, not by total — two offsetting errors cancel in a total and hide each other. Every mismatch is an alert
  (audit `reconciliation.mismatch`, staff broadcast, error log), the ledger is never rewritten to agree with the
  report, and a **missing report is a `FAILED` run**, never a clean one. The job runs after 02:00 UTC for yesterday and
  is idempotent per business date.
- **Velocity limits** (`payments.service.ts`). The per-session attempt cap stops one table being hammered; the
  per-client-address cap (default 20 attempts per hour, `PAYMENT_VELOCITY_*`) stops a script cycling tables, which is
  what card testing looks like. Both are count-and-refuse, not count-and-log.
- **E-bill** (`billing/ebill.service.ts`, `billing/pdf.ts`, `mail/`). The address is validated for header injection
  _before_ the mailer sees it — CR, LF, NUL, `<>` and quotes are refused — and the subject is built from our own data
  only. The PDF is generated locally with escaped text: `\`, `(` and `)` are escaped and control characters stripped,
  so a dish named `) Tj 0 0 Td (` prints as text instead of emitting operators. Delivery is recorded
  QUEUED → SENT/FAILED, so a receipt a guest never got is visible rather than assumed.
- **Reviews and moderation** (`reviews/`). A guest may only review a dish they ordered in their own session, only once
  per dish, and may only read their own reviews — the session token is the authorization boundary, and reading another
  session's review is a 404 rather than a lookup. Reviews start `PENDING`; only `PUBLISHED` rows are served to the
  public menu, so hiding one removes it everywhere; moderation is `ADMIN`-only and audited with its reason.

**Tests (all in `apps/api/test/`):** `step5b.e2e-spec.ts` — `RF-01…05` (refund without step-up refused, wrong-purpose
token refused, dual control including self-approval, partial/full refund arithmetic, control characters in the reason),
`VL-01` (per-address velocity across tables), `RC-01` (mismatch alert, then a clean match), `EB-01` (CRLF and
angle-bracket payloads refused, nothing sent), `EB-02` (PDF escaping with a hostile dish name); `reviews.e2e-spec.ts` —
`RV-01…07` (only ordered dishes, no duplicates, cross-session IDOR, hidden review disappears from the menu,
ADMIN-only moderation, anonymous name never exposed).

## D-37 — What the container scan is responsible for, and why the image patches itself

The `container` job scans the runtime image with Trivy at `HIGH,CRITICAL`, `--ignore-unfixed`, and fails the job on
any finding that has a fix. Two things about _what_ it scans are deliberate.

- **OS packages only** (`--vuln-type os`). Language dependencies are already gated by the blocking
  `npm audit --omit=dev --audit-level=high` job (with its own advisory database and severity policy), by Dependabot, and
  by CodeQL. Scanning `node_modules` a second time inside the image produced a differently-calibrated verdict on the same
  packages, with no owner for the difference and no way to fix it except by arguing with the second tool. The image is
  responsible for the base operating system; npm is responsible for npm.
- **The runtime stage upgrades Debian before it installs.** The base tag freezes whatever Debian shipped when the image
  was published: with `node:22.22.3-bookworm-slim` the scan reported 19 fixable findings — `libpcre2-8-0`,
  `libpam*`, `apt`/`libapt-pkg6.0` — that Debian had already fixed in point releases (`10.42-1+deb12u1/u2`,
  `1.5.2-6+deb12u3`, `2.6.2`). A rebuild on our side can clear those; waiting for the Node tag to be republished cannot.
  The trade-off is that the image moves with the Debian point release instead of the Node tag, so a build is not
  byte-reproducible across weeks. That drift is not silent: the SBOM and the scan are regenerated on every build and
  both are published on the run.

The gate itself was also rebuilt while this was being made to pass. Trivy exits non-zero both for "found something" and
for "could not run", so the exit code decides nothing: the scan writes JSON to a mounted directory, and a separate step
reads `Results[].Vulnerabilities[]` and fails only on findings with a `FixedVersion`. A database or registry outage is a
**warning** annotation and a green job — it says the scan proved nothing, it does not pretend the image is clean. Each
finding is emitted as an annotation and as a table in the job summary, because the job log is not always retrievable from
CI tooling.

One bug is worth recording, because it hid all of the above for two runs: the verdict script was fed to `node` through an
**unquoted** heredoc, so bash expanded every `${…}` template literal, hit `bad substitution` on the first one, and exited
1 before node ever started. The check therefore only ever said "Process completed with exit code 1", and no finding was
ever named. The heredoc is quoted now, and the script is syntax-checked (`node --check`) as part of the same step.

## D-38 — Payment velocity by traffic class: the venue is not a client address

The first velocity rule counted every payment attempt per client address and refused at
twenty an hour. Behind one venue NAT address that is not a fraud control, it is a queue:
the whole room shares the address, so the twentieth guest of the evening is refused along
with a card-testing script, and the counter never even looks at the thing that distinguishes
them — whether the attempt **failed**.

`PaymentVelocityService` separates the two populations (`trafficClass`, D-25):

| Who               | Counted                      | Blocked at                                                         | Why                                                                                |
| ----------------- | ---------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Off-site          | every attempt, per address   | `PAYMENT_VELOCITY_MAX_ATTEMPTS` (20/h)                             | there is no shared-address excuse outside the venue                                |
| Venue, per device | **failed/declined** attempts | `PAYMENT_VENUE_DEVICE_FAILURES` (3/h)                              | trying a stolen card until it works is per-device behaviour; a mistyped PIN is not |
| Venue, per table  | every attempt                | `PAYMENT_VENUE_TABLE_ATTEMPTS` (60/h)                              | bounds one table without expressing an opinion about the room                      |
| Venue, whole room | every attempt                | **never blocks** — `PAYMENT_VENUE_CEILING_ATTEMPTS` (500/h) alerts | a busy Friday must not look like an attack                                         |
| Venue, whole room | failures                     | **never blocks** — `PAYMENT_VENUE_FAILURE_ALERT` (20/h) alerts     | a card-testing run across many devices is visible without cutting off trade        |
| Any               | attempts per session         | `enforceFraudLimits` (8 / 10 min, from the database)               | the durable per-bill bound                                                         |

The device is `X-Device-Id` when the browser sends one, otherwise the session — a table
holds one session token, so rotating sessions still meets the per-table and room bounds.
Admission happens **after** the idempotency check, so a client retrying a request has not
made a second attempt.

Limits are per process and in memory, as the counter they replace was: a restart clears the
window, and the durable bounds remain the per-session cap and the payment rows themselves.
The HTTP rate limit in front of `POST /payments` was raised to 120/min for venue traffic for
the same reason the service rule changed — it is a flood ceiling, not a fairness control,
and with 30 it would have refused the fortieth table before the velocity logic ever ran.

`VL-02` proves the room case (forty tables, one address, forty completed payments, an alert
and no refusal); `VL-03` proves the device case (three declines block that device alone,
while another device at the same address pays).

## D-39 — The e-bill leaves through the restaurant's own mailbox

Mail is not a platform dependency. The restaurant's address is on the bill, its domain's
reputation carries it, and the credential is a mailbox the restaurant can revoke — so the
transport is **SMTP to the restaurant's own mailbox**, with no third-party email service
between the guest and the restaurant.

- **The adapter is Nodemailer** (`10.6.3`, pinned exactly) — the SMTP client, not a mail
  service. It is the one runtime dependency this step adds, it is covered by the blocking
  `npm audit` job like everything else, and `SmtpMailer` wraps it: transport options are
  built here, headers are stripped here, and failures are reduced to a class name here, so
  the library's own logging and defaults are never the last word. The first pin was 6.9.16,
  which the audit job rejected: that line carries a set of recipient-parsing and TLS
  advisories (including a DNS-cache `servername` reuse that can leak SMTP credentials
  between transports), fixed only in 10.x. The dependency gate caught it before the branch
  could merge, which is the gate doing exactly its job.
- **Configuration is fail-closed.** `MAIL_TRANSPORT` has no default outside a test run;
  production must name `smtp` and carry `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`,
  `MAIL_FROM_NAME` and `MAIL_FROM_ADDRESS`, and `recording` is refused there. TLS is 1.2
  minimum with certificate verification always on, and on 587 `requireTLS` makes the
  upgrade mandatory — there is deliberately no flag to loosen either. The password comes
  from the environment, never the database, and the log scrubber redacts both
  `SMTP_PASSWORD=…` and `smtpPassword: …`.
- **`RecordingMailer` is a test double, and behaves like one.** It is only the default
  under `NODE_ENV=test`; elsewhere it must be asked for by name, it refuses to be
  constructed in production, and it retains bodies and addresses **only** in a test run.
  A development machine gets a counter.
- **The endpoint is a bill-request, not a mail relay.** A guest can type any address, so
  sending is bounded by ownership and budget: only a `PAID` bill of the guest's own
  session, at most `MAIL_SENDS_PER_BILL` (2) sends per bill, `MAIL_RESEND_INTERVAL_SECONDS`
  (600) apart, at most `MAIL_SENDS_PER_HOUR` (5) per session or device, and a
  restaurant-wide `MAIL_DAILY_LIMIT` (200) that **defers to the next UTC day and alerts**
  rather than dropping. The body is a fixed template of our own numbers; dish data reaches
  only the PDF, escaped. Addresses are normalised (lower-cased) and refused if they carry
  CR/LF/NUL, list separators, or a throwaway domain (`MAIL_BLOCKED_DOMAINS` overrides).
- **Payment never waits for SMTP.** The request writes a `QUEUED` row and answers
  `202 Accepted` ("email pending"); a dispatcher leases due rows (`claimDue`, a conditional
  update, so two instances cannot both send), renders the PDF, sends, and retries with
  exponential backoff (1m, 2m, 4m… capped at 1h) up to `MAIL_MAX_ATTEMPTS` (5). Failures
  are recorded as a class name, never the address book or the body. If SMTP is down, the
  bill stays `PAID`, the guest downloads the PDF in the app, and the row waits.
- **The admin can see it.** `GET /admin/bill-emails` lists queued, failed and recently sent
  rows; `POST /admin/bill-emails/:id/resend` re-queues one, under the same per-bill budget
  (`ADMIN` only — the authorization matrix has both rows). Setup, app passwords and the
  SPF/DKIM/DMARC records are in `docs/email-setup.md`.

Tests: `MR-01…08` (unpaid refused, queued-not-sent then dispatched, per-bill spacing and
cap, per-device hourly cap, SMTP outage leaving payment completed and the row queued,
admin list with `CASHIER` refused, admin resend, daily ceiling deferring and alerting),
plus `smtp.mailer.spec.ts` (TLS floor, header stripping, single-recipient rule, no
credentials in the message) and the `env.schema` cases for a production boot without a
mailbox.

## D-40 — Silence is the failure nobody reports

Reconciliation already treats a missing settlement file as a `FAILED` run with an alert.
That is not enough: if nobody downloads the aggregator's report for a week, every day fails
the same way and the alert becomes background noise — the ledger still balances, and the
one control that would notice a real discrepancy has quietly stopped running.

So the age of the last **ingested** report is a control in its own right: the job checks it
on every tick and, past 48 hours, raises `reconciliation.report_overdue` (audit row, staff
broadcast, error log) — at most once a day, so the alert keeps its weight. The procedure
for obtaining and uploading the file, and who owns it, is written down in
`docs/payments-sandbox.md § 6` rather than assumed. `RC-02` covers the alert and its
once-a-day bound.

## D-41 — Games are a state machine on the server, and the client is never trusted

Four games (tic-tac-toe, quiz, rock-paper-scissors, memory match) share one room model:
a room is a pair of **tables**, each occupying one seat, and the server owns the whole
state of the game. A move is a _proposal_; `games/engine.ts` decides whether it is legal,
applies it, and returns the new state — or throws and changes nothing. The service cannot
accidentally half-apply a move because it only persists what the engine returned, and the
engine is pure (state + move in, new state out), which is why `engine.spec.ts` can prove
"an illegal move mutates nothing" without a database.

- **Turns, legality, wins.** All four engines validate seat, turn and payload. Tic-tac-toe
  rejects out-of-turn, occupied or non-integer cells; rock-paper-scissors rejects a second
  pick in a round; trivia rejects a second answer; memory rejects a matched or already-flipped
  card and hands the turn to the other table on a mismatch. Win conditions are server-side
  (`WIN_LINES`, best-of-three, five questions, all pairs matched) and a finished room records
  `WIN`/`LOSS`/`DRAW` per seat.
- **Hidden information stays hidden.** `publicState(state, seat)` filters per seat: the
  opponent's RPS pick is `null` until both have chosen; the trivia answer key never leaves
  the server (the room view carries `questionId` and the text, never `correctIndex`);
  unflipped memory cards are `null`. The room broadcast goes through `broadcastState`, which
  withholds anything seat-specific from _everyone_ rather than guessing.
- **A room is private to its tables.** The code is a lookup key, not a capability: `GET
/games/rooms/{code}`, moves, and reactions all require the caller's session table to be one
  of the two seats. A third table gets `404`/`403` even with the right code (`GAME-04`).
  Sockets join `game:<code>` only after the service has confirmed membership, and never on a
  client-supplied room name (`SOCK-01`).
- **No chat, only reactions.** `GAME_REACTIONS` is a six-emoji allow-list enforced in the
  service; free text is refused with `GAME_REACTION_INVALID` (`GAME-09`). The socket path
  re-validates the same list, so neither transport can smuggle a message.
- **Abuse limits on both transports.** HTTP: 10 creates/min, 20 joins/min, 60 moves/min
  (per table session), 10 reactions/10 s. Sockets add a per-socket budget (create 5/min,
  join 10/min, move 60/min), plus a 500 ms minimum gap between moves from one table, enforced
  in the service so two tabs and the REST path cannot dodge it. A table may hold three open
  rooms at a time (`GAME_ROOM_LIMIT`).
- **Prizes are off by default and double-capped.** With `gamePrizesEnabled`, a win issues one
  coupon to the winning table, provided that table has not already won
  `gamePrizeWinsPerDay` today — so a room cannot be farmed for coupons, and the coupon value
  comes from settings (`gamePrizeDiscountType`, `gamePrizeDiscountValue`) rather than from the
  game. Redemption is out of scope for this step; the coupon row is what step 7's billing
  screen will consume.
- **Admins keep the switch.** `POST /admin/games/{code}/toggle` (ADMIN, audited as
  `games.toggled`) flips one game; `settings.gamesEnabled` is the global switch. Both are
  checked before a room is created _and_ before a move, so switching a game off stops play
  immediately without deleting history (`GAME-14`, `GAME-15`).

Tests: `engine.spec.ts` (16 engine cases), `GAME-01…16` (catalogue, create/join, fullness,
isolation, illegal move, out of turn, win + leaderboard, room cap, reactions, RPS hiding,
trivia key, 500 ms spacing, date validation, admin toggle, global switch, prize abuse limit),
`SOCK-01…03` (socket create/join/move fan-out, per-socket limit, staff refusal), and `RBAC-02`
for every new route.

## D-42 — Analytics reports money in paisa and refuses to be an expensive query

The reporting module reads the operational tables, so two things matter more than the shape of
the response: the numbers must be exact, and a single request must not be able to scan a year
of history for free.

- **Integer money, integer percentages.** Every amount is converted to paisa (`toPaisa`),
  summed as `BigInt`, and formatted back at the edge; nothing is a float. A percentage change
  is **basis points**, computed with `BigInt` division and rounded half-away-from-zero, so a
  33.333… % change is `3333` bp (`"33.33"`), not `33.33333333`. When the comparison window has
  no revenue the change is `null` rather than a misleading `0` or `Infinity`.
- **Comparisons are windows, not vibes.** DoD is the equal-length window immediately before the
  range; MoM shifts by one calendar month; YoY by one year. All three are half-open in intent
  and closed in practice (`>= from && <= to`), so adjacent windows never double-count the
  boundary millisecond — a bug the unit tests caught (`ANA-U02`).
- **Revenue is settled money.** Revenue is the sum of `SUCCESS` payments in the window;
  refunds are reported separately and netted for AOV. Orders are counted excluding
  `CANCELLED`, and top items exclude cancelled items and use the price snapshot, so editing a
  menu price today does not rewrite last month's revenue.
- **Query-cost caps before the database.** At most 366 days per request
  (`ANALYTICS_RANGE_TOO_LARGE`), at most 100 top items, at most 20 000 exported rows
  (`ANALYTICS_EXPORT_TOO_LARGE`), and at most two analytics queries in flight per process —
  a third gets `ANALYTICS_BUSY` with `Retry-After` instead of queueing and holding a
  connection (`ANA-U11…13`). Every route is `ADMIN` only.
- **Exports cannot run a formula.** Every cell that starts with `=`, `+`, `-`, `@`, tab or CR
  is prefixed with `'` in CSV _and_ in the workbook; the XLSX writer emits inline strings,
  never `<f>` elements. The workbook is produced by a small in-house OOXML writer (stored zip
  - CRC32) rather than a new dependency, and both formats are asserted against a dish actually
    named `=cmd|'/c calc'!A0` (`ANA-07`, `ANA-08`, `ANA-U10`). The export requires a step-up
    token (`ANALYTICS_EXPORT`) and is audited as `analytics.exported` with the range and format.
- **Time is venue time.** Daily buckets, peak hours and the leaderboard all use the Dhaka
  offset (`common/business-time.ts`), not UTC: a 23:30 local order belongs to that day.

## D-43 — Guest rate limits key on the table session, not on the IP

The HTTP limiter's `session` scope means the staff refresh cookie. Guests have no cookie, so
every guest request fell into one `unknown` bucket and a busy venue would 429 itself — the
games suite surfaced this as `429`s across unrelated tables. `table_session` hashes the
`X-Table-Session` header (never the raw token) and budgets per seating: one table cannot
exhaust another's allowance, and a new seating starts clean. It is used by every guest game
route, and by nothing else.

## D-44 — A prize is a visit-bound, capped, budgeted coupon

Prizes were the one place where the system handed out money on the basis of a game result, so
they were shipped **off** and hardened before they could ever be switched on. Four properties
carry the design:

- **A prize needs a visit, not just a win.** The winning session must have at least one
  non-cancelled order, and every player in the room must be on a different, identified device
  fingerprint. Two empty tables win-trading a rematch, or one guest playing both seats from one
  phone, now earn nothing (`PRIZE-01`, `PRIZE-02`) — those were the two cheapest ways to print
  coupons. Missing fingerprints fail closed rather than open.
- **The coupon belongs to the session, not the table.** `issuedToSessionId` is checked on every
  redemption, so a leftover prize cannot be spent on the next party at the same table. The
  policy is snapshotted onto the coupon at issue time (`minBillAmount`, `maxDiscountAmount`,
  `discountType`, `discountValue`): changing settings later cannot inflate a coupon already in a
  guest's hand, and redemption needs to read nothing but the coupon. Defaults are ৳500 minimum
  bill, ৳200 hard cap.
- **The discount is integer paisa, computed server-side, inside the bill's transaction.** The
  percentage is applied to the subtotal, then capped, then floored at the subtotal — never the
  other way round, so a "50 % off" coupon on a ৳1 000 bill takes ৳200, not ৳500. The claim is a
  predicate the database evaluates (`redeemedAt IS NULL AND reversedAt IS NULL AND isActive`),
  so two tills holding the same code produce one discount and one 409. One coupon per bill,
  non-stackable, audited as `bill.coupon.redeemed`.
- **The budget is checked and consumed in one serialised step.** The restaurant's day has a
  count **and** a value budget (`gamePrizeDailyBudgetCount`, `gamePrizeDailyBudgetAmount`), and
  each coupon is counted at its own maximum discount — the meter reports worst-case exposure,
  never less. Issue runs in a single interactive transaction (Prisma) or under the in-memory
  driver's prize mutex, so concurrent rooms cannot both spend the last slot (`PRIZE-04`); the
  unique index on `issuedForRoomId` is the backstop for a retried transaction. At
  `gamePrizeBudgetAlertPercent` (default 80 %) the staff room receives `prize.budget_alert` and
  an audit row is written; an exhausted budget emits `prize.budget_exhausted` and issues nothing.
- **A refund reverses, not restores.** Refunding a payment voids the coupon that bill consumed
  (`reversedAt`, `isActive = false`, audited `bill.coupon.reversed`). A reversed coupon is dead:
  it cannot be presented again, even on a bill that is somehow reopened (`PRIZE-07`).

New surface: `POST /bills/coupon` (guest, 8 per IP per 5 minutes), `POST /staff/bills/{id}/coupon`
(`CASHIER`/`ADMIN`, `DISCOUNT` step-up), `GET /admin/prizes/budget`. New error codes:
`COUPON_NOT_FOUND`, `COUPON_NOT_YOURS`, `COUPON_ALREADY_USED`, `COUPON_EXPIRED`,
`COUPON_MIN_BILL_NOT_MET`. Codes are `GIFT-XXXX-XXXX` over the look-alike-free alphabet
(32⁸ ≈ 1.1 × 10¹²), so guessing is not a threat model but rate limiting still bounds the oracle.

## D-45 — The web apps: one origin, no tokens in storage, no HTML from strings

Step 7 is two products in one Next.js application: a mobile-first guest PWA at
`/t/{token}` and the staff consoles at `/staff/*` and `/admin/*`. The decisions that
shaped it:

- **The browser only ever talks to its own origin.** `next.config.ts` rewrites
  `/api/*` to the API's server-side `API_ORIGIN`, so the API host is never in the
  bundle, the staff refresh cookie and the CSRF cookie are first-party, and a phone
  on the guest Wi-Fi needs one hostname. There is no CORS exemption to get wrong.
- **A nonce CSP, not a promise.** `middleware.ts` mints a nonce per document and
  sends `script-src 'self' 'nonce-…' 'strict-dynamic'` with `object-src 'none'`,
  `frame-ancestors 'none'`, `base-uri 'self'` and `form-action 'self'`; the root
  layout reads the nonce so Next stamps its own bootstrap scripts with it. There is
  no `'unsafe-inline'` on scripts, and `e2e/security.spec.ts` asserts the policy in a
  real browser. `style-src` keeps `'unsafe-inline'` **only** for Next's streamed
  critical CSS — documented, not hidden.
- **Tokens where they cannot be lifted in bulk.** The guest's session token is
  `sessionStorage` (per tab, per visit) and is stripped from the address bar with
  `history.replaceState` on first paint; `Referrer-Policy: no-referrer` closes the
  second leak. The staff access token is a module variable — never `localStorage`,
  never a cookie the page can read — and the long-lived refresh token is an
  HttpOnly `__Host-` cookie scoped to `/auth`. ESLint bans `localStorage` outright
  in the web app, and the e2e suite asserts it stays empty.
- **Text is text.** No `dangerouslySetInnerHTML` anywhere (also banned by lint);
  reviews, dish names and notes render through JSX. The analytics export's hostile
  dish name (`=cmd|'/c calc'!A0`) is used as an e2e fixture for exactly this.
- **The sticker-swap defence is on screen.** The verified restaurant name and table
  number come from `GET /t/{token}` and are shown on every guest screen — repeated
  above the payment buttons, where a swapped sticker would otherwise cost the guest
  real money.
- **Ordering tolerates a dead network.** The cart is a pure reducer persisted in
  `sessionStorage`; a failed `POST /orders` goes into an outbox with an idempotency
  key minted once, flushed when connectivity returns, so a retry is the _same_
  request and cannot double the food. A rejected order stops the queue and is shown
  to the guest rather than retried forever.
- **Polling, honestly labelled.** Step 7 polls: 2 s in a game room, 5 s in the
  kitchen, 8 s for the order tracker, paused while the tab is hidden. A socket
  upgrade is a step-8 item; what matters now is that no screen ever invents a state
  the server has not sent.
- **Bilingual by test, not by hope.** The dictionary has an `en` and a `bn` column
  and `i18n.test.ts` fails if any key lacks Bangla or if the two columns are
  identical. Money is formatted from integer paisa in both locales, so ৳১,২৫০ and
  ৳1,250 are the same number.
- **Accessibility is in the component, not the process.** Native `<dialog>` for the
  dish sheet (focus trap and Escape for free), 48 px tap targets, visible focus
  rings, `aria-pressed` chips, `aria-live` for quantity and status, a skip link,
  table captions, and `prefers-reduced-motion` honoured.
- **Tests ship with the screens.** 20 Vitest tests cover the money/cart/outbox/i18n
  rules and the menu component (bilingual render, unavailable dishes, filtering);
  Playwright drives scan → order → kitchen → pay → review and the three browser
  security properties. Playwright needs both servers and is run locally
  (`npm run test:e2e:web`); wiring it into CI belongs to the deployment step, with
  a seeded database.

## D-46 — Cloudflare runs the same images, not a second implementation

The system can be deployed two ways: compose on a VPS (the default, [deployment.md](deployment.md))
and Cloudflare Workers + Containers ([cloudflare-architecture.md](cloudflare-architecture.md)).
The decision that made the second one possible was refusing to write anything twice: the web
tier is an OpenNext build of the same Next.js app, the API is the released container image
plus a loopback scanner, and the database is the same PostgreSQL schema with the same
migrations. What changes is only what a platform forces to change — where the client
address comes from, where the scanner lives, how the tiers find each other.

Three consequences are accepted, each named in an ADR rather than buried: the API's
rate-limit counters were already per process and stay per process (D-38, and the edge now
carries a flood limit that survives a restart); Socket.IO means exactly one container
instance, so "scale the API out" is not an available move (ADR CF-8); and uploaded media sits
on a filesystem that a Cloudflare container does not keep, which is launch blocker #17.

## D-47 — The client address is asserted by our own edge, with an HMAC

Behind Caddy the API reads `X-Forwarded-For` from a peer in `TRUSTED_PROXY_CIDRS` and walks
it right-to-left (D-26). Behind a Worker the peer is always a Worker, so that rule cannot see
the guest, and a header the guest can write is not an identity.

So the tier that knows the address signs it:
`x-qrdining-edge: v1.<issuedAt>.<ip>.<hex hmac-sha256>`, verified with `timingSafeEqual`
inside a 90-second window, after which every forwarding header the request carried is
deleted and the verified address is the only one the app will use
(`apps/api/src/traffic/edge-trust.middleware.ts`). `EDGE_TRUST_MODE=required` refuses a
request without one, before routing and before rate limiting.

Alternatives rejected: signing in a Cloudflare Transform Rule (it cannot compute an HMAC, and
a secret in a dashboard rule is readable by a different population from deploy credentials);
trusting `CF-Connecting-IP` on the container's socket (the peer is the Worker, so the header
would be attacker-controlled text, which is the bug D-26 exists to prevent); and putting the
API on a public hostname so a trusted-proxy CIDR could apply (it would make an application
HMAC the only barrier in front of the container).

The trust is in a shared secret, not in Cloudflare: the assertion proves the request came
from something holding the secret — our edge — and the reason a request from the internet
never reaches the container is that the API Worker has no public hostname at all.
