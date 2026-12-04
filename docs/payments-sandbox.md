# Payments: sandbox walkthrough (manual)

The automated suite covers the gateway **contract** — signatures, replay, amount
tampering, `val_id`/`tran_id` separation — against recorded fixtures. Nothing in
CI talks to SSLCommerz. This page is the manual check you run before pointing
production at a live store, because the one thing fixtures cannot prove is that
the real sandbox still behaves the way the fixtures say it does.

Run it against the **sandbox**, never production, and never with live credentials.

## 1. Configuration

```bash
export NODE_ENV=development
export PAYMENT_GATEWAY=sslcommerz
export SSLCOMMERZ_STORE_ID=<sandbox store id>
export SSLCOMMERZ_STORE_PASSWORD=<sandbox store password>
export SSLCOMMERZ_SANDBOX=true
# A public HTTPS origin that reaches your machine, e.g. an ngrok/cloudflared URL.
# SSLCommerz will POST the IPN here and redirect the browser back to it.
export PAYMENT_RETURN_BASE_URL=https://your-tunnel.example

npm run start:dev -w @qrdining/api
```

Confirm the adapter was chosen (the log line names the provider, never the
credentials):

```bash
curl -s localhost:3000/health | jq '.checks'
```

## 2. Create a bill

```bash
# Seat a table, place an order, read the bill (see docs/openapi.yaml).
BILL=$(curl -s -X POST localhost:3000/bills/request -H "X-Table-Session: $SESSION")
echo "$BILL" | jq '{id, total, balanceDue}'
```

## 3. Start a payment

```bash
KEY=$(openssl rand -hex 16)
curl -s -X POST localhost:3000/payments \
  -H "X-Table-Session: $SESSION" \
  -H "Idempotency-Key: $KEY" \
  -H 'content-type: application/json' \
  -d '{"method":"BKASH"}' | jq '{id, amount, redirectUrl}'
```

Open `redirectUrl`. On the sandbox page pay with the test instruments
(`4111 1111 1111 1111`, any future expiry, any CVV) or the sandbox bKash flow.

## 4. What to verify

| Check                 | Expected                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Redirect return       | `GET /payments/returns/sslcommerz?tran_id=…` reports `settled: true`                                                      |
| IPN delivery          | the same payment is `SUCCESS`; the bill is `PAID`                                                                         |
| Redelivered IPN       | `{ "replayed": true }`, `amountPaid` unchanged (never doubled)                                                            |
| `val_id` vs `tran_id` | the validation API call in the log carries `val_id=…`, not `tran_id=…`                                                    |
| Amount tamper         | change `total_amount` at session creation to ৳1 → webhook returns 422 `PAYMENT_AMOUNT_MISMATCH` and the bill stays unpaid |
| Forged IPN            | `curl` the webhook with a bogus `verify_sign` → 401 `WEBHOOK_SIGNATURE_INVALID`                                           |
| Logs                  | `grep -i 'card_no\|pan' logs/*` returns only masked values (`411111xxxxxx1111`)                                           |

Reproduce the tamper case by editing the `total_amount` in the checkout form
before submitting; the signature from SSLCommerz will still verify, which is
exactly why the amount is re-read from the validation API.

## 5. Inspect a real IPN

Turn on IPN logging in the SSLCommerz sandbox dashboard, or read the captured
payload from the run:

```bash
curl -s "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php?val_id=$VAL_ID&store_id=$SSLCOMMERZ_STORE_ID&store_passwd=$SSLCOMMERZ_STORE_PASSWORD&format=json" | jq
```

Compare its field names against `apps/api/test/fixtures/sslcommerz/validation.json`.
If SSLCommerz has changed a field or a status value, update the fixture in the
same commit as the adapter change — the fixture is the record of what the outside
world actually sends.

## 6. The daily settlement report

