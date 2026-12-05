/**
 * Dish photography helpers.
 *
 * The API stores one scanned, re-encoded WebP per upload and serves it at `/media/:id`.
 * The browser reaches the API through this origin's `/api` proxy (never the API host
 * directly — see next.config.ts), so every image URL is normalised here, once.
 */

export const API_MEDIA_PREFIX = '/api';

/** `/media/abc` → `/api/media/abc`; absolute or already-prefixed URLs are left alone. */
export function mediaSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  if (url.startsWith('/media/')) return `${API_MEDIA_PREFIX}${url}`;
  return url;
}

/**
 * Focal point for a crop, as a CSS `object-position` value.
 *
 * This is deliberately a presentation decision rather than an API field: adding a
 * `focalPoint` column to `menu_items` is a schema and contract change, and this round
 * does not touch the backend. When the API grows the field, this function reads it and
 * nothing else changes. Until then, plated food is framed slightly above centre
 * (`center 42%`), which keeps the plate in view in every crop this app uses.
 */
export type FocalPoint = 'center' | 'top' | 'bottom' | 'left' | 'right';

const POSITION: Record<FocalPoint, string> = {
  center: 'center 42%',
  top: 'center 20%',
  bottom: 'center 70%',
  left: '25% center',
  right: '75% center',
};

export function focalPosition(focal: FocalPoint = 'center'): string {
  return POSITION[focal];
}

/**
 * The `<img sizes>` value for a given slot, so the browser picks a 360 px file for a
 * 360 px phone instead of a 1280 px one. Getting this wrong is the single most common
 * way a "responsive image" ships 8× the bytes it needs.
 */
export const MEDIA_SIZES = {
  thumb: '88px',
  row: '(max-width: 640px) 100vw, 560px',
  hero: '(max-width: 640px) 100vw, 560px',
  strip: '(max-width: 640px) 60vw, 320px',
} as const;
