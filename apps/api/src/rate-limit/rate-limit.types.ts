/**
 * Rate-limit vocabulary (docs/openapi.yaml `x-rate-limit`).
 *
 * `scope` says *what the counter is about*, not where it is applied:
 *  - `ip`            the resolved client address
 *  - `account`       the staff account (id, or submitted email before login)
 *  - `account_ip`    account **and** address — the primary key for auth (D-11)
 *  - `session_ip`    refresh session **and** address
 *  - `user`          authenticated user id
 *  - `table`         dining table (step 4)
 *  - `table_session` guest table session, keyed by the session-token hash (step 6)
 *  - `device_table`  table + first-party device id, used for venue traffic (D-25)
 */
export type RateLimitScope =
  | 'ip'
  | 'account'
  | 'account_ip'
  | 'session_ip'
  | 'session'
  | 'user'
  | 'table'
  | 'table_session'
  | 'device_table';

export interface RateLimitRule {
  readonly scope: RateLimitScope;
  readonly burst: number;
  readonly windowSeconds: number;
}

export interface RateLimitSpec {
  /** Logical name used in logs and response headers, e.g. `auth.login`. */
  readonly name: string;
  /** Always applied, for every traffic class. */
  readonly primary: RateLimitRule;
  /** Extra per-IP ceiling for venue traffic (never blocks the address as such). */
  readonly venue?: RateLimitRule;
  /** Stricter per-IP ceiling for traffic from outside the venue network. */
  readonly offSite?: RateLimitRule;
}

export interface RateLimitOutcome {
  readonly allowed: boolean;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAt: Date;
  readonly retryAfterSeconds: number;
  readonly scope: RateLimitScope;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly outcomes: readonly RateLimitOutcome[];
  /** The first rule that rejected the request, for `Retry-After`. */
  readonly rejected: RateLimitOutcome | null;
}

export const RATE_LIMIT_METADATA = 'qrdining:rate-limit';
