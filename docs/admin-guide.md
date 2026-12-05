# Admin guide

For the restaurant owner and the person who runs the back office. Every action here
is written to the audit log with your name.

## 1. Signing in

- Admin console → email + password → 6-digit authenticator code.
- Sensitive actions ask for a **step-up**: your password and a fresh code, valid for
  five minutes. That is deliberate — it is the only thing standing between a stolen
  laptop and a refund.
- Enrol two admins. One admin is one lost phone away from a closed restaurant.

## 2. Menu

| Task                 | Where                          | Notes                                                                          |
| -------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| Add or edit an item  | Menu → item → Edit             | English **and** Bangla names are both required; the guest chooses the language |
| Spice level          | Item → Spicy options           | Free text per item; guests see the level they pick                             |
| Add-ons              | Item → Add-ons                 | Each add-on has its own price; the cart recomputes on the server               |
| Sell out for the day | Item → **Availability** toggle | Guests see "unavailable" immediately; it is not a delete                       |
| Hide a category      | Menu → Category → Inactive     | Items stay for reporting                                                       |
| Prices               | Item → Price                   | Whole taka in the form; the server stores integer paisa                        |
| Photo                | Item → Image                   | Re-encoded and virus-scanned; a rejected file never reaches a guest            |

Availability is the right lever at 21:00 — deleting an item destroys its history.

## 3. Analytics

- **Today / week / month / year** with period-over-period comparison, in taka.
- Covers, average bill, items per order, peak hours, table turnover, rating trend.
- Export CSV or XLSX. Exports are audited (`analytics.exported`) — they contain
  revenue data.
- Numbers are net of refunds and discounts, and exclude cancelled bills.

## 4. Reviews

- Reviews arrive with a rating and optional text. **Publish** or **Hide** with a
  reason; hiding is not deletion and stays in the audit log.
- A one-star review with a name and a complaint is not a moderation problem — answer
  it in the room.
- Never hide a review because it is critical; hide spam, abuse and personal data.

## 5. Users and MFA

| Task             | Where           | Notes                                                           |
| ---------------- | --------------- | --------------------------------------------------------------- |
| Add staff        | Users → Invite  | Role decides what they can reach; there is no "temporary admin" |
| Reset a password | Users → Reset   | The person must enrol MFA again if their device changed         |
| Unlock           | Users → Unlock  | After three failures; audited as `auth.account_unlocked`        |
| Remove a leaver  | Users → Disable | Do this on the last shift, not the next day                     |
| Your own MFA     | Account → MFA   | Recovery codes are shown once — print them, store them offline  |

Roles: **ADMIN** (everything), **CASHIER** (bills, cash, refunds), **WAITER**
(tables, seating, orders), **KITCHEN** (queue only). The kitchen tablet should never
have a CASHIER account.

## 6. Settings

- Venue IP ranges: the network your guests' phones use. With this set, a payment from
  a table on your Wi-Fi is treated as venue traffic and a payment from outside is
  rate-limited hard. **Get this right** — it is what stops card testing.
- Payments: cash-only switch for gateway outages; prize budget for the day.
- Games: on/off per game. Prizes stay off until the prize terms are approved.
- Business hours and the service charge/VAT percentages.

Every change is audited; the previous values are in the audit entry.

## 7. The day close

Admin does not close the day — the cashier does. What admin checks:

1. Day summary matches the drawer and the aggregator's settlement figure.
2. Reconciliation ran and reports no mismatch.
3. Any manual settlements or refunds have a written reason.
4. Tomorrow's menu availability is right (a sold-out item stays sold out).

## 8. When something is wrong

| Symptom                        | First check                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| Guests cannot open the menu    | Is the table open? Is the venue Wi-Fi up? Is the QR card the current one?                  |
| Payments failing               | Admin → Settings → Payments; gateway status page; switch to cash-only if it is the gateway |
| A staff member cannot log in   | Locked (unlock), or wrong TOTP (their device's clock)                                      |
| A bill looks wrong             | Do not edit. Refund and re-bill, so both appear in the log                                 |
| Something looks like an attack | `docs/incident-response.md`; call the technical owner                                      |
