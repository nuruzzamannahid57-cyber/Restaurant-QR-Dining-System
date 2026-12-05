import { CidrSet, normaliseIp } from './ip';

/**
 * Client address resolution (ADR D-26).
 *
 * `X-Forwarded-For` is attacker-controlled text. It is only consulted when the
 * TCP peer is a proxy we named, and then read right-to-left — the last entry our
 * own proxy appended — stopping at the first address that is not a trusted
 * proxy. A guest who sends their own XFF header is therefore ignored by the
 * first proxy that appends the real address.
 */

export interface ClientAddress {
  /** Canonical address of the client, or null when nothing parseable arrived. */
  readonly ip: string | null;
  /** Where the answer came from — surfaced in logs and the admin console. */
  readonly source: 'socket' | 'forwarded' | 'edge' | 'unresolved';
  /** True when the TCP peer is a configured trusted proxy. */
  readonly trustedPeer: boolean;
  /** Number of proxy hops that were skipped. */
  readonly hops: number;
}

export interface ResolveClientIpInput {
  readonly remoteAddress?: string | null;
  /**
   * Address from a verified edge assertion (`EdgeTrustMiddleware`). When present it is
   * the answer and nothing else is consulted: the trust is cryptographic, not
   * topological, so a container behind a Worker needs no trusted proxy CIDR at all.
   * `trustedPeer` is reported as `true` because the address is vouched for, and `source`
   * says `edge` so a log reader can tell which rule applied.
   */
  readonly assertedIp?: string | null;
  readonly forwardedFor?: string | string[] | null;
  readonly trustedProxies: CidrSet;
  /** Maximum number of trusted hops to walk (RestaurantSettings.trustedProxyHops). */
  readonly maxHops?: number;
  /** Hard cap on the header length we are willing to parse. */
  readonly maxEntries?: number;
}

function splitForwarded(header: string | string[] | null | undefined): string[] {
  if (!header) return [];
  const raw = Array.isArray(header) ? header.join(',') : header;
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function resolveClientIp(input: ResolveClientIpInput): ClientAddress {
  const asserted = normaliseIp(input.assertedIp ?? null);
  if (asserted !== null) {
    return { ip: asserted, source: 'edge', trustedPeer: true, hops: 0 };
  }

  const peer = normaliseIp(input.remoteAddress);
  const trustedPeer = peer !== null && input.trustedProxies.contains(peer);

  if (!trustedPeer) {
    // Either a direct client or an untrusted hop: the socket is the truth.
    return {
      ip: peer,
      source: peer ? 'socket' : 'unresolved',
      trustedPeer: false,
      hops: 0,
    };
  }

  const maxEntries = input.maxEntries ?? 16;
  const maxHops = input.maxHops ?? 1;
  const forwarded = splitForwarded(input.forwardedFor).slice(-maxEntries);
  if (forwarded.length === 0) {
    return { ip: peer, source: 'socket', trustedPeer: true, hops: 0 };
  }

  // Walk right to left (nearest proxy first) and stop at the first untrusted hop.
  let index = forwarded.length - 1;
  let hops = 0;
  while (index >= 0 && hops < maxHops) {
    const candidate = normaliseIp(forwarded[index]);
    if (candidate === null) {
      // Garbage in the chain: stop, and attribute to what we already trust.
      break;
    }
    if (index === 0) {
      return { ip: candidate, source: 'forwarded', trustedPeer: true, hops };
    }
    if (!input.trustedProxies.contains(candidate)) {
      return { ip: candidate, source: 'forwarded', trustedPeer: true, hops };
    }
    index -= 1;
    hops += 1;
  }

  const leftmost = normaliseIp(forwarded[0]);
  return {
    ip: leftmost ?? peer,
    source: leftmost ? 'forwarded' : 'socket',
    trustedPeer: true,
    hops,
  };
}
