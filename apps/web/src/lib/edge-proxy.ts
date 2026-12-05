/**
 * The `/api/*` hop from the web Worker to the API container Worker.
 *
 * On the compose path Next's `rewrites()` forwards `/api/*` to `API_ORIGIN`. On
 * Cloudflare there is no reachable origin: the API Worker has no public hostname, so
 * the only way in is the `API` service binding. That interception happens in
 * `cloudflare-worker.ts` — thirty lines of glue that cannot be unit tested — so the
 * part that decides *anything* lives here and is tested:
 *
 *  * which requests are API requests;
 *  * what path the API sees (`/api/orders` → `/orders`, exactly as the rewrite did);
 *  * that a client cannot smuggle its own `x-qrdining-edge` header past us;
 *  * that the address Cloudflare reported is signed with the shared secret.
 *
 * WebSocket upgrades are passed straight through: Socket.IO lives on this path, and a
 * service binding forwards the upgrade response untouched.
 */

import { EDGE_ASSERTION_HEADER, edgeAssertionForRequest } from './edge-assertion';

/** Path prefix that belongs to the API rather than to Next. */
export const API_PREFIX = '/api';

/** Internal origin used for the outbound request. Never resolved: a binding dispatches it. */
export const API_INTERNAL_ORIGIN = 'https://api.internal';

/** True for `/api` and `/api/...`, false for `/apix` and everything else. */
export function isApiRequest(url: URL): boolean {
  return url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`);
}

/** `/api/orders/current?x=1` → `/orders/current?x=1`. `/api` → `/`. */
export function toApiPath(url: URL): string {
  const rest = url.pathname.slice(API_PREFIX.length);
  return `${rest.length === 0 ? '/' : rest}${url.search}`;
}

const BODYLESS_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Builds the request the API receives: same method, same body, same headers except the
 * ones this tier owns.
 */
export async function buildApiRequest(
  request: Request,
  options: { secret?: string; nowSeconds?: number } = {},
): Promise<Request> {
  const headers = new Headers(request.headers);

  // Never trust a client-supplied assertion — ours is the only one that is signed.
  headers.delete(EDGE_ASSERTION_HEADER);
  // The platform's own view of the peer is meaningless once the request is inside the
  // platform (the peer is a Worker); the API uses the signed address instead. Vercel's
  // header is deleted for the same reason: it must never arrive at the API unsigned.
  headers.delete('cf-connecting-ip');
  headers.delete('x-vercel-forwarded-for');
  headers.delete('x-real-ip');

  const assertion = await edgeAssertionForRequest(
    request.headers,
    options.secret,
    options.nowSeconds,
  );
  if (assertion) headers.set(EDGE_ASSERTION_HEADER, assertion);

  const target = new URL(`${API_INTERNAL_ORIGIN}${toApiPath(new URL(request.url))}`);
  const init: RequestInit & { duplex?: 'half' } = {
    method: request.method,
    headers,
    redirect: 'manual',
  };
  if (!BODYLESS_METHODS.has(request.method)) {
    init.body = request.body;
    // Required by the runtime when streaming a request body through a subrequest.
    init.duplex = 'half';
  }
  return new Request(target, init);
}

/**
 * Sends one API request through the binding and returns its response unchanged.
 *
 * A binding failure is a 502 with the same problem+json shape the API uses, so the
 * browser sees a contract it already understands rather than an HTML error page.
 */
export async function proxyApiRequest(
  request: Request,
  dispatch: (request: Request) => Promise<Response>,
  options: { secret?: string } = {},
): Promise<Response> {
  let outbound: Request;
  try {
    outbound = await buildApiRequest(request, options);
  } catch {
    return problemResponse(400, 'The request could not be forwarded.');
  }

  try {
    return await dispatch(outbound);
  } catch {
    return problemResponse(502, 'The ordering service is unreachable.');
  }
}

function problemResponse(status: number, detail: string): Response {
  return new Response(
    JSON.stringify({
      type: 'about:blank',
      title: status === 502 ? 'Bad gateway' : 'Bad request',
      status,
      detail,
    }),
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}
