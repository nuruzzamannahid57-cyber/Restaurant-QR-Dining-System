import { Injectable } from '@nestjs/common';

export interface LockoutState {
  readonly lockedUntil: Date | null;
  readonly retryAfterSeconds: number;
}

/**
 * Per-account lockout with exponential backoff (D-11).
 *
 * This is the control that actually stops password guessing: it follows the
 * account, not the address, so rotating IPs buys an attacker nothing. The delay
 * is short enough to be survivable for a waiter who fat-fingers a password and
 * long enough to make online guessing pointless.
 *
 *   1–4 failures → no lock
 *   5th          → 1 minute
 *   6th          → 2 minutes, doubling per failure, capped at 15 minutes
 */
@Injectable()
export class LockoutService {
  static readonly THRESHOLD = 5;
  static readonly BASE_DELAY_SECONDS = 60;
  static readonly MAX_DELAY_SECONDS = 15 * 60;

  delayFor(failedCount: number): number {
    if (failedCount < LockoutService.THRESHOLD) return 0;
    const exponent = failedCount - LockoutService.THRESHOLD;
    return Math.min(
      LockoutService.BASE_DELAY_SECONDS * 2 ** exponent,
      LockoutService.MAX_DELAY_SECONDS,
    );
  }

  /** State after the *next* failure would be recorded. */
  nextState(failedCount: number, now = Date.now()): LockoutState {
    const delay = this.delayFor(failedCount);
    if (delay === 0) return { lockedUntil: null, retryAfterSeconds: 0 };
    return { lockedUntil: new Date(now + delay * 1000), retryAfterSeconds: delay };
  }

  isLocked(lockedUntil: Date | null, now = Date.now()): boolean {
    return lockedUntil !== null && lockedUntil.getTime() > now;
  }

  retryAfterSeconds(lockedUntil: Date | null, now = Date.now()): number {
    if (!lockedUntil) return 0;
    return Math.max(0, Math.ceil((lockedUntil.getTime() - now) / 1000));
  }
}
