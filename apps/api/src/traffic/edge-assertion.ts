import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The Worker → Container trust boundary (ADR D-47).
 *
 * When the API runs as a Cloudflare Container it has **no public hostname or port**:
 * the only way in is the edge Worker. That Worker sees the real client address
 * (`CF-Connecting-IP`) and the API does not, so the Worker states it in a header — and
 * states it in a way a client cannot forge:
 *
 *     x-qrdining-edge: v1.<unix-seconds>.<client-ip>.<hex hmac-sha256>
 *
 * The signature covers the version, the timestamp and the address, so a guest cannot
 * promote themselves to a venue address by editing a header, cannot move a rate-limit
 * budget onto somebody else's address, and cannot replay yesterday's header because the
 * timestamp is inside the signed material and the window is short.
 *
 * `X-Forwarded-For`, `CF-Connecting-IP` and `Forwarded` are **never** consulted for
 * identity when this assertion is required: they are attacker-controlled text. The
 * middleware deletes them either way, so nothing downstream can accidentally believe
 * them.
 */
export const EDGE_ASSERTION_HEADER = 'x-qrdining-edge';

export type EdgeRejection =
  'missing' | 'malformed' | 'stale' | 'future' | 'bad-signature' | 'bad-ip';

export interface EdgeAssertion {
  readonly ip: string;
  readonly issuedAt: number;
}

export type EdgeVerification =
  | { readonly ok: true; readonly assertion: EdgeAssertion }
  | { readonly ok: false; readonly reason: EdgeRejection };

/** Cheap shape check: an IPv4 dotted quad or something containing a colon (IPv6). */
function isAddress(value: string): boolean {
  if (value.length === 0 || value.length > 64) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split('.').every((octet) => Number(octet) <= 255);
  }
  return /^[0-9a-fA-F:.]+$/.test(value) && value.includes(':');
}

function signature(secret: string, issuedAt: number, ip: string): string {
  return createHmac('sha256', secret).update(`v1.${issuedAt}.${ip}`).digest('hex');
}

export function signEdgeAssertion(input: {
  readonly clientIp: string;
  readonly secret: string;
  readonly nowSeconds?: number;
}): string {
  if (!isAddress(input.clientIp)) throw new Error('clientIp is not an IP address');
  const issuedAt = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  return `v1.${issuedAt}.${input.clientIp}.${signature(input.secret, issuedAt, input.clientIp)}`;
}

export function verifyEdgeAssertion(
  value: string | undefined | null,
  options: {
    readonly secret: string | null;
    readonly maxSkewSeconds?: number;
    readonly nowSeconds?: number;
  },
): EdgeVerification {
  if (!options.secret) return { ok: false, reason: 'missing' };
  if (!value) return { ok: false, reason: 'missing' };

  // Split from the right: an IPv4 address contains dots, so the address is everything
  // between the timestamp and the MAC.
  const parts = value.split('.');
  if (parts.length < 4 || parts[0] !== 'v1') return { ok: false, reason: 'malformed' };
  const presented = parts[parts.length - 1] as string;
  const rawIssuedAt = parts[1] as string;
  const ip = parts.slice(2, -1).join('.');
  if (!/^\d{1,12}$/.test(rawIssuedAt)) return { ok: false, reason: 'malformed' };
  if (!isAddress(ip)) return { ok: false, reason: 'bad-ip' };

  const issuedAt = Number(rawIssuedAt);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = options.maxSkewSeconds ?? 90;

  // Signature first, then freshness: a forged header should never reach the clock
  // comparison, and the comparison is what a replay would otherwise pass.
  const expected = signature(options.secret, issuedAt, ip);
  const presentedBuffer = Buffer.from(presented, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (
    presentedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(presentedBuffer, expectedBuffer)
  ) {
    return { ok: false, reason: 'bad-signature' };
  }

  if (issuedAt > now + skew) return { ok: false, reason: 'future' };
  if (issuedAt < now - skew) return { ok: false, reason: 'stale' };

  return { ok: true, assertion: { ip, issuedAt } };
}
