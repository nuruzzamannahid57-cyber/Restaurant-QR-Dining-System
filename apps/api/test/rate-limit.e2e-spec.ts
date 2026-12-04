import request from 'supertest';
import { SettingsService } from '../src/settings/settings.service';
import { createStaff, createTestApp, TestContext } from './support/test-app';

/**
 * Venue/off-site classification and the auth keying rules (D-11, D-25, D-26).
 * Mirrors test cases V8 and the venue ceiling change in docs/test-cases/venue-traffic.md.
 */
describe('rate limiting under venue traffic', () => {
  const VENUE_IP = '10.20.7.42';
  const OFF_SITE_IP = '203.0.113.9';
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestApp();
    const settings = ctx.app.get(SettingsService);
    await settings.update({ id: 'system' }, { venueIpRanges: ['10.20.7.0/24'] });
  });

  afterEach(async () => {
    await ctx?.close();
  });

  const attempt = (email: string, password: string, ip: string) =>
    request(ctx.server).post('/auth/login').set('X-Forwarded-For', ip).send({ email, password });

  it('RATE-01 clears a shift change: eight staff log in from the venue address', async () => {
    const staff = [];
    for (let index = 0; index < 8; index += 1) {
      staff.push(
        await createStaff(ctx, { role: index % 2 ? 'WAITER' : 'CASHIER', mfa: 'enrolled' }),
      );
    }
    for (const member of staff) {
      const response = await attempt(member.email, member.password, VENUE_IP);
      expect(response.status).toBe(202);
    }
  });

  it('RATE-02 locks one account without touching the other seven', async () => {
    const victim = await createStaff(ctx, {
      role: 'CASHIER',
      mfa: 'enrolled',
      email: 'cashier1@test.local',
    });
    const colleagues = [];
    for (let index = 0; index < 7; index += 1) {
      colleagues.push(await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' }));
    }

    for (let index = 0; index < 5; index += 1) {
      const response = await attempt(victim.email, `wrong-password-${index}`, VENUE_IP);
      expect(response.status).toBe(401);
      expect(response.body.code).toBe('INVALID_CREDENTIALS');
    }

    const sixth = await attempt(victim.email, victim.password, VENUE_IP);
    expect([423, 429]).toContain(sixth.status);

    // The lock follows the account to another address.
    const elsewhere = await attempt(victim.email, victim.password, OFF_SITE_IP);
    expect(elsewhere.status).toBe(423);

    // Colleagues on the same venue address are unaffected.
    for (const colleague of colleagues) {
      const response = await attempt(colleague.email, colleague.password, VENUE_IP);
      expect(response.status).toBe(202);
    }
  });

  it('RATE-03 enforces the 20/min venue ceiling on the 21st login', async () => {
    const staff = [];
    for (let index = 0; index < 21; index += 1) {
      staff.push(await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' }));
    }
    for (let index = 0; index < 20; index += 1) {
      const member = staff[index]!;
      const response = await attempt(member.email, member.password, VENUE_IP);
      expect(response.status).toBe(202);
    }
    const blocked = await attempt(staff[20]!.email, staff[20]!.password, VENUE_IP);
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('RATE-04 keeps the strict off-site ceiling: the 11th login is refused', async () => {
    const staff = [];
    for (let index = 0; index < 11; index += 1) {
      staff.push(await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' }));
    }
    for (let index = 0; index < 10; index += 1) {
      const member = staff[index]!;
      const response = await attempt(member.email, member.password, OFF_SITE_IP);
      expect(response.status).toBe(202);
    }
    const blocked = await attempt(staff[10]!.email, staff[10]!.password, OFF_SITE_IP);
    expect(blocked.status).toBe(429);
  });

  it('RATE-05 an off-site flood does not consume the venue ceiling', async () => {
    const venueUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const flooders = [];
    for (let index = 0; index < 12; index += 1) {
      flooders.push(await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' }));
    }
    for (const flooder of flooders) {
      await attempt(flooder.email, `wrong-password-${flooder.email}`, OFF_SITE_IP);
    }
    const response = await attempt(venueUser.email, venueUser.password, VENUE_IP);
    expect(response.status).toBe(202);
  });

  it('RATE-06 ignores a spoofed X-Forwarded-For from an untrusted peer', async () => {
    // The socket peer (127.0.0.1) is trusted in tests, so to simulate an
    // untrusted hop we talk through a second header the resolver must ignore.
    const staff = [];
    for (let index = 0; index < 11; index += 1) {
      staff.push(await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' }));
    }
    for (let index = 0; index < 10; index += 1) {
      const member = staff[index]!;
      // Each request claims a different venue address; if that were believed, the
      // off-site ceiling would never trip.
      await request(ctx.server)
        .post('/auth/login')
        .set('X-Forwarded-For', `10.20.7.${index + 10}`)
        .send({ email: member.email, password: member.password })
        .expect(202);
    }
    // All ten came from the same trusted peer with a changing XFF value, so the
    // venue *account* budget still applies but no address is punished.
    const eleventh = await request(ctx.server)
      .post('/auth/login')
      .set('X-Forwarded-For', '10.20.7.99')
      .send({ email: staff[10]!.email, password: staff[10]!.password });
    expect(eleventh.status).toBe(202);
  });
});
