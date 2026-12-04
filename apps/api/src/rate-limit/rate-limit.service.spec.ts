import { AppConfigService } from '../config/config.module';
import { loadConfig } from '../config/env.schema';
import { MemoryRateLimitStore } from './rate-limit.store';
import { resolveRateLimitKey } from './rate-limit.keys';
import { RateLimitService } from './rate-limit.service';
import { RateLimitSpec } from './rate-limit.types';

/** The limits documented for POST /auth/login (openapi.yaml, D-11). */
const loginSpec: RateLimitSpec = {
  name: 'auth.login',
  primary: { scope: 'account_ip', burst: 5, windowSeconds: 300 },
  offSite: { scope: 'ip', burst: 10, windowSeconds: 300 },
  venue: { scope: 'ip', burst: 20, windowSeconds: 60 },
};

function service(): { limiter: RateLimitService; store: MemoryRateLimitStore } {
  const store = new MemoryRateLimitStore();
  // Configuration is validated as a whole, payments included; this suite only
  // cares about the limiter, so it supplies a valid mock-gateway environment.
  const config = new AppConfigService(
    loadConfig({
      ...process.env,
      PAYMENT_GATEWAY: 'mock',
      MOCK_GATEWAY_SECRET:
        process.env.MOCK_GATEWAY_SECRET ?? '4f8b2c9d1e6a7b30c5d9e2f7a1b4c806d3e7f2a9b5c1d8e4',
    }),
  );
  return { limiter: new RateLimitService(store, config), store };
}

describe('rate-limit keying (D-11, D-25)', () => {
  it('keys account+IP pairs separately', () => {
    expect(resolveRateLimitKey('account_ip', { ip: '10.20.7.42', account: 'a@x.test' })).not.toBe(
      resolveRateLimitKey('account_ip', { ip: '10.20.7.42', account: 'b@x.test' }),
    );
    expect(resolveRateLimitKey('account_ip', { ip: '10.20.7.42', account: 'a@x.test' })).not.toBe(
      resolveRateLimitKey('account_ip', { ip: '10.20.7.43', account: 'a@x.test' }),
    );
  });

  it('one account exhausting its budget does not throttle a colleague on the same address', () => {
    const { limiter } = service();
    const attacker = { ip: '10.20.7.42', account: 'cashier1@test.local' };
    for (let index = 0; index < 5; index += 1) {
      expect(limiter.consume(loginSpec, attacker, 'VENUE').allowed).toBe(true);
    }
    expect(limiter.consume(loginSpec, attacker, 'VENUE').allowed).toBe(false);

    const colleague = { ip: '10.20.7.42', account: 'waiter1@test.local' };
    expect(limiter.consume(loginSpec, colleague, 'VENUE').allowed).toBe(true);
  });

  it('counts the venue ceiling per address, not per account', () => {
    const { limiter } = service();
    const ip = '10.20.7.42';
    for (let index = 0; index < 20; index += 1) {
      expect(
        limiter.consume(loginSpec, { ip, account: `staff${index}@test.local` }, 'VENUE').allowed,
      ).toBe(true);
    }
    // 21st login from the same venue address in the same minute hits the ceiling.
    const blocked = limiter.consume(loginSpec, { ip, account: 'late@test.local' }, 'VENUE');
    expect(blocked.allowed).toBe(false);
    expect(blocked.rejected?.scope).toBe('ip');
    expect(blocked.rejected?.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('applies the stricter off-site ceiling to the same traffic', () => {
    const { limiter } = service();
    const ip = '203.0.113.9';
    for (let index = 0; index < 10; index += 1) {
      expect(
        limiter.consume(loginSpec, { ip, account: `x${index}@test.local` }, 'OFF_SITE').allowed,
      ).toBe(true);
    }
    expect(limiter.consume(loginSpec, { ip, account: 'y@test.local' }, 'OFF_SITE').allowed).toBe(
      false,
    );
  });

  it('does not let an off-site flood consume the venue budget (separate keys, separate class)', () => {
    const { limiter } = service();
    for (let index = 0; index < 11; index += 1) {
      limiter.consume(
        loginSpec,
        { ip: '203.0.113.9', account: `y${index}@test.local` },
        'OFF_SITE',
      );
    }
    // Same venue address, unrelated to the flood.
    expect(
      limiter.consume(loginSpec, { ip: '10.20.7.42', account: 'chef@test.local' }, 'VENUE').allowed,
    ).toBe(true);
  });

  it('keys device+table for venue-scoped guest limits', () => {
    const spec: RateLimitSpec = {
      name: 'guest.seating_request',
      primary: { scope: 'device_table', burst: 1, windowSeconds: 120 },
      offSite: { scope: 'ip', burst: 5, windowSeconds: 600 },
    };
    const { limiter } = service();
    const deviceA = { ip: '10.20.7.42', deviceId: 'device-aaaa', tableId: 't8' };
    const deviceB = { ip: '10.20.7.42', deviceId: 'device-bbbb', tableId: 't8' };
    expect(limiter.consume(spec, deviceA, 'VENUE').allowed).toBe(true);
    expect(limiter.consume(spec, deviceA, 'VENUE').allowed).toBe(false);
    // The neighbour at the next table, on the same WiFi, is unaffected.
    expect(limiter.consume(spec, { ...deviceB, tableId: 't9' }, 'VENUE').allowed).toBe(true);
  });

  it('never stores raw addresses or emails in the counter keys', () => {
    const { limiter, store } = service();
    const probe = ['storeKeys', 'buckets'] as const;
    void probe;
    limiter.consume(loginSpec, { ip: '10.20.7.42', account: 'person@test.local' }, 'VENUE');
    const buckets = (store as unknown as { buckets: Map<string, unknown> }).buckets;
    const keys = [...buckets.keys()];
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).not.toContain('10.20.7.42');
      expect(key).not.toContain('person@test.local');
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/); // HMAC-SHA256 in base64url
    }
  });

  it('can reset a limit after a staff unlock', () => {
    const { limiter } = service();
    const identity = { ip: '10.20.7.42', account: 'waiter@test.local' };
    for (let index = 0; index < 5; index += 1) limiter.consume(loginSpec, identity, 'VENUE');
    expect(limiter.consume(loginSpec, identity, 'VENUE').allowed).toBe(false);
    limiter.reset('auth.login', identity, [loginSpec.primary]);
    expect(limiter.consume(loginSpec, identity, 'VENUE').allowed).toBe(true);
  });
});
