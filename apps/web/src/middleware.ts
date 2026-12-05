import { NextResponse, type NextRequest } from 'next/server';
import { edgeAssertionForRequest, EDGE_ASSERTION_HEADER } from './lib/edge-assertion';

/**
 * A strict, nonce-based Content-Security-Policy for every document.
 *
 * The nonce is minted per request, handed to the app through `x-nonce` (the root
 * layout reads it) and also set as the *request* CSP header, which is how Next
 * knows to stamp its own bootstrap scripts with it. There is deliberately no
 * `'unsafe-inline'` on `script-src`: the app ships no inline scripts, and with
 * `'strict-dynamic'` any script the nonce loads may load its own dependencies, so
 * adding one later does not need a policy hole.
 *
 * `style-src` keeps `'unsafe-inline'` because Next injects critical CSS as a
 * style attribute during streaming; a style attribute cannot exfiltrate a token
 * the way a script can, and the value is documented rather than pretended away.
 */
export async function middleware(request: NextRequest): Promise<NextResponse> {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV !== 'production';

  const policy = [
    "default-src 'self'",
    // `'unsafe-eval'` is a development-only concession for React Refresh; it is
    // asserted absent in the production policy by e2e/security.spec.ts.
    isDev
      ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`
      : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(isDev ? [] : ['upgrade-insecure-requests']),
  ].join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', policy);

  /*
   * The API sits behind this Worker on the Cloudflare deployment, so it cannot see the
   * guest's address unless we vouch for it. Signed here, verified there; on the compose
   * path there is no secret and no `cf-connecting-ip`, so no header is added and the
   * API's Caddy rule keeps working (apps/web/src/lib/edge-assertion.ts).
   */
  const assertion = await edgeAssertionForRequest(request.headers);
  if (assertion) requestHeaders.set(EDGE_ASSERTION_HEADER, assertion);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('content-security-policy', policy);
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'no-referrer');
  response.headers.set('cross-origin-opener-policy', 'same-origin');
  response.headers.set('cross-origin-resource-policy', 'same-origin');
  response.headers.set('x-frame-options', 'DENY');
  response.headers.set(
    'permissions-policy',
    'camera=(), microphone=(), geolocation=(), payment=(self)',
  );
  return response;
}

export const config = {
  matcher: [
    /*
     * Every document and API response, but not static assets: those are immutable
     * and adding a per-request nonce would defeat caching for no gain.
     */
    '/((?!_next/static|_next/image|favicon.ico|icons/|manifest.webmanifest).*)',
  ],
};
