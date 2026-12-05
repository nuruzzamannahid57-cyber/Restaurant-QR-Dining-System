# Seed, first login, and promoting a real admin

A fresh database has no accounts, and the product has no self-service signup: every staff
account is created by an admin, and the first admin comes from the seed script. That is a
short chain, but three links in it fail in ways that look like bugs the first time you meet
them — the password floor, the breach check, and TOTP. This page is the whole chain.

Authority: `apps/api/prisma/seed.ts`, `apps/api/src/users/`, `apps/api/src/auth/password.service.ts`.
Where this page and the code disagree, the code wins.

---

## 1. Point the run at the right database

Migrations and seed run from your machine, never from a deployed container — a container
that can alter the schema can also drop it.

```bash
export DATABASE_URL="postgresql://postgres.<ref>:<db-password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
export PERSISTENCE=prisma

# The seed boots the whole application context, so it validates the full
# environment contract, not just the connection string.
export JWT_SECRET="$(openssl rand -hex 32)"
export MFA_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export PAYMENT_GATEWAY=mock
export MOCK_GATEWAY_SECRET="$(openssl rand -hex 32)"
export MAIL_TRANSPORT=recording

npx prisma migrate deploy --schema apps/api/prisma/schema.prisma
```

The **session-mode** pooler (port `5432`, not the transaction pooler on `6543`) and
`sslmode=require` are both load-bearing: the Prisma schema declares a single
`env("DATABASE_URL")` with no `directUrl`, so migrations and runtime share one connection
string, and prepared statements do not survive transaction pooling.

The five extra exports are not decoration. `seed.ts` imports `AppModule` and runs it as an
application context, so `loadConfig` validates the whole environment first; with only
`DATABASE_URL` and `PERSISTENCE` set, a development run stops with

```
JWT_SECRET is required (min 32 characters of random data)
MFA_ENCRYPTION_KEY is required (min 32 characters of random data)
PAYMENT_GATEWAY is required: "sslcommerz" in production, "mock" in development and test
MAIL_TRANSPORT must be set explicitly: "smtp" to send, or "recording" for local work
…and the SMTP_* names that follow from MAIL_TRANSPORT
```

Those values are throwaway for a first seed — `recording` keeps e-bill mail in-process, and the
mock gateway refuses the retired built-in secret. If you leave `MAIL_TRANSPORT` out you get
`smtp`, which then demands real credentials; that is deliberate, because a mail path that
silently records in production would claim bills were sent that never were.

If the schema is **already** applied — the staging database is, see
`deployment-status.md` §3 — do not run `migrate deploy`: `_prisma_migrations` is empty, so it
would try to recreate 36 tables and 28 enums and abort on the first `already exists`. Record
the baseline instead, once:

```bash
npx prisma migrate resolve --applied 0001_init --schema apps/api/prisma/schema.prisma
```

That writes the migration's bookkeeping row with the checksum Prisma derives from the file, and
from then on `migrate deploy` is a no-op until the next migration. Then go straight to the seed.

## 2. Seed

```bash
SEED_ADMIN_PASSWORD='<12+ characters>' \
SEED_CASHIER_PASSWORD='<12+ characters>' \
SEED_WAITER_PASSWORD='<12+ characters>' \
SEED_KITCHEN_PASSWORD='<12+ characters>' \
npm run db:seed
```

The seed creates exactly four accounts, with **fixed addresses** — the `SEED_*` variables set
their passwords and nothing else:

| Role          | Email                      |
| ------------- | -------------------------- |
| Admin / owner | `admin@bhojondine.local`   |
| Cashier       | `cashier@bhojondine.local` |
| Waiter        | `waiter@bhojondine.local`  |
| Kitchen       | `kitchen@bhojondine.local` |

Any variable left unset gets a generated password (`qr-…`) that is **printed once** to the
seed's stdout. That output is the only copy: the database stores an argon2id hash, so a lost
password is a reset, not a recovery. Redirect it to a file you delete, or set the variables
yourself.

The seed also writes the venue settings (`BhojonDine Demo`, 5 % VAT, 10 % service charge,
`mfaEnrolmentGraceHours: 72`) and one `seed.completed` audit row.

### Why a password is refused

`users.create` runs the same policy for the seed as for the admin console
(`apps/api/src/auth/password.service.ts`):

- **at least 12 characters** — `PASSWORD_MIN_LENGTH` defaults to 12 and the schema refuses any
  value below 12, so this cannot be lowered by configuration;
- at most 128; not in the offline denylist; must not contain the email's local part or the
  person's name;
- not present in the Have I Been Pwned corpus, checked by k-anonymity range query — only the
  first five hex characters of the SHA-1 leave the server.

A short numeric password fails on the first rule before the others are consulted. If the
breach check is what refuses a password on a throwaway database, `BREACH_CHECK_ENABLED=false`
turns it off for that run; it is fail-open by design, and it should be left on for anything
holding real data.

## 3. First login

1. `/staff/login` with `admin@bhojondine.local`.
2. The API answers `mfaEnrolmentRequired` with a `challengeId`; the console shows an
   `otpauth://` URI to scan.
3. `POST /auth/mfa/confirm` returns **ten single-use recovery codes** — store them somewhere
   that is not the same phone as the authenticator.
4. The grace window is 72 hours from account creation. After it, a password alone opens no
   session: this is the control, not a bug.

## 4. Promote a real person to admin

`PATCH /users/:id` cannot change an email — the seed addresses are therefore permanent on
those four rows. A real admin is a **new** account, created from the console
(Admin → Users) or `POST /users`:

```bash
curl -sS -X POST "$WEB_ORIGIN/api/users" \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H "x-step-up-token: $STEP_UP_TOKEN" \
  -d '{"email":"owner@example.com","name":"Owner","role":"ADMIN","password":"<12+ characters>"}'
```

`POST /users` requires step-up (`USER_MANAGEMENT`), so the console re-confirms your password
before it sends this. The new account enrols its own TOTP at first login, exactly as above.

Then retire the account you no longer need rather than leaving a second way in:

```bash
curl -sS -X PATCH "$WEB_ORIGIN/api/users/<id>" \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $ACCESS_TOKEN" \
  -H "x-step-up-token: $STEP_UP_TOKEN" \
  -d '{"isActive":false}'
```

## 5. When a password or authenticator is lost

| Situation                               | Move                                                                                                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Another admin can still sign in         | `POST /users/:id/password-reset` with `{"newPassword":"…"}` (step-up required)                                                                                             |
| Authenticator lost, recovery codes gone | `POST /users/:id/mfa/reset` as an admin, then enrol again at next login                                                                                                    |
| Account locked by failed attempts       | `POST /users/:id/unlock`                                                                                                                                                   |
| **No** admin can sign in                | delete that `users` row and re-run the seed; the seed skips addresses that exist, so a row must be gone before it will be recreated — and the new password is printed once |

None of these recover a password. The hash is one-way by design; every path is a reset.

## 6. On a production database

The seed refuses to run when `NODE_ENV=production` unless `SEED_ALLOW_PRODUCTION=true`. That
flag is the only thing between the script and a live database, so:

- run it over TLS, from a machine you trust, with `SEED_*` passwords you chose;
- do not leave `admin@bhojondine.local` active with a known password on a public URL — create
  the real admin (step 4) and deactivate it in the same sitting;
- never reuse a staff password as the database password, a `JWT_SECRET`, or an
  `EDGE_ASSERTION_SECRET`. `env.schema.ts` refuses a `MFA_ENCRYPTION_KEY` equal to
  `JWT_SECRET`; the rest is on you.
