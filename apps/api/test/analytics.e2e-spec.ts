import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { businessDayLabel, businessDayStart } from '../src/common/business-time';
import { toPaisa } from '@qrdining/shared';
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
 * Admin analytics (step 6): ADMIN only, cost-capped, integer paisa, and an
 * export that cannot hand Excel a formula.
 */
describe('analytics: admin reporting', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let waiterUser: StaffFixture;
  let waiter: Session;

  const HOSTILE_DISH = "=cmd|'/c calc'!A0";
  let tableId: string;
  let today: string;

  beforeAll(async () => {
    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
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
    const dish = await ctx.db.menuItems.create({
      categoryId: category.id,
      nameEn: HOSTILE_DISH,
      nameBn: 'খাবার',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      price: '1250.00',
      prepTimeMinutes: 10,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });

    const table = await ctx.db.tables.create({
      number: 3100,
      label: null,
      token: generateSessionToken(),
      tokenIssuedAt: new Date(),
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'OCCUPIED',
      isActive: true,
    });
    tableId = table.id;
    const token = generateSessionToken();
    const now = new Date();
    const session = await ctx.db.tableSessions.create({
      tableId,
      status: 'ACTIVE',
      origin: 'STAFF_OPEN',
      // Inside *this business day*, even when the suite runs just after local midnight:
      // a session that began 45 minutes ago at 00:16 Dhaka began yesterday, and then
      // "today's turnover" is legitimately zero. The fixture must not straddle midnight.
      startedAt: new Date(
        Math.max(
          now.getTime() - 45 * 60_000,
          businessDayStart(businessDayLabel(now)).getTime() + 60_000,
        ),
      ),
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
      closedAt: null,
      clientTokenHash: hashSessionToken(token),
      clientTokenExpiresAt: new Date(now.getTime() + 3_600_000),
      activationPinHash: null,
      activationPinExpiresAt: null,
      activationPinUsedAt: null,
      activationPinIssuedById: null,
      activatedAt: now,
      activatedById: null,
      deviceFingerprint: null,
    });

    const order = await ctx.db.orders.create({
      orderNumber: 1,
      businessDate: now,
      tableId,
      sessionId: session.id,
      roundNumber: 1,
      notes: null,
      estimatedMinutes: 10,
      estimatedReadyAt: now,
      status: 'SERVED',
      items: [
        {
          menuItemId: dish.id,
          nameEnSnapshot: HOSTILE_DISH,
          nameBnSnapshot: 'খাবার',
          unitPrice: '1250.00',
          quantity: 2,
          spicyOptionId: null,
          spicyLabelSnapshot: null,
          specialNote: null,
          estimatedMinutes: 10,
          estimatedReadyAt: now,
          addOns: [],
        },
      ],
    });
    void order;

    await ctx.db.payments.create({
      billId: 'bill-1',
      sessionId: session.id,
      method: 'CASH',
      gateway: 'NONE',
      status: 'SUCCESS',
      amount: '2500.00',
      currency: 'BDT',
      idempotencyKey: 'analytics-seed-1',
      gatewayTransactionId: null,
      gatewayReference: null,
      gatewayPayload: null,
      failureReason: null,
      splitType: 'NONE',
      splitShareIndex: null,
      splitShareCount: null,
      confirmedById: null,
      confirmedAt: now,
      paidAt: now,
      expiresAt: null,
      cancelledAt: null,
      cancelReason: null,
      stepUpVerified: false,
      attemptNumber: 1,
      gatewayAmount: null,
      gatewayCurrency: null,
      amountMatches: null,
    });

    await ctx.db.reviews.create({
      type: 'RESTAURANT',
      menuItemId: null,
      staffId: null,
      tableId,
      sessionId: session.id,
      orderId: null,
      orderItemId: null,
      rating: 5,
      comment: 'Lovely',
      isAnonymous: true,
      customerName: null,
      status: 'PUBLISHED',
      moderationReason: null,
      moderatedById: null,
      moderatedAt: null,
    });

    today = businessDayLabel(now);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const asAdmin = (path: string) =>
    request(ctx.server)
      .get(path)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies);

  it('ANA-01 refuses every analytics route to a non-admin', async () => {
    const response = await request(ctx.server)
      .get(`/admin/analytics/summary?from=${today}&to=${today}`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(403);
    expect(response.body.code).toBe('FORBIDDEN');

    await request(ctx.server)
      .get(`/admin/analytics/export?from=${today}&to=${today}`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(403);
  });

  it('ANA-02 reports today’s revenue, orders and AOV in integer paisa', async () => {
    const response = await asAdmin(`/admin/analytics/summary?from=${today}&to=${today}`).expect(
      200,
    );
    expect(response.body.range).toEqual({ from: today, to: today, days: 1 });
    expect(response.body.current).toEqual({
      orders: 1,
      revenue: '2500.00',
      refunds: '0.00',
      aov: '2500.00',
    });
    // Money strings are 2-dp decimals; nothing is a float.
    expect(toPaisa(response.body.current.revenue)).toBe(250_000);
    expect(response.body.comparisons.dod.change.revenue.changePercent).toBeNull();
  });

  it('ANA-03 caps the range and validates both dates', async () => {
    const tooWide = await asAdmin('/admin/analytics/summary?from=2025-01-01&to=2026-12-03').expect(
      422,
    );
    expect(tooWide.body.code).toBe('ANALYTICS_RANGE_TOO_LARGE');

    const malformed = await asAdmin(
      '/admin/analytics/summary?from=2026-13-01&to=2026-12-03',
    ).expect(422);
    expect(malformed.body.code).toBe('VALIDATION_FAILED');

    const missing = await asAdmin('/admin/analytics/summary').expect(422);
    expect(missing.body.code).toBe('VALIDATION_FAILED');
  });

  it('ANA-04 serves the breakdown endpoints with documented shapes', async () => {
    const range = `from=${today}&to=${today}`;

    const series = await asAdmin(`/admin/analytics/timeseries?${range}`).expect(200);
    expect(series.body.points[0]).toMatchObject({ date: today, orders: 1, revenue: '2500.00' });

    const top = await asAdmin(`/admin/analytics/top-items?${range}`).expect(200);
    expect(top.body.items[0]).toMatchObject({ quantity: 2, revenue: '2500.00' });
    expect(top.body.items[0].name.en).toBe(HOSTILE_DISH);

    const peak = await asAdmin(`/admin/analytics/peak-hours?${range}`).expect(200);
    expect(peak.body.buckets[0]).toMatchObject({ orders: 1 });
    expect(peak.body.buckets[0].weekday).toBeGreaterThanOrEqual(0);
    expect(peak.body.buckets[0].hour).toBeLessThan(24);

    const methods = await asAdmin(`/admin/analytics/payment-methods?${range}`).expect(200);
    expect(methods.body.methods).toEqual([
      { method: 'CASH', payments: 1, amount: '2500.00', share: '100.00' },
    ]);

    const turnover = await asAdmin(`/admin/analytics/table-turnover?${range}`).expect(200);
    expect(turnover.body.overall.sessions).toBe(1);
    expect(turnover.body.overall.sessionsPerTable).toBe('1.00');

    const ratings = await asAdmin(`/admin/analytics/ratings?${range}`).expect(200);
    expect(ratings.body).toMatchObject({ average: '5.00', count: 1 });
  });

  it('ANA-05 caps top-items at 100 rows regardless of what is asked for', async () => {
    const response = await asAdmin(
      `/admin/analytics/top-items?from=${today}&to=${today}&limit=100000`,
    ).expect(200);
    expect(response.body.items.length).toBeLessThanOrEqual(100);
  });

  it('ANA-06 requires step-up for the export', async () => {
    const response = await asAdmin(`/admin/analytics/export?from=${today}&to=${today}`).expect(403);
    expect(response.body.code).toBe('STEP_UP_REQUIRED');
    expect(response.headers['x-step-up-purpose']).toBe('ANALYTICS_EXPORT');
  });

  it('ANA-07 exports CSV with the formula neutralised and audits the download', async () => {
    const token = await stepUp(ctx, adminUser, admin, 'ANALYTICS_EXPORT');
    const response = await asAdmin(`/admin/analytics/export?from=${today}&to=${today}`)
      .set('X-Step-Up-Token', token)
      .expect(200)
      .expect('Content-Type', /text\/csv/);

    const body = response.text ?? response.body.toString('utf8');
    expect(body).toContain("'=cmd|'/c calc'!A0");
    const cells = body.split(/\r?\n/).flatMap((line) => line.split(','));
    expect(cells.some((cell) => /^[=+@]/.test(cell))).toBe(false);
    expect(response.headers['content-disposition']).toContain(`analytics_${today}_${today}.csv`);

    const audit = await request(ctx.server)
      .get('/admin/audit?action=analytics.exported')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .expect(200);
    expect(audit.body.data[0]).toMatchObject({ action: 'analytics.exported' });
    expect(audit.body.data[0].metadata).toMatchObject({ format: 'csv', from: today, to: today });
  });

  it('ANA-08 exports a real .xlsx workbook with the same neutralisation', async () => {
    const token = await stepUp(ctx, adminUser, admin, 'ANALYTICS_EXPORT');
    const response = await request(ctx.server)
      .get(`/admin/analytics/export?from=${today}&to=${today}&format=xlsx`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-Step-Up-Token', token)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200)
      .expect('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

    const buffer = response.body as Buffer;
    expect(buffer.subarray(0, 4).toString('hex')).toBe('504b0304');
    const xml = buffer.toString('utf8');
    expect(xml).toContain('xl/worksheets/sheet1.xml');
    expect(xml).toContain('&apos;=cmd|&apos;/c calc&apos;!A0');
    expect(xml).not.toContain('<f>');
    expect(response.headers['content-disposition']).toContain(`analytics_${today}_${today}.xlsx`);
  });

  it('ANA-09 supports an explicit multi-day range without leaking other days’ data', async () => {
    const response = await asAdmin(
      `/admin/analytics/timeseries?from=2026-01-01&to=${today}`,
    ).expect(200);
    const todayPoint = response.body.points.find((point: { date: string }) => point.date === today);
    expect(todayPoint).toMatchObject({ orders: 1, revenue: '2500.00' });
    const empty = response.body.points.find(
      (point: { date: string }) => point.date === '2026-01-01',
    );
    expect(empty).toEqual({ date: '2026-01-01', orders: 0, revenue: '0.00', refunds: '0.00' });
  });
});
