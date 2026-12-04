import request from 'supertest';
import { fromPaisa, toPaisa } from '@qrdining/shared';
import { computeBill, splitEqually } from '../src/billing/bill.math';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  stepUp,
  TestContext,
} from './support/test-app';

/** Bills: totals in paisa, splits that sum exactly, discounts with dual control. */
describe('billing: totals, splits and discounts', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let adminStepUp: string;
  let categoryId: string;

  beforeAll(async () => {
    ctx = await createTestApp({
      vatPercent: '5.00',
      serviceChargePercent: '10.00',
      dualControlRefundThreshold: '100.00',
    });
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
    adminStepUp = await stepUp(ctx, adminUser, admin, 'DISCOUNT');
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
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('BIL-01 computes VAT on subtotal + service charge, in paisa', () => {
    const totals = computeBill({
      subtotal: '400.00',
      vatPercent: '5.00',
      serviceChargePercent: '10.00',
    });
    expect(totals.serviceChargeAmount).toBe('40.00');
    expect(totals.vatAmount).toBe('22.00'); // 5% of 440.00
    expect(totals.total).toBe('462.00');
  });

  it('BIL-02 splits a bill into shares that sum to exactly the total', () => {
    const shares = splitEqually('100.00', 3);
    expect(shares).toEqual(['33.34', '33.33', '33.33']);
    expect(fromPaisa(shares.reduce((sum, share) => sum + toPaisa(share), 0))).toBe('100.00');

    const awkward = splitEqually('0.05', 2);
    expect(awkward).toEqual(['0.03', '0.02']);
  });

  async function billWithOrders(): Promise<{ token: string; billId: string }> {
    const table = await ctx.db.tables.create({
      number: 500 + Math.floor(Math.random() * 200),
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

    const item = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Kacchi',
      nameBn: 'কাচ্চি',
      descriptionEn: null,
      descriptionBn: null,
      price: '350.50',
      imageUrl: null,
      prepTimeMinutes: 20,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });

    await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .send({ items: [{ menuItemId: item.id, quantity: 1 }] })
      .expect(201);

    const bill = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .expect(200);
    return { token, billId: bill.body.id as string };
  }

  it('BIL-03 a session bill reflects its orders with the configured rates', async () => {
    const { token } = await billWithOrders();
    const bill = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .expect(200);

    expect(bill.body.subtotal).toBe('350.50');
    expect(bill.body.serviceChargeAmount).toBe('35.05');
    // VAT on 385.55 → 19.2775 → 19.28 half-up.
    expect(bill.body.vatAmount).toBe('19.28');
    expect(bill.body.total).toBe('404.83');
    expect(bill.body.balanceDue).toBe('404.83');
    expect(bill.body.currency).toBe('BDT');
  });

  it('BIL-04 an empty session has nothing to bill', async () => {
    const table = await ctx.db.tables.create({
      number: 778,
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

    const empty = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .expect(409);
    expect(empty.body.code).toBe('BILL_EMPTY');
  });

  it('BIL-05 a large discount needs a second, different approver', async () => {
    const { billId } = await billWithOrders();

    // ৳150 is above the ৳100 dual-control threshold.
    const alone = await request(ctx.server)
      .post(`/staff/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .send({ amount: '150.00', note: 'regular' })
      .expect(409);
    expect(alone.body.code).toBe('DUAL_CONTROL_REQUIRED');

    // The approver must be someone else, not the same account.
    const selfApproval = await request(ctx.server)
      .post(`/staff/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .send({ amount: '150.00', secondApproverId: adminUser.id })
      .expect(409);
    expect(selfApproval.body.code).toBe('DUAL_CONTROL_REQUIRED');

    const second = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const approved = await request(ctx.server)
      .post(`/staff/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminStepUp)
      .send({ amount: '150.00', note: 'regular', secondApproverId: second.id })
      .expect(200);

    expect(approved.body.discountAmount).toBe('150.00');
    expect(approved.body.total).toBe('254.83'); // 404.83 − 150.00
    expect(approved.body.balanceDue).toBe('254.83');
  });

  it('BIL-06 a discount needs step-up and staff roles; closing an unpaid bill is refused', async () => {
    const { billId } = await billWithOrders();

    const noStepUp = await request(ctx.server)
      .post(`/staff/bills/${billId}/discount`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ amount: '10.00' })
      .expect(403);
    expect(noStepUp.body.code).toBe('STEP_UP_REQUIRED');

    const unpaid = await request(ctx.server)
      .post(`/staff/bills/${billId}/close`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .expect(409);
    expect(unpaid.body.code).toBe('BILL_NOT_PAID');
  });

  it('BIL-07 a requested bill is visible to the floor', async () => {
    const { token, billId } = await billWithOrders();
    await request(ctx.server).post('/bills/request').set('X-Table-Session', token).expect(200);

    const staffView = await request(ctx.server)
      .get(`/staff/bills/${billId}?shares=4`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .expect(200);

    expect(staffView.body.status).toBe('REQUESTED');
    expect(staffView.body.equalShares.count).toBe(4);
    expect(staffView.body.equalShares.shares).toHaveLength(4);
    expect(
      staffView.body.equalShares.shares.reduce(
        (sum: number, share: string) => sum + toPaisa(share),
        0,
      ),
    ).toBe(toPaisa(staffView.body.total));
  });
});
