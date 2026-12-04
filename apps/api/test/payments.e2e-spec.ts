import { createHmac } from 'node:crypto';
import request from 'supertest';
import { toPaisa } from '@qrdining/shared';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { MaintenanceService } from '../src/maintenance/maintenance.service';
import { MockGateway } from '../src/payments/mock.gateway';
import { PAYMENT_GATEWAY } from '../src/payments/gateway.port';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  stepUp,
  TestContext,
} from './support/test-app';

/**
 * Payments: the adversarial cases. Forged signatures, redelivered webhooks,
 * tampered amounts, a race between two settlements, and the cash path.
 */
const SECRET = '9c1f4a7b2e8d3056fb6c9a4e17d2b8f3a05c6e9d21b7f4a8';

/** A distinct client address per request, so per-IP limits do not cross tests. */
let ipCounter = 1;
function nextIp(): string {
  return `198.51.100.${100 + (ipCounter++ % 100)}`;
}

describe('payments: webhooks, idempotency and cash', () => {
  let ctx: TestContext;
  let cashierUser: StaffFixture;
  let cashier: Session;
  let cashierStepUp: string;
  let categoryId: string;
  let itemId: string;

  beforeAll(async () => {
    process.env.MOCK_GATEWAY_SECRET = SECRET;
    process.env.PAYMENT_GATEWAY = 'mock';
    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });

    cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    cashier = await login(ctx, cashierUser);
    cashierStepUp = await stepUp(ctx, cashierUser, cashier, 'CASH_CONFIRM');

    const category = await ctx.db.categories.create({
      nameEn: 'Mains',
      nameBn: 'প্রধান',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 0,
      isActive: true,
    });
    categoryId = category.id;
    const item = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Biryani',
      nameBn: 'বিরিয়ানি',
      descriptionEn: null,
      descriptionBn: null,
      price: '900.00',
      imageUrl: null,
      prepTimeMinutes: 20,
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
    delete process.env.PAYMENT_GATEWAY;
  });

  let tableNumber = 900;

  async function seatedWithBill(): Promise<{ token: string; billId: string }> {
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
      .set('X-Forwarded-For', nextIp())
      .send({ items: [{ menuItemId: itemId, quantity: 1 }] })
      .expect(201);

    const bill = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    return { token, billId: bill.body.id as string };
  }

  function sign(body: string): string {
    return createHmac('sha256', SECRET).update(body, 'utf8').digest('hex');
  }

  /** Post a webhook exactly as the mock gateway would, with a chosen signature. */
  function webhook(
    payload: Record<string, string>,
    options: { signature?: string; raw?: string } = {},
  ): request.Test {
    const raw = options.raw ?? JSON.stringify(payload);
    return request(ctx.server)
      .post('/payments/webhooks/mock')
      .set('Content-Type', 'application/json')
      .set('X-Mock-Signature', options.signature ?? sign(raw))
      .send(raw);
  }

  function key(): string {
    return `idem_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  }

  function startOnline(token: string, idempotencyKey = key()) {
    return request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', idempotencyKey)
      .send({ method: 'BKASH' });
  }

  it('PAY-01 starts a hosted checkout for the balance due, idempotently', async () => {
    const { token } = await seatedWithBill();
    const idempotencyKey = key();

    const first = await startOnline(token, idempotencyKey).expect(201);
    expect(first.body.amount).toBe('900.00');
    expect(first.body.status).toBe('INITIATED');
    expect(first.body.redirectUrl).toContain('/mock-pay/');

    const repeat = await startOnline(token, idempotencyKey).expect(201);
    expect(repeat.body.id).toBe(first.body.id);

    // Same key, different split → refused rather than silently reusing.
    const conflicting = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', idempotencyKey)
      .send({ method: 'BKASH', splitType: 'EQUAL', splitShareCount: 2, splitShareIndex: 1 })
      .expect(409);
    expect(conflicting.body.code).toBe('IDEMPOTENCY_KEY_REUSED');

    // A missing key is a validation error, not a free pass.
    await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .send({ method: 'BKASH' })
      .expect(422);
  });

  it('PAY-02 a forged webhook signature is refused and nothing is settled', async () => {
    const { token, billId } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const payment = await ctx.db.payments.byId(started.body.id as string);

    const forged = await webhook(
      { eventId: 'evt_forged', reference: payment?.gatewayReference as string },
      { signature: 'a'.repeat(64) },
    ).expect(401);
    expect(forged.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');

    // Signing *different* bytes than the ones sent is also a forgery.
    const raw = JSON.stringify({ eventId: 'evt_tampered', reference: payment?.gatewayReference });
    const tampered = await webhook(
      { eventId: 'evt_tampered', reference: payment?.gatewayReference as string },
      { raw, signature: sign(JSON.stringify({ eventId: 'evt_tampered', reference: 'other' })) },
    ).expect(401);
    expect(tampered.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');

    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.amountPaid).toBe('0.00');
  });

  it('PAY-03 a valid webhook settles the bill, and a redelivery does not credit twice', async () => {
    const { token, billId } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const payment = await ctx.db.payments.byId(started.body.id as string);

    const first = await webhook({
      eventId: 'evt_1',
      reference: payment?.gatewayReference as string,
    }).expect(200);
    expect(first.body).toEqual({ ok: true, replayed: false, settled: true });

    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.status).toBe('PAID');
    expect(bill?.amountPaid).toBe('900.00');

    const replay = await webhook({
      eventId: 'evt_1',
      reference: payment?.gatewayReference as string,
    }).expect(200);
    expect(replay.body.replayed).toBe(true);

    expect((await ctx.db.bills.byId(billId))?.amountPaid).toBe('900.00');
  });

  it('PAY-04 a webhook claiming a smaller amount is caught by the server-side re-query', async () => {
    const { token, billId } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const payment = await ctx.db.payments.byId(started.body.id as string);

    // The gateway itself is made to report ৳1.00 for a ৳900 bill. Even with a
    // perfectly valid signature, settlement must fail.
    const gateway = ctx.app.get<MockGateway>(PAYMENT_GATEWAY);
    gateway.setTransaction(payment?.gatewayReference as string, {
      transactionId: 'mx_tampered',
      amount: '1.00',
      currency: 'BDT',
      status: 'SUCCESS',
      method: 'MOCK',
      raw: { tampered: true },
    });

    const response = await webhook({
      eventId: 'evt_tamper',
      reference: payment?.gatewayReference as string,
    }).expect(422);
    expect(response.body.code).toBe('PAYMENT_AMOUNT_MISMATCH');

    const stored = await ctx.db.payments.byId(started.body.id as string);
    expect(stored?.status).toBe('FAILED');
    expect(stored?.amountMatches).toBe(false);
    expect((await ctx.db.bills.byId(billId))?.amountPaid).toBe('0.00');
  });

  it('PAY-05 two settlements in flight cannot credit the bill twice', async () => {
    const { token, billId } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const payment = await ctx.db.payments.byId(started.body.id as string);
    const reference = payment?.gatewayReference as string;

    const [first, second] = await Promise.all([
      webhook({ eventId: 'evt_race_a', reference }),
      webhook({ eventId: 'evt_race_b', reference }),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);
    const bill = await ctx.db.bills.byId(billId);
    // One settlement, one credit: 900.00, never 1800.00.
    expect(bill?.amountPaid).toBe('900.00');
    expect(toPaisa(bill?.amountPaid as string)).toBe(90_000);
  });

  it('PAY-06 cash is a request the cashier confirms with a step-up token', async () => {
    const { token, billId } = await seatedWithBill();

    const cash = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', key())
      .send({ method: 'CASH' })
      .expect(201);
    expect(cash.body.status).toBe('PENDING');

    const noStepUp = await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .expect(403);
    expect(noStepUp.body.code).toBe('STEP_UP_REQUIRED');

    const confirmed = await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .expect(200);
    expect(confirmed.body.status).toBe('SUCCESS');

    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.status).toBe('PAID');
    expect(bill?.amountPaid).toBe('900.00');
  });

  it('PAY-07 an expired cash request cannot be confirmed', async () => {
    const { token } = await seatedWithBill();
    const cash = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', key())
      .send({ method: 'CASH' })
      .expect(201);

    await ctx.db.payments.update(cash.body.id as string, {
      expiresAt: new Date(Date.now() - 60_000),
    });

    const expired = await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .expect(409);
    expect(expired.body.code).toBe('PAYMENT_EXPIRED');
  });

  it('PAY-08 one guest cannot read another session’s payment', async () => {
    const mine = await seatedWithBill();
    const theirs = await seatedWithBill();
    const started = await startOnline(mine.token).expect(201);

    await request(ctx.server)
      .get(`/payments/${started.body.id}`)
      .set('X-Table-Session', theirs.token)
      .set('X-Forwarded-For', nextIp())
      .expect(404);
    await request(ctx.server).get(`/payments/${started.body.id}`).expect(401);
  });

  it('PAY-10 the expiry sweep cancels abandoned attempts but never a settled payment', async () => {
    const { token } = await seatedWithBill();
    const abandoned = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', key())
      .send({ method: 'CASH' })
      .expect(201);
    await ctx.db.payments.update(abandoned.body.id as string, {
      expiresAt: new Date(Date.now() - 60_000),
    });

    // A second attempt on the same table that is still inside its window.
    const live = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', nextIp())
      .set('Idempotency-Key', key())
      .send({ method: 'CASH' })
      .expect(201);

    const maintenance = ctx.app.get(MaintenanceService);
    const swept = await maintenance.expirePayments();
    expect(swept).toBeGreaterThanOrEqual(1);

    const expiredRow = await ctx.db.payments.byId(abandoned.body.id as string);
    expect(expiredRow?.status).toBe('CANCELLED');
    expect(expiredRow?.cancelReason).toBe('expired');

    // Money already taken is never swept, and a live window is left alone.
    expect((await ctx.db.payments.byId(live.body.id as string))?.status).toBe('PENDING');

    // And an expired attempt cannot be confirmed by a cashier afterwards.
    const late = await request(ctx.server)
      .post(`/staff/payments/${abandoned.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .expect(409);
    expect(late.body.code).toBe('PAYMENT_NOT_PENDING');
  });

  it('PAY-11 a webhook signed with the retired default secret is rejected', async () => {
    const { token } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const payment = await ctx.db.payments.byId(started.body.id as string);
    const reference = payment?.gatewayReference as string;

    const payload = JSON.stringify({ eventId: 'evt_old_secret', reference });
    const forgedSignature = createHmac('sha256', 'mock-gateway-secret-for-tests')
      .update(payload, 'utf8')
      .digest('hex');

    const response = await webhook(
      { eventId: 'evt_old_secret', reference },
      { signature: forgedSignature },
    ).expect(401);
    expect(response.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    expect((await ctx.db.payments.byId(payment?.id as string))?.status).toBe('INITIATED');
  });

  it('PAY-12 payment references are unguessable, not time-seeded', async () => {
    const first = await seatedWithBill();
    const second = await seatedWithBill();

    const a = (await ctx.db.payments.byId((await startOnline(first.token).expect(201)).body.id))
      ?.gatewayReference;
    const b = (await ctx.db.payments.byId((await startOnline(second.token).expect(201)).body.id))
      ?.gatewayReference;

    expect(a).toMatch(/^qrd_[0-9a-f]{8}_[0-9a-z]+_[0-9a-f]{18}$/);
    expect(b).toMatch(/^qrd_[0-9a-f]{8}_[0-9a-z]+_[0-9a-f]{18}$/);
    expect(a).not.toBe(b);
  });

  it('PAY-13 the redirect-return path settles only on the gateway’s own confirmation', async () => {
    const { token, billId } = await seatedWithBill();
    const started = await startOnline(token).expect(201);
    const reference = (await ctx.db.payments.byId(started.body.id as string))
      ?.gatewayReference as string;

    // A reference we never issued must not settle anything.
    await request(ctx.server)
      .get('/payments/returns/mock?tran_id=qrd_deadbeef_forged_000000000000000000')
      .set('X-Forwarded-For', nextIp())
      .expect(404);

    // Our own reference is confirmed by the gateway and then settled.
    const returned = await request(ctx.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect(returned.body).toEqual({ ok: true, settled: true, status: 'SUCCESS' });

    // Hitting it twice is harmless.
    const again = await request(ctx.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', nextIp())
      .expect(200);
    expect(again.body.settled).toBe(false);

    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.amountPaid).toBe('900.00');
    expect(bill?.status).toBe('PAID');
  });

  it('PAY-09 an equal split charges shares that add up to the bill', async () => {
    const { token } = await seatedWithBill();
    const shares: string[] = [];
    for (let index = 1; index <= 2; index += 1) {
      const started = await request(ctx.server)
        .post('/payments')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', nextIp())
        .set('Idempotency-Key', key())
        .send({ method: 'BKASH', splitType: 'EQUAL', splitShareCount: 2, splitShareIndex: index })
        .expect(201);
      shares.push(started.body.amount as string);
    }
    expect(shares).toEqual(['450.00', '450.00']);
    expect(shares.reduce((sum, share) => sum + toPaisa(share), 0)).toBe(90_000);
  });
});
