/**
 * The browser's real address, vouched for by the web tier.
 *
 * On the compose path the API sits behind Caddy and reads `X-Forwarded-For` from a
 * peer in `TRUSTED_PROXY_CIDRS` (ADR D-26). On the Cloudflare path the API sits
 * behind *this* Worker, so the peer is always a Worker and every request would
 * otherwise look like one address — which would collapse the venue/off-site split,
 * the per-address velocity ceilings and the admin IP allowlist into a single
 * meaningless "edge" bucket.
 *
 * So the web tier signs the address the platform told it — Cloudflare's
 * `cf-connecting-ip` or Vercel's `x-vercel-forwarded-for`, never `x-forwarded-for`
 * and never a header the client could have written itself:
 *
 *     x-qrdining-edge: v1.<issuedAt>.<ip>.<hex hmac-sha256 of "v1.<issuedAt>.<ip>">
 *
 * The API verifies that assertion with a shared secret it never sends to a browser
 * (`apps/api/src/traffic/edge-assertion.ts`), rejects a stale one, and — in
 * `required` mode — refuses a request that arrives without it. Signing happens here
 * rather than in a Cloudflare Transform Rule because the secret must not be
 * readable in the dashboard by anyone who can edit rules, and because a rule cannot
 * compute an HMAC.
 *
 * Nothing here runs unless the deployment actually has a secret: on the compose path
 * `EDGE_ASSERTION_SECRET` is unset, `signEdgeAssertion` returns `null`, the header is
 * never added, and the API keeps using its Caddy rule. That is the one behaviour the
 * API's `off` mode depends on.
 */

export const EDGE_ASSERTION_HEADER = 'x-qrdining-edge';

/** The header Cloudflare sets with the address it actually received the request from. */
export const CLOUDFLARE_CLIENT_IP_HEADER = 'cf-connecting-ip';

/**
 * The header Vercel sets with the address it actually received the request from.
 *
 * `x-forwarded-for` carries the same value, but Vercel documents that it "could be
 * overwritten if you're using a proxy on top of Vercel"; `x-vercel-forwarded-for` is
 * the copy nothing in front of the platform touches. Either way the platform replaces
 * a client-supplied value, which is the only reason it may be signed at all — see
 * `clientIpSource`.
 */
export const VERCEL_CLIENT_IP_HEADER = 'x-vercel-forwarded-for';

/**
 * Which platform is in front of this deployment, and therefore which header holds the
 * address that is safe to sign.
 *
 * This is configuration rather than guesswork on purpose. Reading "whichever of the two
 * headers is present" would let a client choose: on Vercel it could send
 * `cf-connecting-ip` itself and be signed under that address, and on Cloudflare it could
 * send `x-vercel-forwarded-for`. Both are rate-limit and allowlist identities, so a
 * client that can pick one has escaped the control.
 *
 * The default is the Cloudflare path, so a deployment that has not been told otherwise
 * behaves exactly as it did before this setting existed. A misspelt value falls back to
 * the default, which fails closed: no `cf-connecting-ip`, no assertion, and an API in
 * `required` mode answers 403 rather than believing an unvouched address.
 */
export type ClientIpSource = 'cloudflare' | 'vercel';

export function clientIpSource(
  value: string | undefined = process.env.EDGE_CLIENT_IP_SOURCE,
): ClientIpSource {
  return value === 'vercel' ? 'vercel' : 'cloudflare';
}

/**
 * The address the platform reported, or `null` when it reported none.
 *
 * Only one header is read — the one belonging to the configured platform — so a header
 * the client controls never wins. Cloudflare sends a single address; a Vercel value is
 * comma-separated like any `X-Forwarded-For`, and the left-most entry is the client.
 */
export function platformClientIp(
  headers: { get(name: string): string | null },
  source: ClientIpSource,
): string | null {
  const raw = headers.get(
    source === 'vercel' ? VERCEL_CLIENT_IP_HEADER : CLOUDFLARE_CLIENT_IP_HEADER,
  );
  const first = raw?.split(',')[0]?.trim();
  return first ? first : null;
}

/** The exact bytes both sides sign. Kept in one function so they cannot drift. */
export function edgeAssertionPayload(issuedAtSeconds: number, clientIp: string): string {
  return `v1.${issuedAtSeconds}.${clientIp}`;
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Signs one address. `nowSeconds` exists for tests; production calls it with the clock.
 * Web Crypto, not `node:crypto`: this runs in the middleware's runtime.
 */
export async function signEdgeAssertion(input: {
  clientIp: string;
  secret: string;
  nowSeconds?: number;
}): Promise<string> {
  const issuedAt = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload = edgeAssertionPayload(issuedAt, input.clientIp);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(input.secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${toHex(signature)}`;
}

/**
 * The header value for a request, or `null` when there is nothing to vouch for.
 *
 * Two conditions, both necessary: a secret is configured (an edge deployment, rather
 * than the compose path) and the platform said what the client's address was. A request
 * that arrives with neither is left alone rather than signed with a guessed address.
 */
export async function edgeAssertionForRequest(
  headers: { get(name: string): string | null },
  secret: string | undefined = process.env.EDGE_ASSERTION_SECRET,
  nowSeconds?: number,
  source: ClientIpSource = clientIpSource(),
): Promise<string | null> {
  if (!secret) return null;
  const clientIp = platformClientIp(headers, source);
  if (!clientIp) return null;
  return signEdgeAssertion({ clientIp, secret, nowSeconds });
}
