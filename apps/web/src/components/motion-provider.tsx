'use client';

import type { ReactNode } from 'react';
import { useEffect } from 'react';

/**
 * Publishes the guest's motion preference as `data-motion` on `<html>`.
 *
 * CSS can honour `prefers-reduced-motion` on its own, but the two places that need a
 * *different* animation (the cart hop, the sheet) live in JavaScript. Doing this once
 * per session in a client component — rather than a blocking inline script, which the
 * nonce CSP would reject — keeps the first paint free of both flicker and inline code.
 */
export function MotionProvider({ children }: { children: ReactNode }): ReactNode {
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const apply = () => {
      document.documentElement.dataset.motion = query.matches ? 'reduced' : 'full';
    };
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, []);

  return children;
}
