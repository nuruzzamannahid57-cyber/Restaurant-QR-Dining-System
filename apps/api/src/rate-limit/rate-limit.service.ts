import { Inject, Injectable } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AppConfigService } from '../config/config.module';
import { TrafficClass } from '../common/request-context';
import { resolveRateLimitKey, RateLimitIdentity } from './rate-limit.keys';
import { MemoryRateLimitStore, RateLimitStore } from './rate-limit.store';
import {
  RateLimitDecision,
  RateLimitOutcome,
  RateLimitRule,
  RateLimitSpec,
} from './rate-limit.types';

export const RATE_LIMIT_STORE = Symbol('RATE_LIMIT_STORE');

/**
 * Applies a `RateLimitSpec` to an identity.
 *
 * Two independent checks, both must pass:
 *  1. the **primary** rule, keyed by the spec's scope (for auth this is
 *     `account_ip`, so it separates colleagues sharing an address), and
 *  2. the **class ceiling** — a per-IP backstop, strict off-site and looser
 *     in-venue. It exists to stop one address flooding us; it never expresses an
 *     opinion about a single account.
 *
 * Keys are HMACed before they touch the store, so an in-memory counter (or a
 * heap dump) holds no email addresses or IPs.
 */
@Injectable()
export class RateLimitService {
  private readonly keyMac: string;

  constructor(
    @Inject(RATE_LIMIT_STORE) private readonly store: RateLimitStore,
    config: AppConfigService,
  ) {
    this.keyMac = config.all.jwtSecret;
  }

  private hashKey(raw: string): string {
    return createHmac('sha256', this.keyMac).update(`rate-limit:${raw}`).digest('base64url');
  }

  private applyRule(
    name: string,
    rule: RateLimitRule,
    identity: RateLimitIdentity,
    now: number,
  ): RateLimitOutcome {
    const rawKey = resolveRateLimitKey(rule.scope, identity);
    const hit = this.store.hit(
      this.hashKey(`${name}:${rawKey}|${rule.burst}/${rule.windowSeconds}`),
      rule.burst,
      rule.windowSeconds * 1000,
      now,
    );
    return {
      allowed: hit.allowed,
      limit: hit.limit,
      remaining: Math.max(0, hit.limit - hit.count),
      resetAt: new Date(hit.resetAt),
      retryAfterSeconds: Math.max(1, Math.ceil(hit.retryAfterMs / 1000)),
      scope: rule.scope,
    };
  }

  consume(
    spec: RateLimitSpec,
    identity: RateLimitIdentity,
    trafficClass: TrafficClass,
  ): RateLimitDecision {
    const now = Date.now();
    const outcomes: RateLimitOutcome[] = [this.applyRule(spec.name, spec.primary, identity, now)];

    const ceiling = trafficClass === 'VENUE' ? spec.venue : spec.offSite;
    if (ceiling) {
      outcomes.push(this.applyRule(`${spec.name}:ceiling`, ceiling, identity, now));
    }

    const rejected = outcomes.find((outcome) => !outcome.allowed) ?? null;
    return { allowed: rejected === null, outcomes, rejected };
  }

  /** Called by staff tooling after a one-tap unlock (D-08 → "clear lock"). */
  reset(specName: string, identity: RateLimitIdentity, scopes: readonly RateLimitRule[]): void {
    for (const rule of scopes) {
      const rawKey = resolveRateLimitKey(rule.scope, identity);
      this.store.reset(this.hashKey(`${specName}:${rawKey}|${rule.burst}/${rule.windowSeconds}`));
    }
  }

  /** Exposed for ops endpoints and tests. */
  get storeSize(): number {
    return this.store.size;
  }
}

export { MemoryRateLimitStore };
