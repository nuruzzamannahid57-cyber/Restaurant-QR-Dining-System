import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { SESSION_TOKEN_HEADER } from '../src/floor/floor.constants';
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
 * The cashier's table-first bill lookup.
 *
 * The console works from the floor ("table 4 has asked for the bill"), so the till
 * needs the bill by table, with the payments attached — otherwise a cash payment
 * can never be confirmed, because the payment id is only known to the guest.
 */
describe('staff: reading a table’s bill', () => {
  let ctx: TestContext;
  let cashierUser: StaffFixture;
  let cashier: Session;
  let cashStepUp: string;
  let waiterUser: StaffFixture;
  let waiter: Session;
  let itemId: string;
  let tableNumber = 2500;

  async function seatedTable(): Promise<{ tableId: string; token: string; sessionId: string }> {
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
    const session = await ctx.db.tableSessions.create({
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
      .set(SESSION_TOKEN_HEADER, token)
      .send({ items: [{ menuItemId: itemId, quantity: 2 }] })
      .expect(201);
    return { tableId: table.id, token, sessionId: session.id };
  }

  beforeAll(async () => {
    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });
    cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    cashier = await login(ctx, cashierUser);
    cashStepUp = await stepUp(ctx, cashierUser, cashier, 'CASH_CONFIRM');
    waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    waiter = await login(ctx, waiterUser);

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
      nameEn: 'Kacchi Biryani',
      nameBn: 'কাচ্চি',
      descriptionEn: null,
      descriptionBn: null,
      price: '800.00',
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
  });

  it('SBILL-01 the cashier reads the bill by table, and confirms a cash payment from it', async () => {
    const { tableId, token } = await seatedTable();
    const cash = await request(ctx.server)
      .post('/payments')
      .set(SESSION_TOKEN_HEADER, token)
      .set('Idempotency-Key', `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`)
      .send({ method: 'CASH' })
      .expect(201);

    const view = await request(ctx.server)
      .get(`/staff/tables/${tableId}/bill`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .expect(200);

    expect(view.body.bill).toMatchObject({ total: '1600.00', status: expect.any(String) });
    expect(view.body.bill.lines[0]).toMatchObject({ quantity: 2 });
    expect(view.body.payments[0]).toMatchObject({ id: cash.body.id, method: 'CASH' });

    await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashStepUp)
      .expect(200);
  });

  it('SBILL-02 a waiter cannot read bills, and an empty table has nothing to read', async () => {
    const { tableId } = await seatedTable();
    const forbidden = await request(ctx.server)
      .get(`/staff/tables/${tableId}/bill`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(403);
    expect(forbidden.body.code).toBe('FORBIDDEN');

    const free = await ctx.db.tables.create({
      number: tableNumber++,
      label: null,
      token: generateSessionToken(),
      tokenIssuedAt: new Date(),
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'FREE',
      isActive: true,
    });
    const empty = await request(ctx.server)
      .get(`/staff/tables/${free.id}/bill`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .expect(401);
    expect(empty.body.code).toBe('SESSION_INVALID');
  });
});
