'use client';

/**
 * Motion primitives.
 *
 * No animation library: the whole product needs a fly-to-cart hop, a sheet, a
 * spring on a chip and one radial fill, and every one of them is a `transform`
 * (or `stroke-dashoffset`) that the compositor can do. A 40 kB dependency would
 * spend a fifth of the guest bundle on effects that would still have to respect
 * `prefers-reduced-motion` by hand.
 *
 * Durations and easings mirror the tokens in globals.css / docs/motion.md. They are
 * duplicated here in JavaScript because the Web Animations API cannot read a CSS
 * variable for its timing — the file is the single source for both, and both are
 * checked against docs/motion.md in review.
 */

export const DURATION = {
  instant: 90,
  fast: 180,
  base: 280,
  slow: 520,
} as const;

export const EASING = {
  out: 'cubic-bezier(.22,.61,.36,1)',
  in: 'cubic-bezier(.55,.06,.68,.19)',
  spring: 'cubic-bezier(.34,1.56,.64,1)',
} as const;

/** Read once, at module scope, on the client. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A short haptic tick on the actions that commit something (add to cart, call a
 * waiter, confirm a payment). Silence elsewhere, and silence on iOS, where the
 * API is absent — nobody should notice a missing vibration.
 */
export function haptic(pattern: 'tap' | 'commit' | 'success' = 'tap'): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  if (prefersReducedMotion()) return;
  const patterns: Record<typeof pattern, number | number[]> = {
    tap: 8,
    commit: 14,
    success: [12, 40, 18],
  };
  try {
    navigator.vibrate(patterns[pattern]);
  } catch {
    /* a browser that refuses to vibrate is not an error */
  }
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * The fly-to-cart hop: an element travels from `from` to `to` along a quadratic
 * arc, then removes itself. Returns the animation so a caller (or a test) can wait.
 */
export function flyToCart(from: Point, to: Point, colour = 'var(--ember)'): Animation | null {
  if (typeof document === 'undefined') return null;
  if (prefersReducedMotion()) return null;

  const dot = document.createElement('span');
  // jsdom (and any browser without the Web Animations API) must not throw here:
  // the cart badge pulse is the fallback, and a missing hop is not an error.
  if (typeof dot.animate !== 'function') return null;
  dot.className = 'fly-dot';
  dot.style.left = `${from.x - 6}px`;
  dot.style.top = `${from.y - 6}px`;
  dot.style.background = colour;
  dot.setAttribute('aria-hidden', 'true');
  document.body.appendChild(dot);

  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lift = Math.min(-90, dy / 2 - 60);
  const animation = dot.animate(
    [
      { transform: 'translate(0, 0) scale(1)', opacity: 1, offset: 0 },
      { transform: `translate(${dx * 0.55}px, ${lift}px) scale(1.4)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${dx}px, ${dy}px) scale(0.35)`, opacity: 0, offset: 1 },
    ],
    { duration: 350, easing: EASING.out, fill: 'forwards' },
  );
  animation.addEventListener('finish', () => dot.remove());
  // A cancelled animation (navigation, unmount) must not leave a dot behind.
  animation.addEventListener('cancel', () => dot.remove());
  return animation;
}

/** Pulse an element once — the reduced-motion-friendly alternative to fly-to-cart. */
export function pulse(element: Element | null): void {
  if (!element) return;
  element.setAttribute('data-pulse', 'true');
  window.setTimeout(() => element.removeAttribute('data-pulse'), DURATION.base + 40);
}

/**
 * Start a View Transition when the browser has one, and fall back to running the
 * update immediately. The dish sheet is the only place that needs it; everything
 * else is a CSS transition on a class.
 */
export function withViewTransition(update: () => void): void {
  const doc = document as Document & {
    startViewTransition?: (callback: () => void) => { finished: Promise<void> };
  };
  if (!doc.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  doc.startViewTransition(update);
}
