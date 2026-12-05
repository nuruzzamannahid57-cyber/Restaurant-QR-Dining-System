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
 * Prize coupons, hardened (D-44).
 *
 * Every case here is an attack that used to work, or would have worked:
 *
 *  * two tables win-trading a rematch without ever ordering;
 *  * one guest playing both seats from the same phone;
 *  * two rooms finishing at the same instant, each trying to spend the last
 *    coupon of the day's budget;
 *  * a coupon presented on somebody else's bill, presented twice, or presented
 *    against a bill too small for it;
 *  * a refund that leaves the discount behind, so the coupon can be re-used.
 */
describe('prizes: issue gates, budgets, redemption and reversal', () => {
  let ctx: TestContext;
  let cashierUser: StaffFixture;
  let cashier: Session;
  let cashierDiscount: string;
  let cashStepUp: string;
  let refundStepUp: string;
  let smallItemId: string;
  let tableNumber = 2400;
  let ipCounter = 1;
  const uniqueIp = () => `203.0.113.${10 + (ipCounter++ % 90)}`;

  interface Seat {
    tableId: string;
    sessionId: string;
    token: string;
  }

  /** A seated visit on a named device, with an optional order of `quantity`. */
  async function seat(device: string | null, quantity = 0): Promise<Seat> {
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
      deviceFingerprint: device,
    });

    if (quantity > 0) {
      await request(ctx.server)
        .post('/orders')
        .set(SESSION_TOKEN_HEADER, token)
        .set('X-Forwarded-For', uniqueIp())
        .send({ items: [{ menuItemId: smallItemId, quantity }] })
        .expect(201);
    }
    return { tableId: table.id, sessionId: session.id, token };
  }

  const as = (who: Seat) => ({ [SESSION_TOKEN_HEADER]: who.token });

  /** Plays a whole tic-tac-toe game, winner taking the top row. */
  async function playGame(
    winner: Seat,
    loser: Seat,
    host: Seat = winner,
  ): Promise<{ code: string }> {
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
    const code = created.body.code as string;
    await request(ctx.server)
      .post(`/games/rooms/${code}/join`)
      .set(as(host === winner ? loser : winner))
      .expect(200);

    const moves: [Seat, number][] = [
      [winner, 0],
      [loser, 3],
      [winner, 1],
      [loser, 4],
      [winner, 2],
    ];
    for (const [who, cell] of moves) {
      await new Promise((resolve) => setTimeout(resolve, 520));
      await request(ctx.server)
        .post('/games/moves')
        .set(as(who))
        .send({ code, move: { cell } })
        .expect(200);
    }
    return { code };
  }

  async function billOf(who: Seat): Promise<{ id: string; total: string; discountAmount: string }> {
    const bill = await request(ctx.server)
      .get('/bills/current')
      .set(as(who))
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);
    return bill.body;
  }

  beforeAll(async () => {
    ctx = await createTestApp({
      vatPercent: '0.00',
      serviceChargePercent: '0.00',
      dualControlRefundThreshold: '10000.00',
      gamePrizesEnabled: true,
      gamePrizeWinsPerDay: 5,
      // 50 % off, but never more than ৳200 — the cap is what these tests lean on.
      gamePrizeDiscountType: 'PERCENT',
      gamePrizeDiscountValue: '50.00',
      gamePrizeMinBillAmount: '500.00',
      gamePrizeMaxDiscountAmount: '200.00',
      gamePrizeDailyBudgetCount: 20,
      gamePrizeDailyBudgetAmount: '2000.00',
      gamePrizeBudgetAlertPercent: 80,
    });

    cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    cashier = await login(ctx, cashierUser);
    cashierDiscount = await stepUp(ctx, cashierUser, cashier, 'DISCOUNT');
    cashStepUp = await stepUp(ctx, cashierUser, cashier, 'CASH_CONFIRM');
    refundStepUp = await stepUp(ctx, cashierUser, cashier, 'REFUND');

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
      price: '250.00',
      imageUrl: null,
      prepTimeMinutes: 20,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });
    smallItemId = item.id;
  }, 30_000);

  afterAll(async () => {
    await ctx?.close();
  });

  it('PRIZE-01 two zero-order tables win-trading a game earn nothing', async () => {
    const winner = await seat('device-a');
    const loser = await seat('device-b');

    await playGame(winner, loser);

    expect(await ctx.db.coupons.listByTable(winner.tableId)).toHaveLength(0);
    expect(await ctx.db.coupons.listByTable(loser.tableId)).toHaveLength(0);
  }, 30_000);

  it('PRIZE-02 one guest playing both seats from one device earns nothing', async () => {
    // Same fingerprint on both tables: the "two tables" are one phone.
    const winner = await seat('same-phone', 1);
    const loser = await seat('same-phone');

    await playGame(winner, loser);

    expect(await ctx.db.coupons.listByTable(winner.tableId)).toHaveLength(0);
  }, 30_000);

  let issuedCode = '';
  let winnerSeat: Seat;

  it('PRIZE-03 a real win by a table that ordered earns one coupon bound to that visit', async () => {
    winnerSeat = await seat('winner-phone', 4); // ৳1 000
    const loser = await seat('loser-phone');

    await playGame(winnerSeat, loser);

    const coupons = await ctx.db.coupons.listByTable(winnerSeat.tableId);
    expect(coupons).toHaveLength(1);
    const coupon = coupons[0]!;
    issuedCode = coupon.code;
    expect(coupon).toMatchObject({
      issuedToSessionId: winnerSeat.sessionId,
      minBillAmount: '500.00',
      maxDiscountAmount: '200.00',
      discountType: 'PERCENT',
      discountValue: '50.00',
      redeemedAt: null,
      reversedAt: null,
    });
    expect(coupon.issuedForRoomId).not.toBeNull();
    // A code a guest can read aloud: GIFT-XXXX-XXXX, no look-alikes.
    expect(coupon.code).toMatch(/^GIFT-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  }, 30_000);

  it('PRIZE-04 concurrent payouts never exceed the daily budget or double-pay a room', async () => {
    // One coupon of room left in the day, two rooms finishing together.
    const issuedToday = await ctx.db.coupons.issuedBetween(
      new Date(0),
      new Date(Date.now() + 86_400_000),
    );
    const lastSlot = issuedToday.count + 1;
    const [first, second] = await Promise.all([
      ctx.db.coupons.issuePrize(
        prizeInput('room-race-a', winnerSeat.sessionId, winnerSeat.tableId, lastSlot),
      ),
      ctx.db.coupons.issuePrize(
        prizeInput('room-race-b', winnerSeat.sessionId, winnerSeat.tableId, lastSlot),
      ),
    ]);
    const issued = [first, second].filter((outcome) => outcome.reason === 'ISSUED');
    expect(issued).toHaveLength(1);
    expect([first, second].filter((outcome) => outcome.reason === 'BUDGET')).toHaveLength(1);

    // The same room asking five times at once is still one coupon.
    const sameRoom = await Promise.all(
      Array.from({ length: 5 }, () =>
        ctx.db.coupons.issuePrize(
          prizeInput('room-once', winnerSeat.sessionId, winnerSeat.tableId, 50),
        ),
      ),
    );
    expect(sameRoom.filter((outcome) => outcome.reason === 'ISSUED')).toHaveLength(1);
    expect(sameRoom.filter((outcome) => outcome.reason === 'DUPLICATE')).toHaveLength(4);
  });

  function prizeInput(roomId: string, sessionId: string, tableId: string, maxCount: number) {
    const now = new Date();
    return {
      roomId,
      tableId,
      sessionId,
      titleEn: 'Game night prize',
      titleBn: null,
      descriptionEn: null,
      descriptionBn: null,
      discountType: 'FLAT' as const,
      discountValue: '100.00',
      minBillAmount: '500.00',
      maxDiscountAmount: '200.00',
      validFrom: now,
      validTo: new Date(now.getTime() + 86_400_000),
      now,
      budget: { maxCount, maxPaisa: 100_000 },
    };
  }

  it('PRIZE-05 the coupon is capped, one-use and only for its own visit', async () => {
    // 50 % of ৳1 000 would be ৳500; the hard cap is ৳200.
    const bill = await billOf(winnerSeat);
    expect(bill.total).toBe('1000.00');

    const applied = await request(ctx.server)
      .post('/bills/coupon')
      .set(as(winnerSeat))
      .send({ code: issuedCode.toLowerCase() })
      .expect(200);
    expect(applied.body.coupon.discountAmount).toBe('200.00');
    expect(applied.body.bill).toMatchObject({ discountAmount: '200.00', total: '800.00' });

    // Somebody else's bill is refused, even with a valid code.
    const stranger = await seat('stranger-phone', 4);
    const notYours = await request(ctx.server)
      .post('/bills/coupon')
      .set(as(stranger))
      .send({ code: issuedCode })
      .expect(403);
    expect(notYours.body.code).toBe('COUPON_NOT_YOURS');

    // Nor can the till push it onto another visit's bill.
    const staffOnOtherBill = await request(ctx.server)
      .post(`/staff/bills/${(await billOf(stranger)).id}/coupon`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashierDiscount)
      .send({ code: issuedCode })
      .expect(403);
    expect(staffOnOtherBill.body.code).toBe('COUPON_NOT_YOURS');

    // And the second use is refused: one coupon, one bill, once.
    const twice = await request(ctx.server)
      .post('/bills/coupon')
      .set(as(winnerSeat))
      .send({ code: issuedCode })
      .expect(409);
    expect(twice.body.code).toBe('COUPON_ALREADY_USED');
  });

  it('PRIZE-06 a bill under the minimum cannot take the prize', async () => {
    const small = await seat('small-bill-phone', 1); // ৳250, below the ৳500 floor
    const partner = await seat('small-bill-partner');
    await playGame(small, partner);

    const coupon = (await ctx.db.coupons.listByTable(small.tableId))[0];
    expect(coupon).toBeDefined();

    const refused = await request(ctx.server)
      .post('/bills/coupon')
      .set(as(small))
      .send({ code: coupon!.code })
      .expect(422);
    expect(refused.body.code).toBe('COUPON_MIN_BILL_NOT_MET');
  }, 30_000);

  it('PRIZE-07 refunding the visit reverses the coupon for good', async () => {
    // Pay the discounted bill in cash and confirm it at the till.
    const cash = await request(ctx.server)
      .post('/payments')
      .set(as(winnerSeat))
      .set('X-Forwarded-For', uniqueIp())
      .set('Idempotency-Key', `idem_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`)
      .send({ method: 'CASH' })
      .expect(201);
    await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/cash-confirm`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', cashStepUp)
      .expect(200);

    const refund = await request(ctx.server)
      .post(`/staff/payments/${cash.body.id}/refund`)
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('Cookie', cashier.cookies)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('X-Step-Up-Token', refundStepUp)
      .send({ amount: '800.00', reason: 'guest paid twice' })
      .expect(200);
    expect(refund.body.amount).toBe('800.00');

    const coupons = await ctx.db.coupons.listByTable(winnerSeat.tableId);
    const used = coupons.find((coupon) => coupon.code === issuedCode);
    expect(used?.reversedAt).not.toBeNull();
    expect(used?.isActive).toBe(false);

    // A reversed coupon is dead, not merely "unused": it can never come back.
    const again = await request(ctx.server)
      .post('/bills/coupon')
      .set(as(winnerSeat))
      .send({ code: issuedCode })
      .expect(409);
    expect(['COUPON_ALREADY_USED', 'COUPON_EXPIRED']).toContain(again.body.code);
  }, 30_000);
});
