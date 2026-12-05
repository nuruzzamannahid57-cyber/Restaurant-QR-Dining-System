# Design brief — "Dhaka pavement, plated"

One page. Everything below is implemented as a token in
`apps/web/src/app/globals.css`; no screen hard-codes a colour, size, radius or
duration.

## Concept

The product is a QR menu, but the restaurant is a _place_: a rice-and-kacchi house on
a Dhaka pavement, zinc counters, steam, sharp mustard light, hand-painted signboards.
The interface borrows the materials of that place — **warm paper, printer's ink, one
vermilion stamp, a ticket stub** — instead of the software-default language of rounded
cards and gradients.

The signature idea: **the menu is a printed ticket, and the table is the hero.** Every
guest screen carries the restaurant + table as a "table stamp" (a stamped ticket edge
in the top corner), so the guest always knows where they are and that the app belongs
to this restaurant, not to a platform.

## Three mood words

**Warm · Precise · Alive.**

## Branding is a file, not a search-and-replace

Every brand value lives in **`apps/web/src/lib/brand.ts`** and is applied to the document
by the root layout as CSS custom properties, so a change there changes the product:
name, Bangla name, cuisine line, story, tone words, wordmark (a self-hosted file or the
name set in type), the full palette and its dark counterpart. `globals.css` keeps the
same values as defaults for any page rendered outside the layout, and a unit test
asserts the palette's contrast ratios rather than trusting the comment above them.

To take delivery of a real brand you edit one file: `brand.ts`. If the owner supplies a
logo, drop it in `public/brand/` and set `brand.logo.src` — `Wordmark` switches from type
to file with no other edit.

## Brand input (owner-editable)

