'use client';

import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { prefersReducedMotion } from '@/lib/motion';

/**
 * A Lottie scene, loaded late and never trusted.
 *
 * The contract, in order of what matters:
 *
 *  1. **Nothing is fetched until the slot is on screen** (IntersectionObserver) and the
 *     guest has not asked for reduced motion. The first paint of the page therefore
 *     contains no animation code at all.
 *  2. **The runtime is a lazy chunk**: `import('lottie-web/build/player/lottie_light')`
 *     lives in this file, which is itself only referenced by the two screens that use
 *     it, so `lottie` never enters the guest menu's first load.
 *  3. **Every failure is the fallback**: no IntersectionObserver, no WebGL, a 404 on the
 *     JSON, a parse error, a thrown exception inside the player — all of them leave the
 *     hand-drawn SVG in place. The scene is decoration over a state that is already
 *     stated in words, so failing to decorate is not a failure.
 *  4. **`prefers-reduced-motion` gets the fallback on purpose**, not a paused animation:
 *     a still frame of a moving thing is worse than a still drawing.
 */
export function MotionScene({
  src,
  label,
  fallback,
  className,
  loop = true,
}: {
  src: string;
  label: string;
  fallback: ReactNode;
  className?: string;
  loop?: boolean;
}): ReactNode {
  const holder = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<'idle' | 'playing' | 'fallback'>('idle');

  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    if (prefersReducedMotion()) {
      setStatus('fallback');
      return;
    }
    if (typeof IntersectionObserver !== 'function') {
      setStatus('fallback');
      return;
    }

    let disposed = false;
    let animation: { destroy: () => void } | null = null;

    const start = async () => {
      try {
        const [runtime, payload] = await Promise.all([
          import('lottie-web/build/player/lottie_light'),
          fetch(src, { credentials: 'same-origin' }).then((response) => {
            if (!response.ok) throw new Error(`motion asset ${response.status}`);
            return response.json() as Promise<Record<string, unknown>>;
          }),
        ]);
        if (disposed) return;
        const loadAnimation = (runtime as { default?: { loadAnimation?: unknown } }).default
          ?.loadAnimation as
          ((options: Record<string, unknown>) => { destroy: () => void }) | undefined;
        if (typeof loadAnimation !== 'function') throw new Error('lottie runtime unavailable');
        animation = loadAnimation({
          container: node,
          renderer: 'svg',
          loop,
          autoplay: true,
          animationData: payload,
          rendererSettings: { preserveAspectRatio: 'xMidYMid meet', progressiveLoad: true },
        });
        if (disposed) {
          animation.destroy();
          return;
        }
        setStatus('playing');
      } catch {
        if (!disposed) setStatus('fallback');
      }
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          void start();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);

    return () => {
      disposed = true;
      observer.disconnect();
      animation?.destroy();
    };
  }, [src, loop]);

  return (
    <div
      className={`motion-slot ${className ?? ''}`}
      data-motion-scene={status}
      role="img"
      aria-label={label}
    >
      {status === 'playing' ? <div ref={holder} className="motion-slot__canvas" /> : fallback}
    </div>
  );
}
