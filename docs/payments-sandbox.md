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

## 6. Turning it on for production

- `PAYMENT_GATEWAY=sslcommerz`, `SSLCOMMERZ_SANDBOX=false`, live store ID and
  password, and `PAYMENT_RETURN_BASE_URL` set to the public HTTPS origin.
- Leave `MOCK_GATEWAY_SECRET` **unset**; the API refuses to boot if it is present.
- Register the IPN URL in the SSLCommerz merchant panel:
  `https://api.<your-domain>/payments/webhooks/sslcommerz`.
