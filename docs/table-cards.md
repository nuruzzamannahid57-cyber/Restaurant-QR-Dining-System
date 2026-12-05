# QR table cards

The QR code is the front door of the product. If the card is wrong, dirty, torn or
stuck over, the guest sees a 404 at the table and the whole system looks broken.

## Generating the cards

```bash
npm --prefix tools/qr-cards install
node tools/qr-cards/generate.mjs \
  --restaurant "BhojonDine" \
  --base-url https://order.example.com \
  --tokens '{"1":"<table 1 token>","2":"<table 2 token>"}' \
  --tables 1-24 \
  --wifi-ssid "BhojonDine-Guest" --wifi-password "<guest wifi password>" \
  --out docs/table-cards/table-cards-2026-01.pdf
```

- One A5 card per page: restaurant name, a large table number, the menu QR, an
  optional Wi-Fi QR, and the **short domain in plain text** — a guest whose camera
  struggles can still type it.
- Tokens come from Admin → Tables (or `GET /admin/tables`). The tool prints what it
  is given: it never rotates a token, because a re-print must not silently break the
  card that is already on the table.
- `docs/table-cards/table-cards-sample.pdf` is a committed sample (6 cards, no real
  tokens) — open it before you order a print run.
- Print at 100 % scale, matte laminate, on a card thick enough to survive a
  table-cleaning cloth. Do **not** print on paper and tape it to the table: tape
  lifts, paper smears, and a smeared QR is a support call.

## Tamper-evident mounting

A QR code on a table is a physical attack surface: anybody can print a sticker with
their own URL and put it over yours. Mounting and inspection are the controls.

1. **Vinyl sticker on a rigid tent card**, not a loose sticker on the table surface.
2. A **serial number and issue date** printed on the card, recorded against the table
   in the owner's log (`table 7 → serial 0007, issued 2026-01-15`).
3. **Two markings that are hard to reproduce by accident**: a serial in a fixed
   position and a venue colour stripe. Both are on the printed sample.
4. **Security-cut or frangible material** where available: peeling it destroys the
   card, so a cover-up is visible as torn vinyl.
5. Mount where staff can see the whole card from their station, and photograph each
   installed card once for the record.

## Daily inspection checklist

Done at opening by the floor lead, initialled on the shift sheet. Takes two minutes
for a room of 24 tables.

| Check                                                  | Why                                                        |
| ------------------------------------------------------ | ---------------------------------------------------------- |
| Card is present, flat and legible                      | a missing card is a table nobody can order from            |
| No second sticker or label on top of the QR            | the classic substitution attack                            |
| Serial number matches the table number                 | a card moved between tables sends orders to the wrong bill |
| Edges are not lifting or torn                          | a peeling edge is how a sticker gets replaced              |
| QR scans with the venue's own test phone               | scan the test phone, not a guest's                         |
| Wi-Fi QR still matches the current guest SSID/password | a password change leaves the card lying                    |
| No pen marks, food, or water damage over the code      | an unscannable code is as bad as a wrong one               |

Any failure: replace the card from the printed batch **the same day**, and note it on
the shift sheet. A card that fails a scan test at opening has already failed for the
first table of the day.

## Rotation

- Rotate every table's token **quarterly** (`docs/security-operations.md`). Rotation
  invalidates the printed card, so a rotation is also a reprint: schedule it with the
  print run, not on a busy Friday.
- Rotate immediately if a card is suspected copied, a device is lost, or a member of
  staff leaves with card photos on their phone.
- After rotating, the old card must show the guest a clear "this card is out of date,
  ask a member of staff" message — the landing page already refuses an unknown token;
  check the wording after a rotation, once.

## Archive

Keep one copy of every printed batch (PDF + issue date) for two years: if a card with
a wrong domain ever turns up, the batch it came from is the first question.
