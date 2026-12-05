import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../config/config.module';
import { ClientAddress, resolveClientIp } from './client-ip';
import { CidrSet, invalidVenueRanges } from './ip';
import { TrafficClass } from '../common/request-context';

export interface RequestAddressSource {
  readonly socket?: { remoteAddress?: string | null } | null;
  readonly headers: Record<string, string | string[] | undefined>;
  /** Set by `EdgeTrustMiddleware` once an HMAC assertion has been verified. */
  readonly edgeClientIp?: string | null;
}

/**
 * Owns the venue/off-site classification (ADR D-25) and the trusted-proxy hop
 * walk (ADR D-26).
 *
 * The venue CIDR list lives in `RestaurantSettings.venueIpRanges` because it is
 * the restaurant's own network and changes with the restaurant, not with a
 * deploy. It is pushed in here by `SettingsService` at boot and after every
 * audited settings change, so a request never waits on a database read.
 *
 * Trusted proxies are *not* in the database: widening them is a way to spoof
 * addresses, so they can only be changed by someone who can already change the
 * environment (ADR D-26).
 */
@Injectable()
export class TrafficService {
  private venueRanges = new CidrSet([]);
  private trustedProxies: CidrSet;
  private trustedProxyHops: number;

  constructor(private readonly config: AppConfigService) {
    this.trustedProxies = new CidrSet(config.all.trustedProxyCidrs);
    this.trustedProxyHops = config.all.trustedProxyHops;
  }

  /** Called at boot and after an audited settings update. Invalid ranges are dropped. */
  updateVenueRanges(cidrs: readonly string[]): void {
    const valid = cidrs.filter((entry) => invalidVenueRanges([entry]).length === 0);
    this.venueRanges = new CidrSet(valid);
  }

  updateTrustedProxyHops(hops: number): void {
    this.trustedProxyHops = Math.max(0, Math.min(5, Math.trunc(hops)));
  }

  /** True once at least one venue range is configured; false means "everything off-site". */
  get venueConfigured(): boolean {
    return this.venueRanges.size > 0;
  }

  classify(ip: string | null): TrafficClass {
    if (!ip) return 'OFF_SITE';
    return this.venueRanges.contains(ip) ? 'VENUE' : 'OFF_SITE';
  }

  resolve(request: RequestAddressSource): ClientAddress {
    const forwarded = request.headers['x-forwarded-for'] ?? request.headers['x-real-ip'];
    return resolveClientIp({
      remoteAddress: request.socket?.remoteAddress ?? null,
      assertedIp: request.edgeClientIp ?? null,
      forwardedFor: forwarded ?? null,
      trustedProxies: this.trustedProxies,
      maxHops: this.trustedProxyHops,
    });
  }
}
