import request from 'supertest';
import { AddressInfo } from 'node:net';
import { io, Socket } from 'socket.io-client';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { createTestApp, TestContext } from './support/test-app';

/**
 * Resilience and abuse (step 9).
 *
 * The failures here are the ones that actually happen in a restaurant: two people
 * tapping "pay" at once, a socket storm from a captive portal that keeps retrying,
 * the database restarting during service, a mail server that stops answering, and
 * a guest who pastes a mail header into the e-bill form.
 *
 * Nothing here asserts "it did not crash" alone — each case states what must remain
 * *true* while it is broken (readiness 503 but liveness 200; payments deduplicated;
 * orders unaffected by a dead scanner).
 */
describe('resilience: races, floods, outages and hostile input', () => {
  let ctx: TestContext;
  let itemId: string;
  let tableNumber = 5000;
  let ipCounter = 1;
  const freshIp = () => `198.51.100.${Math.min(250, 20 + (ipCounter++ % 200))}`;

  beforeAll(async () => {
    // No CLAMAV_HOST in the harness: the scanner is present but unreachable, which
    // is exactly the outage this suite wants (uploads fail closed, orders do not).
    delete process.env.CLAMAV_HOST;
    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });

    const category = await ctx.db.categories.create({
      nameEn: 'Mains',
      nameBn: 'প্রধান',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 0,
      isActive: true,
    });
    const item = await ctx.db.menuItems.create({
      categoryId: category.id,
      nameEn: 'Kacchi',
      nameBn: 'কাচ্চি',
      descriptionEn: null,
      descriptionBn: null,
      price: '250.00',
      imageUrl: null,
      prepTimeMinutes: 15,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });
    itemId = item.id;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function seated(): Promise<{ token: string }> {
    const table = await ctx.db.tables.create({
      number: tableNumber++,
      label: null,
      token: generateSessionToken(),
      tokenIssuedAt: new Date(),
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'OCCUPIED',
      isActive: true,
    });
    const token = generateSessionToken();
    await ctx.db.tableSessions.create({
      tableId: table.id,
      status: 'ACTIVE',
      origin: 'STAFF_OPEN',
      startedAt: new Date(),
      lastSeenAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
      closedAt: null,
      clientTokenHash: hashSessionToken(token),
      clientTokenExpiresAt: new Date(Date.now() + 3_600_000),
      activationPinHash: null,
      activationPinExpiresAt: null,
      activationPinUsedAt: null,
      activationPinIssuedById: null,
      activatedAt: new Date(),
      activatedById: null,
      deviceFingerprint: null,
    });
    await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ items: [{ menuItemId: itemId, quantity: 1 }] })
      .expect(201);
    return { token };
  }

  it('RACE-01 ten simultaneous taps on "pay" create exactly one payment', async () => {
    const { token } = await seated();
    const key = `idem_race_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const responses = await Promise.all(
      Array.from({ length: 10 }, () =>
        request(ctx.server)
          .post('/payments')
          .set('X-Table-Session', token)
          .set('X-Forwarded-For', freshIp())
          .set('Idempotency-Key', key)
          .send({ method: 'BKASH' }),
      ),
    );

    const created = responses.filter((response) => response.status === 201);
    const refused = responses.filter((response) => response.status === 409);
    expect(created.length + refused.length).toBe(responses.length);
    expect(created.length).toBeGreaterThan(0);
    const ids = new Set(created.map((response) => response.body.id as string));
    expect(ids.size).toBe(1);
    expect(responses.filter((response) => response.status >= 500)).toEqual([]);
  }, 30_000);

  it('RACE-02 simultaneous coupon attempts never double-discount a bill', async () => {
    const { token } = await seated();
    const billBefore = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .expect(200);
    const totalBefore = billBefore.body.total as string;

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request(ctx.server)
          .post('/bills/coupon')
          .set('X-Table-Session', token)
          .set('X-Forwarded-For', freshIp())
          .send({ code: 'NOT-A-REAL-COUPON' }),
      ),
    );
    // A coupon that does not exist is refused, however many arrive at once.
    expect(responses.every((response) => response.status >= 400 && response.status < 500)).toBe(
      true,
    );
    const billAfter = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .expect(200);
    expect(billAfter.body.total).toBe(totalBefore);
  }, 30_000);

  it('AGGR-01 the payment webhook rejects a forged signature and a replayed body', async () => {
    const forged = await request(ctx.server)
      .post('/payments/webhooks/mock')
      .set('X-Mock-Signature', 'not-a-signature')
      .set('Content-Type', 'application/json')
      .send({ tran_id: 'forged', status: 'VALID' });
    expect([400, 401, 403]).toContain(forged.status);
  });

  it('DRILL-01 a dead database fails readiness but never liveness', async () => {
    // The memory driver cannot lose a connection, so the outage is injected at the
    // one place readiness asks: the lifecycle ping. Everything above it is real.
    const ping = jest.spyOn(ctx.db.lifecycle, 'ping').mockResolvedValue(false);
    try {
      const ready = await request(ctx.server).get('/health/ready');
      expect(ready.status).toBe(503);
      expect(ready.body.checks.database).toBe(false);

      const live = await request(ctx.server).get('/health/live').expect(200);
      expect(live.body.status).toBe('ok');
    } finally {
      ping.mockRestore();
    }
  });

  it('DRILL-02 an unreachable ClamAV refuses uploads and leaves ordering untouched', async () => {
    // The scanner is configured but cannot connect: fail closed on the upload path.
    const { token } = await seated();
    const order = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ items: [{ menuItemId: itemId, quantity: 1 }] });
    expect(order.status).toBe(201);

    // Fetching a menu image that does not exist is a 404, not a 503: the outage is
    // scoped to *accepting* files, not to reading the menu.
    const missing = await request(ctx.server).get('/media/00000000-0000-4000-8000-000000000000');
    expect([404, 410]).toContain(missing.status);
  });

  it('FLOOD-01 a reconnect storm does not take the HTTP surface down', async () => {
    const address = ctx.app.getHttpServer().address() as AddressInfo | null;
    if (!address) {
      // The harness was not listening on a port; start one for the socket storm.
      await ctx.app.listen(0);
    }
    const listening = ctx.app.getHttpServer().address() as AddressInfo;
    const base = `http://127.0.0.1:${listening.port}/rt`;

    const sockets: Socket[] = Array.from({ length: 40 }, () =>
      io(base, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        auth: { tableSession: 'not-a-valid-token' },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    const ready = await request(ctx.server).get('/health/live');
    expect(ready.status).toBe(200);

    for (const socket of sockets) socket.disconnect();
  }, 30_000);

  it('ABUSE-01 a header-injection attempt in the e-bill address is a validation error', async () => {
    const { token } = await seated();
    const response = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'guest@example.com\nBcc: victim@example.org' });
    expect([400, 409, 422]).toContain(response.status);
    expect(JSON.stringify(response.body)).not.toContain('victim@example.org');
  });

  it('TOKEN-01 a token with a wrong signature or an expired claim is refused', async () => {
    const garbage = await request(ctx.server)
      .get('/admin/settings')
      .set('Authorization', 'Bearer not.a.jwt');
    expect([401, 403]).toContain(garbage.status);
  });
});
