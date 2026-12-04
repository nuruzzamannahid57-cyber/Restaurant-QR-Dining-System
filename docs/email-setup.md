# Email: sending the e-bill from the restaurant's own mailbox

The e-bill leaves through the restaurant's mailbox over **SMTP**. There is no
third-party email service in the path: the address on the bill is the restaurant's,
the reputation that carries it to an inbox is the restaurant domain's, and the
credentials belong to a mailbox the restaurant can revoke on its own
([D-39](decisions.md)).

This page is the setup, in the order you have to do it. Do steps 1–2 before you
deploy, and steps 3–5 before you tell guests the feature exists — mail from a domain
with no SPF/DKIM/DMARC lands in spam, which looks exactly like "the feature is broken".

## 1. Create the mailbox

Use the mail host the restaurant already pays for (Google Workspace, Microsoft 365,
Zoho, cPanel on the hosting account, or a VPS running Postfix/Dovecot — anything that
offers SMTP submission with a password). A dedicated mailbox is worth the small cost:
`bills@yourdomain.com`, not the owner's personal address.

Why dedicated: when the password is rotated or the mailbox is closed, the fix is local
to the bill feature — and a compromised bill mailbox cannot read the owner's mail.

## 2. Get SMTP credentials

You need five values. Which port and mode you use depends on what the host documents:

| Host setting                                        | Port  | `SMTP_SECURE` | What happens                                          |
| --------------------------------------------------- | ----- | ------------- | ----------------------------------------------------- |
| **Implicit TLS** (SMTPS, the default on most hosts) | `465` | `true`        | TLS from the first byte                               |
| **STARTTLS submission**                             | `587` | `false`       | Connection starts in the clear, then **must** upgrade |

`SMTP_SECURE=false` does **not** allow plaintext: the adapter sets `requireTLS`, so a
server that does not offer STARTTLS is refused rather than used. TLS 1.2 is the floor
and certificate verification is always on — there is no environment flag that turns
either of them off, deliberately: that is the flag an attacker asks you to set.

**If the host supports app passwords (Google Workspace, Microsoft 365 with security
defaults, Zoho), use one — never the account's real password.** It is revocable on
its own, it is not usable for interactive login, and replacing it does not disturb
anyone else. Turn off "less secure app access" if the host still offers that option;
it is the switch that lets a stolen password be used from anywhere.

Environment (production values; `MAIL_TRANSPORT` has **no default** in production):

```bash
MAIL_TRANSPORT=smtp
SMTP_HOST=smtp.yourdomain.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=bills@yourdomain.com
SMTP_PASSWORD=<the app password>
MAIL_FROM_NAME=BhojonDine
MAIL_FROM_ADDRESS=bills@yourdomain.com
MAIL_REPLY_TO=reservations@yourdomain.com   # optional
MAIL_DAILY_LIMIT=200                        # optional, see below
```

`SMTP_PASSWORD` must come from the environment or the secret store. It is never
stored in the database, never written to an audit row, and the log scrubber redacts
it (both `SMTP_PASSWORD=…` and `smtpPassword: …` forms). If you ever see it in a log,
that is a bug — rotate the password and open an issue.

Verify the whole configuration loads before deploying:

```bash
# Fails loudly, naming variables and never their values.
NODE_ENV=production node -e "require('./apps/api/dist/config/env.schema').loadConfig()"
```

## 3. SPF — say who may send as your domain

One DNS TXT record on the domain. Include **only** the hosts that actually send mail
for you; every extra sender is another way to be forged.

```
yourdomain.com.  TXT  "v=spf1 include:_spf.google.com ~all"
```

Replace `include:` with your host's (`include:spf.protection.outlook.com` for Microsoft
365, `include:zoho.com` for Zoho, `a:mail.yourdomain.com` for your own server).
End with `~all` (soft fail) while you are testing and tighten to `-all` (hard fail)
once you have watched a week of real mail pass.

Check it:

```bash
dig +short TXT yourdomain.com | grep spf1
```

A domain may have exactly **one** SPF record. Two records is a hard fail at most
receivers, and it is the most common cause of "our mail suddenly goes to spam".

