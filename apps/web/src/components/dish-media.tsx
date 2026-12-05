'use client';

import Image from 'next/image';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { focalPosition, mediaSrc, MEDIA_SIZES, type FocalPoint } from '@/lib/media';

/**
 * A dish photograph, or the art-directed placeholder that stands in for one.
 *
 * What this does, and why each part is not optional:
 *
 *  * **Responsive AVIF/WebP** through Next's own optimiser — `sizes` is passed so a
 *    phone fetches a phone-sized file, `formats` is set in next.config.ts, and the
 *    result is served from our origin (CSP `img-src 'self'`).
 *  * **Blur-up**: the placeholder is not a grey box, it is the same colour field the
 *    no-photo state uses, and the photograph cross-fades over it once decoded. There is
 *    no layout shift because both occupy the same `aspect-ratio` box.
 *  * **Focal-point crops** via `object-position`, so a portrait phone crop and a
 *    landscape tablet crop both keep the plate in frame.
 *  * **Failure is a state, not a blank**: a network error, a 404 or a blocked URL all
 *    fall back to the placeholder — the menu still reads.
 */
export function DishMedia({
  src,
  alt,
  focal = 'center',
  sizes = MEDIA_SIZES.row,
  priority = false,
  className,
  transitionName,
  initial,
}: {
  src: string | null;
  alt: string;
  focal?: FocalPoint;
  sizes?: string;
  priority?: boolean;
  className?: string;
  /** Shared-element name for the dish-detail View Transition. */
  transitionName?: string;
  /** First character, for the placeholder. */
  initial?: string;
}): ReactNode {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const resolved = mediaSrc(src);
  const showPhoto = Boolean(resolved) && !failed;

  if (!showPhoto) {
    return (
      <div
        className={`dish-media ${className ?? ''}`}
        style={{ viewTransitionName: transitionName }}
      >
        <div className="dish-media__placeholder" aria-hidden="true">
          {initial ?? '·'}
        </div>
        <span className="sr-only">{alt}</span>
      </div>
    );
  }

  return (
    <div className={`dish-media ${className ?? ''}`} style={{ viewTransitionName: transitionName }}>
      {!loaded && (
        <div className="dish-media__placeholder" aria-hidden="true">
          {initial ?? '·'}
        </div>
      )}
      <Image
        src={resolved as string}
        alt={alt}
        fill
        sizes={sizes}
        priority={priority}
        loading={priority ? undefined : 'lazy'}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        style={{
          objectFit: 'cover',
          objectPosition: focalPosition(focal),
          // The cross-fade is opacity only, and it is reduced to an instant swap when
          // the guest asks for less motion (globals.css sets the duration to 1ms).
          opacity: loaded ? 1 : 0,
          transition: 'opacity var(--dur-fast) linear',
        }}
      />
    </div>
  );
}
