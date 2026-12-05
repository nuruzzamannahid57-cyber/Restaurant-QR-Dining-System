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
 * So the web tier signs the address it was told by Cloudflare:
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
 * Two conditions, both necessary: a secret is configured (Cloudflare deployment) and
 * Cloudflare said what the client's address was. A request that arrives with neither
 * is left alone rather than signed with a guessed address.
 */
export async function edgeAssertionForRequest(
  headers: { get(name: string): string | null },
  secret: string | undefined = process.env.EDGE_ASSERTION_SECRET,
  nowSeconds?: number,
): Promise<string | null> {
  if (!secret) return null;
  const clientIp = headers.get(CLOUDFLARE_CLIENT_IP_HEADER);
  if (!clientIp) return null;
  return signEdgeAssertion({ clientIp, secret, nowSeconds });
}