## 4. DKIM — sign the mail

DKIM proves the message was authorised by the domain and was not altered in transit.
Turn it on at the mail host, which will give you a public key to publish:

```
bhojon._domainkey.yourdomain.com.  TXT  "v=DKIM1; k=rsa; p=MIGfMA0GCSq…"
```

The selector (`bhojon` above) comes from the host's instructions — use theirs. Keep
the private half at the host; you never see it. Sign outbound mail for the sending
domain, and verify with a real message:

```bash
# Send a test (see step 6), then check the headers of what arrived:
#   Authentication-Results: ... dkim=pass ... spf=pass ... dmarc=pass
```

## 5. DMARC — tell receivers what to do when both fail

```
_dmarc.yourdomain.com.  TXT  "v=DMARC1; p=none; rua=mailto:dmarc@yourdomain.com; adkim=s; aspf=s"
```

Start at `p=none` and read the reports for a week or two: they show every sender using
your domain, including ones you forgot (the booking form, the accountant's tool). Then
move to `p=quarantine`, and to `p=reject` once the reports are clean. `adkim=s; aspf=s`
means strict alignment — the visible From domain must match the signing/sending domain,
which is what stops a lookalike subdomain being used.

Check all three at once:

```bash
dig +short TXT _dmarc.yourdomain.com
dig +short TXT yourdomain.com | grep spf1
dig +short TXT bhojon._domainkey.yourdomain.com
```

## 6. Test-send

The application has no "send a test mail" endpoint on purpose — it would be an
unauthenticated relay. Use the same transport from a shell instead:

```bash
NODE_ENV=production \
node - <<'JS'
const { loadConfig } = require('./apps/api/dist/config/env.schema');
const { SmtpMailer } = require('./apps/api/dist/mail/smtp.mailer');
const config = loadConfig();
if (config.mail.transport !== 'smtp') throw new Error('MAIL_TRANSPORT is not smtp');
const mailer = new SmtpMailer(config.mail.smtp);
mailer
  .send({
    to: process.env.TEST_TO || config.mail.smtp.fromAddress,
    subject: 'BhojonDine SMTP test',
    text: 'If this arrived, the mailbox and TLS settings are right. Check the headers for spf=pass, dkim=pass, dmarc=pass.',
  })
  .then((sent) => console.log('accepted by the server:', sent.messageId))
  .catch((error) => {
    console.error('refused:', error.name);
    process.exit(1);
  });
JS
```

Then, in the received message, look at the headers. `spf=pass`, `dkim=pass` and
`dmarc=pass` are the goal. A message that arrives but only reaches the spam folder
means the DNS records are missing or wrong, not that the code is broken.

## 7. What the application does with the mailbox

- **Only a paid bill of the guest's own session** can be emailed, at most **two sends
  per bill** (the original and one resend), ten minutes apart, and at most **five an
  hour per session or device**. `MAIL_SENDS_PER_BILL`, `MAIL_RESEND_INTERVAL_SECONDS`
  and `MAIL_SENDS_PER_HOUR` change the numbers.
- **`MAIL_DAILY_LIMIT`** (default 200) is the restaurant-wide ceiling. When it is
  reached, new requests are **deferred to the next UTC day and the admin is alerted** —
  never dropped silently. It is a backstop against a runaway loop, not a business
  limit; set it comfortably above a good day's trade.
- Sending is **asynchronous**: the guest's request records the e-bill and returns
  `202 Accepted` with "email pending". The dispatcher sends it, retries with
  exponential backoff up to `MAIL_MAX_ATTEMPTS` (default 5), and an admin can see
  pending and failed e-bills at `GET /admin/bill-emails` and resend one by hand.
- A mail failure **never** affects a payment: the bill is already `PAID`, and the guest
  can download the PDF in the app.
- The address is normalised (lower-cased), rejected if it contains CR, LF, NUL, `<>`,
  quotes, commas or semicolons, and refused if it belongs to a throwaway provider.
  `MAIL_BLOCKED_DOMAINS` (comma separated) replaces the built-in list.
