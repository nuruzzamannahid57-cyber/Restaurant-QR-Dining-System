# Staff guide — English

_বাংলায়: [staff-guide-bn.md](staff-guide-bn.md)_

Print this and keep one copy at the counter, one at the pass.

## 1. Your login

- One account per person. **Never** share a password, and never let a colleague
  use your login "just for a minute" — everything you do is signed with your name.
- Password + a 6-digit code from the authenticator app on your phone. The code
  changes every 30 seconds; if it does not work, **wait for the next one**, do not
  keep tapping.
- Three wrong passwords lock the account for a while. Call the manager; they can see
  you and unlock you. Do not try again until they say so.
- Locked screen = logged out? No: your session lives in the tab. **Close the tab**
  at the end of your shift.

## 2. Opening a table (waiter)

1. Waiter console → **Tables** → tap the table number.
2. **Open table**. The system shows a 6-digit PIN — say it to the guests, or let them
   read it from your screen.
3. Guests scan the QR card on the table, type the PIN, and the menu opens on their
   own phone.
4. If a guest arrives at a table that is already open, do **not** open it again — use
   _Add device_ so both phones see the same bill.

## 3. Seating requests

A guest without a table can ask for one from the QR at the entrance.

- The request appears in the waiter console with the party size and how long they
  have waited.
- **Approve** assigns a table and shows the PIN. **Decline** asks you for a reason —
  be honest and brief ("fully booked until 21:00"), because the guest sees it.
- A request that nobody answers expires by itself; that is not a mistake.

## 4. Handling a PIN

- Say the PIN, or hold the screen towards the guest. Never write it on a napkin, and
  never shout it across the room.
- The PIN expires. If the guest asks too late, tap **New PIN** — that is audited, and
  the old one stops working.
- A guest who says "the PIN does not work" usually typed it on the wrong table's page:
  check the table number on their screen against the QR card.

## 5. Cash confirmation (cashier)

1. The guest pays at the counter: open the bill in the cashier console.
2. Count the cash **in front of the guest**, enter the amount received.
3. Tap **Confirm cash**. The system asks for your step-up code (6-digit TOTP) —
   this is the moment that makes the payment real.
4. Give the change and the printed bill. The table closes when the bill is settled.

**Never** confirm cash you have not counted, and never "confirm now, collect later".

## 6. Refunds (manager / cashier with step-up)

1. Open the paid bill → **Refund**.
2. Full or partial; a partial refund names the items.
3. Step-up required: password + TOTP. Read the amount and the reason back to the
   guest before you confirm.
4. A refunded coupon goes back to the budget and the coupon becomes unusable — tell
   the guest it cannot be reused.
5. The refund appears in the audit log with your name. If you are unsure, stop and
   call the manager.

## 7. Closing the day

1. Last table closed? Check the waiter console: no open tables, no open bills.
2. Cashier console → **Day summary**: covers, cash, card/MFS, discounts, refunds.
3. Count the drawer against the cash figure. A difference is written down **now**,
   not tomorrow.
4. Download the settlement report from the aggregator panel and hand it to the person
   named in the payments document. Reconciliation runs on it; without it the day
   cannot close cleanly.
5. Log out of the console and close the browser tab on every device.

## 8. When a payment is stuck

What you see: guest paid, bill still open, or "processing" for more than a minute.

1. **Do not** take a second payment.
2. Wait one minute and refresh the bill (the callback may still be arriving).
3. Still open? Check the aggregator panel for the transaction id. If it shows
   _successful_ there, tell the manager — **only the manager** may settle it manually,
   and it is recorded as a manual settlement.
4. If it shows _failed_, ask the guest to pay again — a failed attempt never charges.
5. Write down: table, time, amount, transaction id. The manager needs it for the
   reconciliation.

## 9. Games and prizes

- A prize coupon is only issued when the table has ordered and every player is on a
  different phone.
- A coupon needs a bill of at least ৳500 and takes at most ৳200 off. One coupon per
  bill.
- If a guest says the code does not work, check it was issued for **this** table's
  session; coupons belong to the visit, not the person.

## 10. If something goes wrong

| What you see                           | Do this                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| "Session expired"                      | Ask the guest to scan the QR again                                                |
| Console will not load                  | Check the Wi-Fi; try another device; tell the manager                             |
| Two bills for one table                | Stop. Tell the manager — never merge by hand                                      |
| Guest's phone has no internet          | The menu needs the venue Wi-Fi; give them the paper menu and order at the counter |
| Anything about money you are unsure of | Stop and call the manager. A wait is cheap; a wrong bill is not                   |
