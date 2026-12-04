import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { EbillService } from '../src/billing/ebill.service';
import { MAILER, MailerPort, OutgoingMail, SentMail } from '../src/mail/mailer.port';
import { RecordingMailer } from '../src/mail/recording.mailer';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  TestContext,
} from './support/test-app';

/**
 * The e-bill (D-39).
 *
 * The guest can type any address, so the endpoint is a potential relay aimed at a
 * stranger; SMTP is somebody else's server, so it can fail at any moment and must not
 * take a payment with it. These tests are about those two facts, not about the PDF.
 */
const SECRET = 'b1f7c3e9a2d50864e1c7b3f9d2a60841c5e9b2d7f4a1c8e3';

/** A transport that is down. Used to prove payment does not depend on mail. */
class UnreachableMailer implements MailerPort {
  readonly provider = 'smtp';
  attempts = 0;
  async send(mail: OutgoingMail): Promise<SentMail> {
    void mail;
    this.attempts += 1;
    const error = new Error('connect ECONNREFUSED 10.0.0.5:587');
    error.name = 'SmtpConnectionError';
    throw error;
  }
}

describe('e-bill: paid only, budgeted, and never in the payment path', () => {
  let ctx: TestContext;
  let admin: Session;
  let adminUser: StaffFixture;
  let cashier: Session;
  let itemId: string;
  let tableNumber = 5200;
  let ipCounter = 1;
  const freshIp = () => `203.0.113.${1 + (ipCounter++ % 250)}`;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    process.env.MOCK_GATEWAY_SECRET = SECRET;
    process.env.PAYMENT_GATEWAY = 'mock';
    process.env.MAIL_TRANSPORT = 'recording';
    process.env.MAIL_RESEND_INTERVAL_SECONDS = '1';
    process.env.MAIL_SENDS_PER_BILL = '2';
    process.env.MAIL_SENDS_PER_HOUR = '5';
    process.env.MAIL_DAILY_LIMIT = '1000';
    process.env.MAIL_MAX_ATTEMPTS = '2';

    ctx = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
    const cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    cashier = await login(ctx, cashierUser);

    const category = await ctx.db.categories.create({
      nameEn: 'Breads',
      nameBn: 'রুটি',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 0,
      isActive: true,
    });
    const item = await ctx.db.menuItems.create({
      categoryId: category.id,
      nameEn: 'Naan',
      nameBn: 'নান',
      descriptionEn: null,
      descriptionBn: null,
      price: '120.00',
      imageUrl: null,
      prepTimeMinutes: 4,
      station: 'MAIN',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });
    itemId = item.id;
  });

  afterAll(async () => {
    await ctx.close();
    process.env = previousEnv;
  });

  /** Staff requests need the bearer token as well as the cookies (CSRF double submit). */
  const asAdmin = (method: 'get' | 'post', path: string) =>
    request(ctx.server)
      [method](path)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken);

  async function seatIn(
    target: TestContext,
    menuItemId: string,
  ): Promise<{ token: string; billId: string }> {
    const table = await target.db.tables.create({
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
    await target.db.tableSessions.create({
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
    await request(target.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ items: [{ menuItemId, quantity: 1 }] })
      .expect(201);
    const bill = await request(target.server)
      .get('/bills/current')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .expect(200);
    return { token, billId: bill.body.id as string };
  }

  const seat = () => seatIn(ctx, itemId);

  /** Settle the bill through the mock gateway, so it is genuinely `PAID`. */
  async function payIn(target: TestContext, token: string): Promise<void> {
    const started = await request(target.server)
      .post('/payments')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .set(
        'Idempotency-Key',
        `idem_mail_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
      )
      .send({ method: 'BKASH' })
      .expect(201);
    const reference = (await target.db.payments.byId(started.body.id as string))
      ?.gatewayReference as string;
    await request(target.server)
      .get(`/payments/returns/mock?tran_id=${reference}`)
      .set('X-Forwarded-For', freshIp())
      .expect(200);
  }

  const pay = (token: string) => payIn(ctx, token);

  it('MR-01 an unpaid bill cannot be emailed, and nothing is queued', async () => {
    const { token } = await seat();
    const response = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'guest@example.com' });

    expect(response.status).toBe(409);
    expect(response.body.code).toBe('BILL_NOT_PAID');
    const mailer = ctx.app.get<RecordingMailer>(MAILER);
    expect(mailer.sent).toHaveLength(0);
  });

  it('MR-02 the request is queued, not sent inline, and the dispatcher delivers it', async () => {
    const { token } = await seat();
    await pay(token);
    const mailer = ctx.app.get<RecordingMailer>(MAILER);
    mailer.clear();

    const response = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'Guest@Example.COM' })
      .expect(202);

    expect(response.body.status).toBe('QUEUED');
    expect(response.body.deferred).toBe(false);
    // Nothing has gone out yet: the guest's request did not wait for SMTP.
    expect(mailer.sent).toHaveLength(0);

    const dispatched = await ctx.app.get(EbillService).dispatchDue();
    expect(dispatched.sent).toBeGreaterThanOrEqual(1);
    // Normalised: the domain is case-insensitive, and the budget counts people.
    expect(mailer.sent[0]?.to).toBe('guest@example.com');
  });

  it('MR-03 one bill, two sends, ten minutes apart — and the second waits', async () => {
    const { token } = await seat();
    await pay(token);

    const first = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'repeat@example.com' })
      .expect(202);

    const tooSoon = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'repeat@example.com' });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.code).toBe('EMAIL_RESEND_TOO_SOON');
    expect(tooSoon.headers['retry-after']).toBeDefined();

    // The suite runs the interval at one second; production uses ten minutes.
    await new Promise((resolve) => setTimeout(resolve, 1_150));

    await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'repeat@example.com' })
      .expect(202);

    const exhausted = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'repeat@example.com' });
    expect(exhausted.status).toBe(429);
    expect(exhausted.body.code).toBe('EMAIL_LIMIT_EXCEEDED');

    const queuedRow = await ctx.db.billEmails.byId(first.body.id as string);
    const rows = await ctx.db.billEmails.listByBill(queuedRow?.billId as string);
    expect(rows).toHaveLength(2);
  });

  it('MR-04 five bills an hour per device, then the device is done', async () => {
    const device = 'device-mail-0001';
    for (let index = 0; index < 5; index += 1) {
      const { token } = await seat();
      await pay(token);
      await request(ctx.server)
        .post('/bills/email')
        .set('X-Table-Session', token)
        .set('X-Device-Id', device)
        .set('X-Forwarded-For', freshIp())
        .send({ email: `guest${index}@example.com` })
        .expect(202);
    }

    const { token } = await seat();
    await pay(token);
    const blocked = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Device-Id', device)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'guest-over@example.com' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('EMAIL_LIMIT_EXCEEDED');
  });

  describe('when SMTP is down', () => {
    let broken: TestContext;
    let brokenMailer: UnreachableMailer;
    let brokenItemId: string;

    beforeAll(async () => {
      brokenMailer = new UnreachableMailer();
      broken = await createTestApp(
        { vatPercent: '0.00', serviceChargePercent: '0.00' },
        { mailer: brokenMailer },
      );
      // A second application is a second in-memory database: seed its own menu.
      const category = await broken.db.categories.create({
        nameEn: 'Breads',
        nameBn: 'রুটি',
        descriptionEn: null,
        descriptionBn: null,
        imageUrl: null,
        sortOrder: 0,
        isActive: true,
      });
      const item = await broken.db.menuItems.create({
        categoryId: category.id,
        nameEn: 'Naan',
        nameBn: 'নান',
        descriptionEn: null,
        descriptionBn: null,
        price: '120.00',
        imageUrl: null,
        prepTimeMinutes: 4,
        station: 'MAIN',
        isVeg: true,
        availableFrom: null,
        availableTo: null,
        sortOrder: 0,
      });
      brokenItemId = item.id;
    });

    afterAll(async () => {
      await broken.close();
    });

    it('MR-05 the payment completes, the bill is paid, and the e-mail waits its turn', async () => {
      const table = await broken.db.tables.create({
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
      await broken.db.tableSessions.create({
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
      await request(broken.server)
        .post('/orders')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', freshIp())
        .send({ items: [{ menuItemId: brokenItemId, quantity: 1 }] })
        .expect(201);
      const bill = await request(broken.server)
        .get('/bills/current')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', freshIp())
        .expect(200);

      const started = await request(broken.server)
        .post('/payments')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', freshIp())
        .set('Idempotency-Key', `idem_outage_${Date.now().toString(36)}`)
        .send({ method: 'BKASH' })
        .expect(201);
      const reference = (await broken.db.payments.byId(started.body.id as string))
        ?.gatewayReference as string;
      await request(broken.server)
        .get(`/payments/returns/mock?tran_id=${reference}`)
        .set('X-Forwarded-For', freshIp())
        .expect(200);

      // The payment is done and the bill is paid before any mail is attempted.
      expect((await broken.db.bills.byId(bill.body.id as string))?.status).toBe('PAID');
      expect((await broken.db.payments.byId(started.body.id as string))?.status).toBe('SUCCESS');

      const queued = await request(broken.server)
        .post('/bills/email')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', freshIp())
        .send({ email: 'outage@example.com' })
        .expect(202);
      expect(queued.body.status).toBe('QUEUED');

      const dispatched = await broken.app.get(EbillService).dispatchDue();
      expect(dispatched.failed + dispatched.deferred).toBeGreaterThanOrEqual(1);
      expect(brokenMailer.attempts).toBe(1);

      const row = await broken.db.billEmails.byId(queued.body.id as string);
      expect(row?.status).toBe('QUEUED');
      expect(row?.attempts).toBe(1);
      expect(row?.nextAttemptAt).not.toBeNull();
      // The failure is recorded as a class name. The recipient is stored because it
      // is the one thing needed to retry; the message body and the credentials never
      // are (see the scrubber and SMTP adapter tests).
      expect(row?.error).toBe('SmtpConnectionError');
      expect(JSON.stringify(row)).not.toContain('Thank you for dining');

      // The bill is still paid; the guest can download it in the app regardless.
      expect((await broken.db.bills.byId(bill.body.id as string))?.status).toBe('PAID');
      await request(broken.server)
        .get('/bills/current')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', freshIp())
        .expect(200);
    });
  });

  it('MR-06 the admin sees pending e-bills, and only an admin may look', async () => {
    const list = await asAdmin('get', '/admin/bill-emails').expect(200);
    expect(Array.isArray(list.body.items)).toBe(true);
    expect(list.body.items.length).toBeGreaterThan(0);
    expect(list.body.items[0]).toHaveProperty('status');

    await request(ctx.server)
      .get('/admin/bill-emails')
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .expect(403);
  });

  it('MR-07 the admin can resend a queued e-bill, subject to the same budget', async () => {
    const { token } = await seat();
    await pay(token);
    const queued = await request(ctx.server)
      .post('/bills/email')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', freshIp())
      .send({ email: 'resend@example.com' })
      .expect(202);

    const resent = await asAdmin(
      'post',
      `/admin/bill-emails/${queued.body.id as string}/resend`,
    ).expect(202);
    expect(resent.body.status).toBe('QUEUED');
    expect(resent.body.id).not.toBe(queued.body.id);
  });

  describe('the daily ceiling', () => {
    let capped: TestContext;
    let cappedItemId: string;

    beforeAll(async () => {
      const saved = process.env.MAIL_DAILY_LIMIT;
      process.env.MAIL_DAILY_LIMIT = '1';
      capped = await createTestApp({ vatPercent: '0.00', serviceChargePercent: '0.00' });
      if (saved === undefined) delete process.env.MAIL_DAILY_LIMIT;
      else process.env.MAIL_DAILY_LIMIT = saved;

      const category = await capped.db.categories.create({
        nameEn: 'Breads',
        nameBn: 'রুটি',
        descriptionEn: null,
        descriptionBn: null,
        imageUrl: null,
        sortOrder: 0,
        isActive: true,
      });
      const item = await capped.db.menuItems.create({
        categoryId: category.id,
        nameEn: 'Naan',
        nameBn: 'নান',
        descriptionEn: null,
        descriptionBn: null,
        price: '120.00',
        imageUrl: null,
        prepTimeMinutes: 4,
        station: 'MAIN',
        isVeg: true,
        availableFrom: null,
        availableTo: null,
        sortOrder: 0,
      });
      cappedItemId = item.id;
    });

    afterAll(async () => {
      await capped.close();
    });

    it("MR-08 the day's allowance is exhausted: queued for tomorrow, admin told", async () => {
      const first = await seatIn(capped, cappedItemId);
      await payIn(capped, first.token);
      const firstSend = await request(capped.server)
        .post('/bills/email')
        .set('X-Table-Session', first.token)
        .set('X-Forwarded-For', freshIp())
        .send({ email: 'first@example.com' })
        .expect(202);
      expect(firstSend.body.deferred).toBe(false);

      const second = await seatIn(capped, cappedItemId);
      await payIn(capped, second.token);
      const deferred = await request(capped.server)
        .post('/bills/email')
        .set('X-Table-Session', second.token)
        .set('X-Forwarded-For', freshIp())
        .send({ email: 'second@example.com' })
        .expect(202);
      expect(deferred.body.deferred).toBe(true);

      const row = await capped.db.billEmails.byId(deferred.body.id as string);
      // Deferred, not dropped: it will go out when the next day's allowance opens.
      expect(row?.status).toBe('QUEUED');
      expect(row?.nextAttemptAt?.getTime()).toBeGreaterThan(Date.now());

      const alerts = await capped.db.audit.list({ action: 'mail.daily_limit_reached', limit: 5 });
      expect(alerts.length).toBeGreaterThan(0);
    });
  });
});