Reconciliation compares our settled payments against the aggregator's own record,
**by reference** — never by total, because two offsetting errors cancel in a total
([D-36](decisions.md)). SSLCommerz does not push that record to us, so it is a file a
human downloads and drops on disk.

### Where it comes from

1. Sign in to the SSLCommerz **merchant panel** with the store's merchant account
   (not the sandbox account, once you are live).
2. Open **Transactions → Transaction Search** (labelled _Transactions_ or _Reports_
   depending on panel version) and filter to **yesterday**, in Asia/Dhaka. The panel
   reports in local time; our reconciliation day is UTC, so use the _settlement date_
   column rather than the day the guest paid.
3. Export as **CSV**, then convert to the JSON shape the adapter reads — one object per
   transaction, with the fields the report actually gives you:

```json
[
  {
    "reference": "qrd_1a2b3c4d_lx8k3n_9f0e1d2c3b4a5f60718293a4b5",
    "amount": "1250.00",
    "currency": "BDT",
    "status": "VALID",
    "transactionId": "260101123456789",
    "settledAt": "2026-01-01T18:04:11+06:00"
  }
]
```

`reference` is our `gatewayReference` (the `tran_id` we sent), **not** the aggregator's
transaction id — that is the whole point of comparing by reference, and it is also the
one field you must verify after an export, because a spreadsheet round-trip loves to
drop leading zeros or quote a numeric column.

4. Save it as `SETTLEMENT_REPORT_DIR/<provider>-<YYYY-MM-DD>.json`, for example
   `settlement-reports/SSLCOMMERZ-2026-01-01.json`, where the date is the **business
   date** (UTC) the report covers. The adapter reads exactly that name; a file with
   the wrong name is not "not found", it is _yesterday never arrived_.

### Who uploads it, and when

This is a **named person's daily task**, not a background integration — that is why it
is written down here rather than assumed:

| Who                                       | When                          | What                                                                                                                              |
| ----------------------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Shift supervisor (or the manager on duty) | by **09:00 local**, every day | download yesterday's report, convert, save under `SETTLEMENT_REPORT_DIR`                                                          |
| Manager                                   | **weekly**                    | read `GET /admin/reconciliation/runs`, confirm no `MISMATCH` row was left unexplained                                             |
| Whoever runs the deploy                   | **monthly**                   | confirm the folder is backed up with the rest of the operational data, and that the credentials for the merchant panel still work |

The daily job runs after **02:00 UTC** and reconciles **yesterday**; an admin can also
press **Run now** (`POST /admin/reconciliation/run`) with a pasted report, which is what
to use when the file turns up late. Running it twice for the same day updates the same
row — the run is keyed by business date, so a late file corrects the earlier `FAILED`
run instead of creating a second opinion.

### What happens when nobody uploads it

- The day's run is `FAILED` with `sourceFailed: true`, never a clean day it did not
  check, and it raises `reconciliation.mismatch` (audit, staff broadcast, error log).
- Separately, **48 hours after the last successfully ingested report**, the job raises
  `reconciliation.report_overdue` — once a day, in the audit log and on the staff
  broadcast — because a run of daily failures is exactly the kind of alert that becomes
  background noise while the person who knew about the upload has left.

Check the age of the last ingested report at any time:

```bash
curl -s localhost:3000/admin/reconciliation/runs -H "Authorization: Bearer $TOKEN" \
  | jq '.items[0] | {businessDate, status, finishedAt}'
```

## 7. Turning it on for production

- `PAYMENT_GATEWAY=sslcommerz`, `SSLCOMMERZ_SANDBOX=false`, live store ID and
  password, and `PAYMENT_RETURN_BASE_URL` set to the public HTTPS origin.
- Leave `MOCK_GATEWAY_SECRET` **unset**; the API refuses to boot if it is present.
- Register the IPN URL in the SSLCommerz merchant panel:
  `https://api.<your-domain>/payments/webhooks/sslcommerz`.