| Field           | Value used here                                                                                                                               | Where to change it                                             |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Name            | **BhojonDine** (the name already used in the app's TOTP issuer)                                                                               | `--brand-name` in `globals.css`, `APP_NAME` in `lib/config.ts` |
| Cuisine / story | Old-Dhaka rice house: kacchi, borhani, kebabs; family recipes, one kitchen, no fusion                                                         | `docs/design-brief.md` (this line) + `lib/i18n.tsx` copy       |
| Palette         | paper / ink / ember / moss / saffron (below)                                                                                                  | tokens in `globals.css`                                        |
| Logo            | none supplied — the wordmark is set in the display face with a stamped rule                                                                   | `components/lockup.tsx`                                        |
| Food photos     | none supplied — **art-directed placeholders** (token-built colour fields with the dish's initial and a "photo coming" rule, never a grey box) | `components/dish-media.tsx`                                    |
| Tone            | warm and direct, a little proud; Bangla first, English alongside                                                                              | `lib/i18n.tsx`                                                 |

## Palette, with roles and measured contrast

Measured with the WCAG relative-luminance formula (`node -e` in the commit that added
this file); the numbers are ratios, not estimates.

| Token          | Hex       | Role                                      | On paper          | Notes                                               |
| -------------- | --------- | ----------------------------------------- | ----------------- | --------------------------------------------------- |
| `--paper`      | `#F7F1E6` | page ground                               | —                 | warm, not white: less glare under restaurant lights |
| `--paper-deep` | `#EFE6D6` | recessed blocks, ticket stubs             | —                 |                                                     |
| `--ink`        | `#16120E` | type, rules, icons                        | **16.57:1**       | AAA at every size                                   |
| `--ember`      | `#B23A1F` | primary action, the stamp, price emphasis | **5.31:1**        | AA for body, AAA for large                          |
| `--moss`       | `#1E5B4A` | success, "ready", paid                    | **7.05:1**        | never used alone to mean "good"                     |
| `--saffron`    | `#D99A2B` | heat, warnings, timers                    | 7.64:1 **on ink** | never as a text colour on paper (2.4:1)             |
| `--ash`        | `#6E6353` | secondary text                            | **5.23:1**        | passes AA for body copy                             |

Dark mode is not a generated inversion: paper becomes ink-soaked `#14110D`, the stamp
lightens to `#E8785F` (5.1:1 on the dark ground), and saffron stays the timer colour.

## Type system

Self-hosted, shipped as woff2 through `@fontsource` — **no font CDN, no Google Fonts
request, no third-party origin**, which the CSP (`font-src 'self'`) enforces.

| Role    | Latin                                         | Bangla                    | Why                                                                                                                                                              |
| ------- | --------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Display | **Fraunces** (variable, 400–900, `SOFT` axis) | **Baloo Da 2** (variable) | Fraunces is a soft-serif with ink traps: printed, warm, opinionated. Baloo Da 2 is its Bangla counterpart — rounded, high x-height, equally loud at large sizes. |
| Text    | **Public Sans** (variable)                    | **Hind Siliguri**         | Neutral, excellent numerals; Hind Siliguri is designed for UI-size Bangla, with the thicker matras that small type needs.                                        |

Scale (fluid, `clamp`, 1.25 ratio at the small end, 1.33 at the large):

| Token          | Size                          | Line-height | Use                                          |
| -------------- | ----------------------------- | ----------- | -------------------------------------------- |
| `--fs-display` | `clamp(2.4rem, 9vw, 4rem)`    | 0.95        | one per screen: table number, total, "Ready" |
| `--fs-h1`      | `clamp(1.65rem, 5vw, 2.1rem)` | 1.1         | screen title                                 |
| `--fs-h2`      | `1.25rem`                     | 1.25        | section, dish name                           |
| `--fs-body`    | `1rem`                        | 1.55        | everything a guest reads                     |
| `--fs-small`   | `0.875rem`                    | 1.45        | meta                                         |
| `--fs-micro`   | `0.75rem`                     | 1.3         | labels, all caps, `+0.08em` tracking         |

Bangla gets a **+0.06 line-height and −2 % size** correction (`[lang='bn']`), because
Hind Siliguri's matras sit higher than Public Sans' ascenders: without it, Bangla
looks "smaller" at the same nominal size. Both languages are set to the same optical
weight — that is the whole point of a pair.

## Spacing, grid, radii

- Scale: `4 · 8 · 12 · 16 · 24 · 32 · 48 · 64` (`--sp-1…--sp-8`). Nothing in between.
- Layout: single column on a phone with **asymmetric margins** — 20 px left, 32 px
  right on lists, so the eye is pulled toward the content edge and the ticket edge has
  room to breathe.
- Radii: `--r-sm 6px` (chips, inputs), `--r-md 10px` (cards), `--r-lg 18px` (sheets).
  Not everything is a pill, and no card is a `rounded-2xl` clone.
- One rule style: hairline `1px` in `--line` (`#DCD2C0`), plus a heavier `2px` ink rule
  for section starts — the "printed rule" signature.

## Iconography

A custom set (`components/icons.tsx`), drawn on a 24 px grid with a **2 px stroke, 2 px
corner radius, open counters** — a pen, not a library. Sixteen icons: flame, cart,
bell, clock, receipt, table, star, check, arrow, chevron, wifi, play, trophy, split,
waiter, close. No emoji anywhere in the product (lint-enforced in the design tokens
doc, reviewed in the gallery).

## Signature element per screen

| Screen      | Signature                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| Menu        | the **spice ladder** — a vertical flame gauge that fills as you drag, with the level names set in the display face |
| Dish detail | a **ticket sheet** that slides from the bottom, its top edge perforated (View Transitions where supported)         |
| Tracker     | an illustrated **cooking scene**: pan → steam → plate, driven by real item status, with an ETA ring                |
| Call waiter | a **press-and-hold** disc that fills with ink, then turns to "on the way"                                          |
| Bill        | a **receipt** with a torn edge and a running total in display type                                                 |
| Payment     | the **table stamp** stays, and success is only ever drawn _after_ the server confirms                              |
| Kitchen     | huge numerals, a saffron timer bar that is the only motion                                                         |
| Cashier     | the **floor map**: tables as a plan, not a list                                                                    |
| Admin       | **paired bars** for DoD/MoM/YoY, animated once on load, never looping                                              |

## What is banned, and what replaced it

| Banned                       | Here                                                                   |
| ---------------------------- | ---------------------------------------------------------------------- |
| purple/pink gradients        | none; gradients exist only as a 2 % paper grain and a steam blur       |
| glassmorphism                | opaque paper, one soft shadow at most                                  |
| identical rounded card grids | lists with alternating indents; dish rows are rows, not tiles          |
| emoji icons                  | custom SVG set                                                         |
| stock hero layouts           | the menu opens on the table stamp and the day's line, not a hero image |
| centred everything           | asymmetric margins; type set left, numbers set right                   |
| drop-shadow soup             | one shadow token, used on sheets only                                  |
| lorem copy                   | every string written in both languages, with the restaurant's voice    |

## Photography

One component, `DishMedia`, is the only place a dish image is rendered, and it encodes
the rules:

- **Responsive AVIF/WebP** through Next's own optimiser (same origin, `img-src 'self'`);
  `sizes` is always passed, so a 390 px phone fetches a 390 px file rather than a 1280 px
  one. Uploads are already normalised to WebP by the API's scan/re-encode pipeline.
- **Blur-up**: the placeholder is the same colour field as the no-photo state, and the
  photograph cross-fades over it on decode. Both occupy one `aspect-ratio` box, so there
  is no layout shift (CLS stays at 0 for this element by construction).
- **Focal-point crops** via `object-position` (`center | top | bottom | left | right`),
  applied per usage; a stored per-dish focal point needs one API field and is called out
  in the report rather than faked.
- **Failure is a state**: a 404, a network error or a blocked URL falls back to the
  placeholder — the menu still reads.

Photographs enter through the platform's only upload path (`POST /admin/uploads`:
step-up auth, rate limit, size/type checks, live ClamAV scan, re-encode), and the item is
patched to point at the stored file only after the scanner returns CLEAN.
