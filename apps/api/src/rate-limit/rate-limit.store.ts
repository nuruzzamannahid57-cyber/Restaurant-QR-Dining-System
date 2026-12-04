export interface RateLimitHit {
  readonly allowed: boolean;
  readonly count: number;
  readonly limit: number;
  readonly resetAt: number;
  readonly retryAfterMs: number;
}

/**
 * Counter store. Sliding-window log: keep the timestamps inside the window
 * (bounded by `limit`, because once at the limit we stop recording) and answer
 * from that.
 *
 * Why in-process: the documented deployment is a single API container behind the
 * platform's proxy, and an auth limit only needs to be right for the instance
 * that is serving the login. If the API is scaled horizontally, implement this
 * interface over Redis — it is three methods — and the rest of the system is
 * unchanged. This trade-off is recorded in docs/dependencies.md and
 * docs/security.md §5 (A07).
 */
export interface RateLimitStore {
  hit(key: string, limit: number, windowMs: number, now?: number): RateLimitHit;
  reset(key: string): void;
  sweep(now?: number): void;
  readonly size: number;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { timestamps: number[]; resetAt: number }>();

  hit(key: string, limit: number, windowMs: number, now = Date.now()): RateLimitHit {
    const windowStart = now - windowMs;
    const bucket = this.buckets.get(key) ?? { timestamps: [], resetAt: now + windowMs };
    let timestamps = bucket.timestamps.filter((stamp) => stamp > windowStart);

    if (timestamps.length >= limit) {
      const oldest = timestamps[0] as number;
      const retryAfterMs = Math.max(0, oldest + windowMs - now);
      this.buckets.set(key, { timestamps, resetAt: oldest + windowMs });
      return {
        allowed: false,
        count: timestamps.length,
        limit,
        resetAt: oldest + windowMs,
        retryAfterMs,
      };
    }

    timestamps = [...timestamps, now];
    // Keep the array bounded even if the limit is later lowered.
    if (timestamps.length > limit) timestamps = timestamps.slice(-limit);
    const resetAt = (timestamps[0] as number) + windowMs;
    this.buckets.set(key, { timestamps, resetAt });
    return {
      allowed: true,
      count: timestamps.length,
      limit,
      resetAt,
      retryAfterMs: 0,
    };
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  sweep(now = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }

  get size(): number {
    return this.buckets.size;
  }
}

/**
 * Small TTL key/value store, used for short-lived auth state that must not live
 * in the database: MFA challenge attempt counters and CSRF-issued nonces.
 * A process restart drops in-flight challenges — the user simply re-enters their
 * password, which is cheaper than another table to maintain.
 */
export interface TtlStore {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T, ttlMs: number): void;
  increment(key: string, ttlMs: number): number;
  delete(key: string): void;
  sweep(now?: number): void;
}

export class MemoryTtlStore implements TtlStore {
  private readonly entries = new Map<string, { value: unknown; expiresAt: number }>();

  get<T>(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  increment(key: string, ttlMs: number): number {
    const current = this.get<number>(key) ?? 0;
    const next = current + 1;
    const existing = this.entries.get(key);
    const expiresAt = existing?.expiresAt ?? Date.now() + ttlMs;
    this.entries.set(key, { value: next, expiresAt });
    return next;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  sweep(now = Date.now()): void {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(key);
    }
  }
}
