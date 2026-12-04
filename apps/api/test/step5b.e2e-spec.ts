import request from 'supertest';
import { toPaisa } from '@qrdining/shared';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { EbillService } from '../src/billing/ebill.service';
import { ReconciliationService } from '../src/reconciliation/reconciliation.service';
import { MAILER } from '../src/mail/mailer.port';
import { RecordingMailer } from '../src/mail/recording.mailer';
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
 * Step 5b: money going back out, the daily reconciliation, velocity limits and the
 * e-bill. The adversarial cases are the point — a refund without a fresh TOTP, a
 * refund approved by its own requester, a report that does not match, a header
 * payload in the email field, and a PDF with a dish name that tries to close a
 * string.
 */
const SECRET = 'b71c9e4a2d8f6031ac5e9b7d2f4a8c10e3d6b9f2a5c8e1d7';

describe('step 5b: refunds, reconciliation, velocity, e-bill', () => {
  let ctx: TestContext;
  let cashierUser: StaffFixture;
  let cashier: Session;
  let cashierStepUp: string;
  let cashStepUp: string;
  let adminUser: StaffFixture;
  let admin: Session;
  let adminRefundStepUp: string;
  let itemId: string;
  let tableNumber = 1200;
  let ipCounter = 1;
  const uniqueIp = () => `198.51.100.${100 + (ipCounter++ % 100)}`;

  beforeAll(async () => {
    process.env.MOCK_GATEWAY_SECRET = SECRET;
    process.env.PAYMENT_GATEWAY = 'mock';
    process.env.PAYMENT_VELOCITY_MAX_ATTEMPTS = '3';
    process.env.PAYMENT_VELOCITY_WINDOW_MINUTES = '60';
    // Dual control at ৳100 so a small refund is single-approver and a large one is not.
    ctx = await createTestApp({
      vatPercent: '0.00',
      serviceChargePercent: '0.00',
      dualControlRefundThreshold: '100.00',
    });

    cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    cashier = await login(ctx, cashierUser);
    cashierStepUp = await stepUp(ctx, cashierUser, cashier, 'REFUND');
    cashStepUp = await stepUp(ctx, cashierUser, cashier, 'CASH_CONFIRM');
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
    adminRefundStepUp = await stepUp(ctx, adminUser, admin, 'REFUND');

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
      price: '1000.00',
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
    delete process.env.PAYMENT_VELOCITY_MAX_ATTEMPTS;
    delete process.env.PAYMENT_VELOCITY_WINDOW_MINUTES;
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
      .set('X-Forwarded-For', uniqueIp())
      .send({ items: [{ menuItemId: itemId, quantity: 1 }] })
      .expect(201);
    const bill = await request(ctx.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);
    return { token, billId: bill.body.id as string };
  }

  /** A settled ৳1000 cash payment, ready to be refunded. */
  async function settledPayment(): Promise<{ token: string; billId: string; paymentId: string }> {
    const { token, billId } = await seatedBill();
    const cash = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .set(
        'Idempotency-Key',
        `idem_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
      )
      .send({ method: 'CASH' })
      .expect(201);
    await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashStepUp)
      .expect(200);
    return { token, billId, paymentId: cash.body.id as string };
  }

  it('RF-01 a refund without a REFUND step-up token is refused', async () => {
    const { paymentId } = await settledPayment();

    const noStepUp = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .send({ amount: '10.00', reason: 'cold food' })
      .expect(403);
    expect(noStepUp.body.code).toBe('STEP_UP_REQUIRED');

    // A token minted for a *different* purpose does not work either.
    const wrongPurpose = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashStepUp)
      .send({ amount: '10.00', reason: 'cold food' })
      .expect(403);
    expect(wrongPurpose.body.code).toBe('STEP_UP_INVALID');

    expect(await ctx.db.refunds.listByPayment(paymentId)).toHaveLength(0);
  });

  it('RF-02 a refund above the threshold needs a second, different approver', async () => {
    const { paymentId } = await settledPayment();

    const alone = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .send({ amount: '500.00', reason: 'wrong order' })
      .expect(409);
    expect(alone.body.code).toBe('DUAL_CONTROL_REQUIRED');

    const selfApproved = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .send({ amount: '500.00', reason: 'wrong order', secondApproverId: cashierUser.id })
      .expect(409);
    expect(selfApproved.body.code).toBe('DUAL_CONTROL_REQUIRED');

    const approved = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .send({ amount: '500.00', reason: 'wrong order', secondApproverId: adminUser.id })
      .expect(200);
    expect(approved.body.amount).toBe('500.00');
    expect(approved.body.secondApproverId).toBe(adminUser.id);
    expect(approved.body.mfaVerified).toBe(true);

    const audit = await ctx.db.audit.list({ action: 'refund.processed', limit: 5 });
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(audit[0]?.metadata)).toContain('secondApproverId');
  });

  it('RF-03 a partial refund leaves the bill partially paid, in exact paisa', async () => {
    const { billId, paymentId } = await settledPayment();

    // Under the ৳100 threshold: one approver is enough.
    await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .send({ amount: '99.99', reason: 'service delay' })
      .expect(200);

    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.amountPaid).toBe('900.01');
    expect(bill?.status).toBe('PARTIALLY_PAID');
    expect(toPaisa(bill?.amountPaid as string)).toBe(90_001);

    const payment = await ctx.db.payments.byId(paymentId);
    // A partial refund does not pretend the payment went away.
    expect(payment?.status).toBe('SUCCESS');
  });

  it('RF-04 a full refund flips the payment to REFUNDED and the bill back to unpaid', async () => {
    const { billId, paymentId } = await settledPayment();

    await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminRefundStepUp)
      .send({ amount: '90.00', reason: 'goodwill' })
      .expect(200);
    await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminRefundStepUp)
      .send({ amount: '910.00', reason: 'goodwill, remainder', secondApproverId: cashierUser.id })
      .expect(200);

    const payment = await ctx.db.payments.byId(paymentId);
    expect(payment?.status).toBe('REFUNDED');
    const bill = await ctx.db.bills.byId(billId);
    expect(bill?.amountPaid).toBe('0.00');

    // Refunding again is refused: there is nothing left.
    const again = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', adminRefundStepUp)
      .send({ amount: '1.00', reason: 'again' })
      .expect(409);
    expect(again.body.code).toBe('REFUND_NOT_ALLOWED');
  });

  it('RF-05 a refund reason cannot smuggle control characters into the audit log', async () => {
    const { paymentId } = await settledPayment();
    const response = await request(ctx.server)
      .post(`/staff/payments/${paymentId}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierStepUp)
      .send({ amount: '10.00', reason: 'bad\nINFO fake log line' })
      .expect(422);
    expect(response.body.code).toBe('VALIDATION_FAILED');
  });

  it('VL-01 payment velocity is capped per client address, across tables', async () => {
    const ip = '203.0.113.77';
    const statuses: number[] = [];
    // Three tables, one attempt each: under the per-session cap, over the per-IP cap.
    for (let index = 0; index < 4; index += 1) {
      const { token } = await seatedBill();
      const response = await request(ctx.server)
        .post('/payments')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', ip)
        .set('Idempotency-Key', `idem_velocity_${index}_${Date.now().toString(36)}`)
        .send({ method: 'CASH' });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 3)).toEqual([201, 201, 201]);
    expect(statuses[3]).toBe(429);
  });

  it('RC-02 no settlement report for 48 hours is an alert in its own right', async () => {
    // The last report anybody ingested was five days ago. Nothing else has run yet.
    const stale = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    await ctx.db.reconciliation.create({
      businessDate: stale,
      provider: 'MOCK',
      expectedAmount: '0.00',
      settledAmount: '0.00',
      currency: 'BDT',
      paymentCount: 0,
      mismatchCount: 0,
      status: 'MATCHED',
      details: { mismatches: [], sourceFailed: false },
      finishedAt: stale,
    });

    const reconciliation = ctx.app.get(ReconciliationService);
    const freshness = await reconciliation.reportFreshness(new Date());
    expect(freshness.overdue).toBe(true);
    expect(Math.round(freshness.hoursSince as number)).toBeGreaterThanOrEqual(120);

    expect(await reconciliation.checkReportFreshness(new Date())).toBe(true);
    const alerts = await ctx.db.audit.list({ action: 'reconciliation.report_overdue', limit: 10 });
    expect(alerts).toHaveLength(1);

    // Once a day is enough: a second tick does not repeat the alert.
    expect(await reconciliation.checkReportFreshness(new Date())).toBe(false);
    expect(
      await ctx.db.audit.list({ action: 'reconciliation.report_overdue', limit: 10 }),
    ).toHaveLength(1);
  });

  it('RC-01 reconciliation alerts on a mismatch, and matches an identical report', async () => {
    // Reconciliation compares the *aggregator's* settlement with our ledger, so the
    // payment has to have gone through the gateway (cash has gateway NONE and is
    // reconciled against the drawer, not a report).
    const { token } = await seatedBill();
    const started = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .set('Idempotency-Key', `idem_rc_${Date.now().toString(36)}`)
      .send({ method: 'BKASH' })
      .expect(201);
    const reference = (await ctx.db.payments.byId(started.body.id as string))
      ?.gatewayReference as string;
    await request(ctx.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);
    const payment = await ctx.db.payments.byId(started.body.id as string);
    const day = new Date().toISOString().slice(0, 10);

    // The report omits our payment and invents one of its own.
    const mismatched = await request(ctx.server)
      .post('/admin/reconciliation/run')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        date: day,
        provider: 'MOCK',
        lines: [{ reference: 'qrd_ghost_reference_0001', amount: '42.00', currency: 'BDT' }],
      })
      .expect(200);

    expect(mismatched.body.status).toBe('MISMATCH');
    expect(mismatched.body.mismatchCount).toBeGreaterThanOrEqual(2);
    const kinds = (mismatched.body.mismatches as Array<{ kind: string }>).map(
      (entry) => entry.kind,
    );
    expect(kinds).toContain('MISSING_AT_GATEWAY');
    expect(kinds).toContain('MISSING_IN_LEDGER');

    const alerts = await ctx.db.audit.list({ action: 'reconciliation.mismatch', limit: 5 });
    expect(alerts.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(alerts[0]?.metadata)).toContain('mismatchCount');

    // Now the same day reconciles cleanly when the report carries our line.
    const matched = await request(ctx.server)
      .post('/admin/reconciliation/run')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        date: day,
        provider: 'MOCK',
        lines: [{ reference, amount: payment?.amount as string, currency: 'BDT' }],
      })
      .expect(200);
    expect(matched.body.status).toBe('MATCHED');
    expect(matched.body.mismatchCount).toBe(0);
    expect(matched.body.expectedAmount).toBe('1000.00');
  });

  it('EB-01 a CRLF payload in the email field is refused and nothing is sent', async () => {
    const { token } = await seatedBill();
    const mailer = ctx.app.get<RecordingMailer>(MAILER);
    mailer.clear();

    for (const payload of [
      'victim@example.com\r\nBcc: attacker@example.com',
      'victim@example.com\nSubject: pwned',
      'victim@example.com\u0000',
      '"victim@example.com" <attacker@example.com>',
    ]) {
      const response = await request(ctx.server)
        .post('/bills/email')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', '203.0.113.90')
        .send({ email: payload });
      expect([422]).toContain(response.status);
      expect(response.body.code).toBe('EMAIL_HEADER_INVALID');
    }

    expect(mailer.sent).toHaveLength(0);
  });

  it('EB-02 a valid address gets a PDF whose text is escaped, never injected', async () => {
    // A dish name that would close the PDF string and emit operators.
    const category = await ctx.db.categories.create({
      nameEn: 'Trouble',
      nameBn: 'ঝামেলা',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 1,
      isActive: true,
    });
    const evil = await ctx.db.menuItems.create({
      categoryId: category.id,
      nameEn: 'Evil ) Tj 0 0 Td ( name',
      nameBn: 'খারাপ',
      descriptionEn: null,
      descriptionBn: null,
      price: '120.00',
      imageUrl: null,
      prepTimeMinutes: 5,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 2,
    });

    const { token } = await seatedBill();
    await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .send({ items: [{ menuItemId: evil.id, quantity: 1 }] })
      .expect(201);

    // Pay the bill first: the e-bill is only for a settled bill (D-39).
    const started = await request(ctx.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .set('Idempotency-Key', `idem_ebill_${Date.now().toString(36)}`)
      .send({ method: 'BKASH' })
      .expect(201);
    const reference = (await ctx.db.payments.byId(started.body.id as string))
      ?.gatewayReference as string;
    await request(ctx.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);

    const mailer = ctx.app.get<RecordingMailer>(MAILER);
    mailer.clear();

    // 202: recorded and queued. The guest does not wait for SMTP.
    const response = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .send({ email: 'guest@example.com' })
      .expect(202);
    expect(response.body.status).toBe('QUEUED');

    await ctx.app.get(EbillService).dispatchDue();

    const mail = mailer.sent[0] as NonNullable<(typeof mailer.sent)[number]>;
    expect(mail.to).toBe('guest@example.com');
    // The subject is built from our own data only — never from the request body.
    expect(mail.subject).not.toMatch(/[\r\n]/);

    const pdf = mail.attachments?.[0]?.content as Buffer;
    expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    const body = pdf.toString('latin1');
    expect(body).toContain('\\) Tj 0 0 Td \\( name');
    // Nothing a PDF reader would execute outside a string: the raw sequence is
    // escaped, so the injected operators never appear unescaped.
    expect(body).not.toContain(') Tj 0 0 Td ( name) Tj');
  });
});
