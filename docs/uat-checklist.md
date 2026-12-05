# UAT checklist

Each line is something a person does in front of the system, on the real hardware,
before it goes live. Tick, initial, date. A line that cannot be ticked is a launch
blocker, not a "nice to have".

## Guest journey (phone, venue Wi-Fi, and mobile data)

| #   | Test                                                                     | Pass |
| --- | ------------------------------------------------------------------------ | ---- |
| G1  | Scan the printed table card → PIN screen appears                         | ☐    |
| G2  | Wrong PIN four times → the fifth is refused with a wait, no crash        | ☐    |
| G3  | Correct PIN → menu loads with photos, both languages                     | ☐    |
| G4  | Menu is interactive in **under 2 s** on 4G (three runs, worst recorded)  | ☐    |
| G5  | Add items with spice level and an add-on; cart total equals the sum      | ☐    |
| G6  | Place the order → confirmation shows an order number and an ETA          | ☐    |
| G7  | Kitchen sees the order within 5 s and marks it preparing → guest sees it | ☐    |
| G8  | Second round on the same table joins the same bill                       | ☐    |
| G9  | Airplane mode → the cart survives; back online → order places once       | ☐    |
| G10 | Request the bill → the itemised bill appears with VAT and service charge | ☐    |
| G11 | Pay online → gateway → return → bill shows paid, table closes            | ☐    |
| G12 | Ask for the e-bill → arrives within a minute, PDF opens on the phone     | ☐    |
| G13 | Leave a review → appears in admin as pending, not published              | ☐    |
| G14 | Play a game, win a coupon → code applies on a bill over ৳500, cap ৳200   | ☐    |
| G15 | Same coupon on another table's bill → refused                            | ☐    |

## Staff consoles (real tablets, real Wi-Fi)

| #   | Test                                                                     | Pass |
| --- | ------------------------------------------------------------------------ | ---- |
| S1  | Login with password + TOTP on each role's device                         | ☐    |
| S2  | Waiter opens a table, PIN shown, guests activate with it                 | ☐    |
| S3  | Seating request → approve → table assigned with a PIN                    | ☐    |
| S4  | Kitchen queue updates without a refresh while a device sleeps/wakes      | ☐    |
| S5  | Cashier confirms cash → step-up prompt → bill paid, change shown         | ☐    |
| S6  | Refund a paid bill (partial) → step-up → coupon reversed, audit entry    | ☐    |
| S7  | Waiter cannot reach the cashier console; kitchen cannot reach the admin  | ☐    |
| S8  | Close the day: day summary matches the drawer                            | ☐    |
| S9  | Tablet locked for 15 minutes → unlock → session still valid, no re-login | ☐    |
| S10 | Tab closed and reopened → logged out (token was memory-only)             | ☐    |

## Admin

| #   | Test                                                                                           | Pass |
| --- | ---------------------------------------------------------------------------------------------- | ---- |
| A1  | Add an item in English and Bangla, with a spice level and a photo                              | ☐    |
| A2  | Mark an item unavailable → guest sees it greyed within a refresh                               | ☐    |
| A3  | Prize budget and games toggles behave as configured                                            | ☐    |
| A4  | Analytics periods switch and the CSV export opens in Excel                                     | ☐    |
| A5  | Invite a staff member, they enrol MFA, they log in                                             | ☐    |
| A6  | Disable that account → their next request fails immediately                                    | ☐    |
| A7  | Venue IP ranges set to the venue network → a payment from a phone on Wi-Fi is classified venue | ☐    |

## Network and devices

| #   | Test                                                                  | Pass |
| --- | --------------------------------------------------------------------- | ---- |
| N1  | The six checks in `docs/captive-portal.md §6` pass from three devices | ☐    |
| N2  | Guest phone cannot reach the staff console or the router UI           | ☐    |
| N3  | Kitchen display survives a Wi-Fi disconnect and reconnects            | ☐    |
| N4  | Printed QR cards scan from 30 cm in the venue's lighting              | ☐    |

## Failure behaviour

| #   | Test                                                                            | Pass |
| --- | ------------------------------------------------------------------------------- | ---- |
| F1  | Stop the API → consoles show a friendly error, not a stack trace                | ☐    |
| F2  | Restart the API → consoles recover without a reload (polling resumes)           | ☐    |
| F3  | Gateway outage (sandbox off) → cash-only switch works, bills stay open          | ☐    |
| F4  | SMTP outage → the bill still closes; the e-bill queues and sends later          | ☐    |
| F5  | ClamAV stopped → image upload refused with a clear message; ordering unaffected | ☐    |

## Sign-off

| Role            | Name | Signature | Date |
| --------------- | ---- | --------- | ---- |
| Owner           |      |           |      |
| Floor lead      |      |           |      |
| Technical owner |      |           |      |
