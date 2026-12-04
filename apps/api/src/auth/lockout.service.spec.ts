import { LockoutService } from './lockout.service';

describe('per-account lockout with exponential backoff (D-11)', () => {
  const lockout = new LockoutService();
  const now = 1_700_000_000_000;

  it('does not lock before the threshold', () => {
    for (let failures = 1; failures < LockoutService.THRESHOLD; failures += 1) {
      expect(lockout.nextState(failures, now).lockedUntil).toBeNull();
    }
  });

  it('locks for one minute at the fifth failure and doubles after that', () => {
    expect(lockout.nextState(5, now).retryAfterSeconds).toBe(60);
    expect(lockout.nextState(6, now).retryAfterSeconds).toBe(120);
    expect(lockout.nextState(7, now).retryAfterSeconds).toBe(240);
    expect(lockout.nextState(8, now).retryAfterSeconds).toBe(480);
  });

  it('caps the delay at fifteen minutes', () => {
    expect(lockout.nextState(50, now).retryAfterSeconds).toBe(15 * 60);
  });

  it('reports the remaining lock time', () => {
    const lockedUntil = new Date(now + 30_000);
    expect(lockout.isLocked(lockedUntil, now)).toBe(true);
    expect(lockout.retryAfterSeconds(lockedUntil, now)).toBe(30);
    expect(lockout.isLocked(lockedUntil, now + 60_000)).toBe(false);
  });
});
