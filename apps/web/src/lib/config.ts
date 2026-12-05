/**
 * The one place the client learns where the API is.
 *
 * Always a same-origin path: Next proxies `/api/*` to the API server (see
 * `next.config.ts`). Nothing here can be pointed at another host from the
 * browser, and no secret ever enters the client bundle.
 */
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? '/api';

/** True when the app is running as an installed PWA. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
