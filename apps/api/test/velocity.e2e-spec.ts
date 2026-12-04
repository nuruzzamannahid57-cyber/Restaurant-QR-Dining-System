import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { PAYMENT_GATEWAY, PaymentGatewayPort } from '../src/payments/gateway.port';
import { TrafficService } from '../src/traffic/traffic.service';
import { createStaff, createTestApp, TestContext } from './support/test-app';

/**
 * Payment velocity by traffic class (D-38).
 *
 * The old rule keyed on the client address and counted every attempt, which meant
 * that forty guests on one venue IP looked exactly like forty card attempts. These
 * two tests are the ones that decide whether the new rule is believable:
 *
 *  * `VL-02` — forty tables, one venue address, forty completed payments, inside the
 *    hour. Nothing is blocked; the room-level ceiling raises an alert instead.
 *  * `VL-03` — one device with repeated *failed* attempts is blocked, and a second
 *    device at the same address and the same table number is untouched.
 */
const SECRET = 'c4d8b2e6a0917f35d2b8e5c1a7f4d609b3e8c2d5f7a1b4c9';

describe('payment velocity: venue traffic is not card testing (VL-02, VL-03)', () => {
  let ctx: TestContext;
  let itemId: string;
  let tableNumber = 4000;
  const venueIp = '10.20.5.10';
  // The HTTP rate limiter sits in front of the controllers; every request in this
  // suite needs its own address or the limiter answers before the logic does.
  let ipCounter = 1;
  const freshIp = () => `198.51.100.${Math.min(250, 10 + (ipCounter++ % 240))}`;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    process.env.MOCK_GATEWAY_SECRET = SECRET;
    process.env.PAYMENT_GATEWAY = 'mock';
    // Off-site stays strict (the VL-01 suite proves that path); these knobs are the
    // venue model: three failures per device, a ceiling of thirty attempts for the
    // room, and an alert after three failures anywhere in it.
    process.env.PAYMENT_VELOCITY_WINDOW_MINUTES = '60';
    process.env.PAYMENT_VELOCITY_MAX_ATTEMPTS = '3';
    process.env.PAYMENT_VENUE_DEVICE_FAILURES = '3';
    process.env.PAYMENT_VENUE_CEILING_ATTEMPTS = '30';
    process.env.PAYMENT_VENUE_FAILURE_ALERT = '3';

    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });
    // The venue network, as the settings screen would have set it at boot.
    ctx.app.get(TrafficService).updateVenueRanges(['10.20.0.0/16']);

    const category = await ctx.db.categories.create({
      nameEn: 'Rice',
      nameBn: 'ভাত',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 0,
      isActive: true,
    });
    const item = await ctx.db.menuItems.create({
      categoryId: category.id,
      nameEn: 'Plain Rice',
      nameBn: 'সাদা ভাত',
      descriptionEn: null,
      descriptionBn: null,
      price: '250.00',
      imageUrl: null,
      prepTimeMinutes: 5,
      station: 'MAIN',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });
    itemId = item.id;

    // A staff account exists in every other suite; nothing here needs one, but the
    // audit chain is exercised, so create it to keep the model honest about roles.
    await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
  });

  afterAll(async () => {
    await ctx.close();
    process.env = previousEnv;
  });

  async function seatedBill(): Promise<{ token: string; billId: string }> {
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
    const bill = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .expect(200);
    return { token, billId: bill.body.id as string };
  }

  async function payInFull(token: string, deviceId?: string): Promise<number> {
    const start = request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', venueIp)
      .set(
        'Idempotency-Key',
        `idem_v_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
      );
    if (deviceId) start.set('X-Device-Id', deviceId);
    const started = await start.send({ method: 'BKASH' });
    if (started.status !== 201) return started.status;

    const reference = (await ctx.db.payments.byId(started.body.id as string))
      ?.gatewayReference as string;
    const returned = await request(ctx.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', venueIp);
    return returned.status === 200 ? 201 : returned.status;
  }

  it('VL-02 forty tables behind one venue address all complete a payment', async () => {
    const statuses: number[] = [];
    const bills: string[] = [];
    for (let index = 0; index < 40; index += 1) {
      const { token, billId } = await seatedBill();
      bills.push(billId);
      statuses.push(await payInFull(token));
    }

    // The whole room paid: the venue ceiling (30) was crossed, and nobody blocked.
    expect(statuses.every((status) => status === 201)).toBe(true);
    for (const billId of bills) {
      expect((await ctx.db.bills.byId(billId))?.status).toBe('PAID');
    }

    const alerts = await ctx.db.audit.list({ action: 'payment.velocity_alert', limit: 10 });
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.some((row) => JSON.stringify(row.metadata).includes('VENUE_CEILING'))).toBe(true);
  });

  it('VL-03 a device with repeated failed attempts is blocked on its own', async () => {
    const gateway = ctx.app.get<PaymentGatewayPort>(PAYMENT_GATEWAY);
    const evilDevice = 'device-evil-0001';
    const failures: number[] = [];

    for (let index = 0; index < 3; index += 1) {
      const { token } = await seatedBill();
      const started = await request(ctx.server)
        .post('/payments')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', venueIp)
        .set('X-Device-Id', evilDevice)
        .set('Idempotency-Key', `idem_fail_${index}_${Date.now().toString(36)}`)
        .send({ method: 'CARD' })
        .expect(201);

      const payment = await ctx.db.payments.byId(started.body.id as string);
      const reference = payment?.gatewayReference as string;
      // The gateway reports a decline: this is the card-testing signal.
      (
        gateway as unknown as {
          setTransaction: (ref: string, value: Record<string, unknown>) => void;
        }
      ).setTransaction(reference, {
        transactionId: `mock_${reference}`,
        amount: payment?.amount,
        currency: 'BDT',
        status: 'FAILED',
        method: 'MOCK',
        raw: { reference },
      });
      await request(ctx.server)
        .get(`/payments/returns/mock?tran_id=${reference}`)
        .set('X-Forwarded-For', venueIp)
        .expect(200);
      failures.push(
        (await ctx.db.payments.byId(started.body.id as string))?.status === 'FAILED' ? 1 : 0,
      );
    }
    expect(failures).toEqual([1, 1, 1]);

    // The same device is now refused, before another gateway request is made.
    const blocked = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', (await seatedBill()).token)
      .set('X-Forwarded-For', venueIp)
      .set('X-Device-Id', evilDevice)
      .set('Idempotency-Key', `idem_blocked_${Date.now().toString(36)}`)
      .send({ method: 'CARD' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('PAYMENT_LIMIT_EXCEEDED');

    // A different device, same venue address, same hour: untouched.
    const healthy = await payInFull((await seatedBill()).token, 'device-good-0001');
    expect(healthy).toBe(201);
  });
});
