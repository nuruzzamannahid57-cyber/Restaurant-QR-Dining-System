# Motion language

Motion here communicates **state change** — cause and effect — and nothing else. If an
animation cannot name what it is telling the guest, it does not ship.

## Tokens (`globals.css` → `lib/motion.ts`)

| Token           | Value                           | Feels like              | Used for                                  |
| --------------- | ------------------------------- | ----------------------- | ----------------------------------------- |
| `--dur-instant` | 90 ms                           | a tap acknowledging     | button press, chip toggle                 |
| `--dur-fast`    | 180 ms                          | a card settling         | list item enter, sheet dismiss            |
| `--dur-base`    | 280 ms                          | a sheet arriving        | dish sheet, tab switch                    |
| `--dur-slow`    | 520 ms                          | a moment worth noticing | "Ready" celebration, ETA ring catch-up    |
| `--ease-out`    | `cubic-bezier(.22,.61,.36,1)`   | decisive, decelerating  | entrances                                 |
| `--ease-in`     | `cubic-bezier(.55,.06,.68,.19)` | leaving, no hesitation  | exits                                     |
| `--ease-spring` | `cubic-bezier(.34,1.56,.64,1)`  | a physical pop          | chip select, stepper, fly-to-cart landing |

A spring, not a bounce: overshoot is capped at ~10 %. Nothing wobbles twice.

## Rules

1. **Transform and opacity only.** No animation of `top`, `height`, `width`, `filter`
   or `box-shadow` on a scrolling surface. The ETA ring animates `stroke-dashoffset`,
   which is a paint-only property on a single element, and is the one documented
   exception.
2. **Nothing animates on first paint except one entrance per screen.** A guest waiting
   for food does not need a second show.
3. **Every animation has a reduced-motion alternative**, not a disabled state:
   - fly-to-cart → the cart badge pulses once (scale 1 → 1.06 → 1);
   - sheet slide → a 90 ms cross-fade;
   - ETA ring → the number changes with no tween;
   - celebration → the word "Ready" appears in `--ember`, no particles;
   - kitchen timer emphasis → the bar's colour changes, it does not pulse.
4. **The budget**: no animation runs longer than 520 ms; no more than two elements
   animate simultaneously on a phone; no animation starts on scroll except the
   category parallax, which is scroll-linked (compositor-driven) and therefore free.
5. **Haptics** (`navigator.vibrate`) fire on commit actions only — add to cart, call
   waiter, payment confirmed. Never on scroll, never on hover. Silently absent where
   unsupported.

## The catalogue

| Moment              | Cause                     | Motion                                                                                                          | Reduced-motion alternative                               |
| ------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Dish sheet opens    | tap a dish                | sheet rises 280 ms `--ease-out`, backdrop ink at 24 %                                                           | cross-fade 90 ms                                         |
| Spice ladder        | drag/tap a level          | flame fill tracks the pointer; level snaps with spring                                                          | flames toggle instantly; `aria-live` announces the level |
| Add-on chip         | tap                       | scale 0.96 → 1 with spring, ink border draws in                                                                 | instant border                                           |
| Quantity stepper    | ±                         | the number "rolls" 6 px and settles; total swaps with no tween                                                  | instant                                                  |
| Add to cart         | tap "Add"                 | a 12 px dot of the dish colour flies to the cart badge along a quadratic path (350 ms); badge pops              | badge pulses once                                        |
| Order tracker       | poll returns a new status | the scene changes stage: pan → steam → plate, 520 ms cross-fade of layers; ETA ring eases to the new value      | stage label updates, ring number changes                 |
| Food ready          | status becomes `READY`    | the plate layer scales 0.94 → 1 and a saffron rule sweeps once; the word "Ready" fades in                       | word "Ready" appears                                     |
| Call waiter         | press and hold 600 ms     | the disc fills with ink in a radial wipe, then switches to "on the way"                                         | tap once, immediate state change                         |
| Waiter call limited | server rate limit         | the disc becomes disabled with the wait time, no animation                                                      | same                                                     |
| Bill opens          | tap bill                  | receipt lines stagger 20 ms each (max 12 lines)                                                                 | all lines appear                                         |
| Payment method      | select                    | the selected row's rule thickens and slides                                                                     | instant                                                  |
| Payment confirmed   | **server** confirms       | the table stamp presses down (scale 1 → 0.97 → 1) and a moss rule draws under the total                         | moss rule appears                                        |
| Payment pending     | server has not confirmed  | a single 1.2 s breathing dot in the status row — the only looping animation in the product, and it means "wait" | a static "checking…"                                     |
| Review stars        | tap                       | the star fills with a 90 ms scale pop                                                                           | fill appears                                             |

## The animated scenes (Lottie, self-hosted)

Two moments are drawn rather than styled: the pan on the fire in the tracker, and the
bell ripple that confirms a waiter call. Both are Lottie JSON generated by
`scripts/gen-motion-assets.mjs` into `apps/web/public/motion/` — readable in git, no
images, no expressions, nothing the CSP blocks.

| Rule                       | Implementation                                                                                                                                                  |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Never in the first load    | `MotionScene` is the only importer of `lottie-web/build/player/lottie_light`; that chunk is **45.4 KB gzip** and no route preloads it                           |
| Never fetched until needed | an `IntersectionObserver` starts the load when the slot is within 120 px of the viewport                                                                        |
| Never trusted              | a missing observer, a 404, a parse error or a thrown player all leave the hand-drawn SVG in place — the scene decorates a state that is already stated in words |
| Never for reduced motion   | the fallback _is_ the alternative: a still drawing, not a paused animation                                                                                      |
| Never the only signal      | the stage name ("Cooking", "Ready") is text next to the scene; the scene is `aria-hidden` decoration                                                            |

## Shared element: the dish

The thumbnail in the menu takes the `dish-hero` View Transition name for one frame, then
hands it to the sheet's hero image inside the update. Without View Transitions — or with
reduced motion — the sheet opens in the same tick and no animation pretends otherwise.

## Win and lose

A win is the only place the product shouts: the word takes the display face at full size
and a moss rule sweeps under it once (520 ms). Losing is quieter — the same words, a
fade — because a guest who lost did not ask for a performance. Both are `role="status"`,
and reduced motion leaves still text with the same colours.

## Reconnect and offline

- Offline: the header stamp desaturates and a hairline saffron rule appears under it —
  colour **and** the words "offline, orders will send" (never colour alone).
- Reconnect: the rule fades in 180 ms and the queued-order count is announced.

## Performance guard

Every animated element is `will-change: transform` only while animating, removed after.
`prefers-reduced-motion` is read once per session (`lib/motion.ts`) and exposed as
`data-motion="reduced"` on `<html>`, so CSS can branch without a JS re-render.
