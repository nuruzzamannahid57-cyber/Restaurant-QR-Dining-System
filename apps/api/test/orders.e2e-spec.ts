import request from 'supertest';
import { AuditService } from '../src/audit/audit.service';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { businessDateFor } from '../src/orders/orders.service';
import { createStaff, createTestApp, login, Session, TestContext } from './support/test-app';

/**
 * Ordering: rounds, snapshotting, ETA, the status machine, kitchen/floor role
 * boundaries, waiter calls and — the part that matters most — session isolation.
 */
describe('orders: rounds, kitchen queue, statuses and waiter calls', () => {
  let ctx: TestContext;
  let waiter: Session;
  let kitchen: Session;
  let categoryId: string;
  let biryaniId: string;
  let teaId: string;
  let sodaId: string;

  beforeAll(async () => {
    ctx = await createTestApp();

    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    waiter = await login(ctx, waiterUser);
    const kitchenUser = await createStaff(ctx, { role: 'KITCHEN', mfa: 'enrolled' });
    kitchen = await login(ctx, kitchenUser, { stepOffset: 1 });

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

    const biryani = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Biryani',
      nameBn: 'বিরিয়ানি',
      descriptionEn: null,
      descriptionBn: null,
      price: '320.00',
      imageUrl: null,
      prepTimeMinutes: 25,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });
    biryaniId = biryani.id;

    const tea = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Tea',
      nameBn: 'চা',
      descriptionEn: null,
      descriptionBn: null,
      price: '30.00',
      imageUrl: null,
      prepTimeMinutes: 5,
      station: 'BEVERAGE',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 1,
    });
    teaId = tea.id;

    const soda = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Sold out soda',
      nameBn: 'সোডা',
      descriptionEn: null,
      descriptionBn: null,
      price: '50.00',
      imageUrl: null,
      prepTimeMinutes: 2,
      station: 'BEVERAGE',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 2,
    });
    sodaId = soda.id;
    await ctx.db.menuItems.update(sodaId, { isAvailable: false });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  let tableNumber = 200;

  /** A table with a live guest session; returns the guest credential. */
  async function seat(): Promise<{ tableId: string; token: string }> {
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
    return { tableId: table.id, token };
  }

  function staffCall(session: Session, method: 'get' | 'post', path: string) {
    return request(ctx.server)
      [method](path)
      .set('Authorization', `Bearer ${session.accessToken}`)
      .set('Cookie', session.cookies)
      .set('X-CSRF-Token', session.csrfToken);
  }

  it('ORD-01 places a round with server-side prices and an ETA', async () => {
    const { token } = await seat();

    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.200')
      .send({
        items: [
          { menuItemId: biryaniId, quantity: 2 },
          { menuItemId: teaId, quantity: 1 },
        ],
      })
      .expect(201);

    expect(placed.body.orderNumber).toBe(1);
    expect(placed.body.roundNumber).toBe(1);
    expect(placed.body.status).toBe('PLACED');
    expect(placed.body.total).toBe('670.00'); // 320*2 + 30, computed by the server
    expect(placed.body.estimatedMinutes).toBeGreaterThanOrEqual(25);
    expect(placed.body.estimatedReadyAt).toBeTruthy();
    expect(placed.body.items[0].unitPrice).toBe('320.00');

    const queue = await staffCall(kitchen, 'get', '/kitchen/queue').expect(200);
    expect((queue.body.data as { id: string }[]).some((row) => row.id === placed.body.id)).toBe(
      true,
    );
  });

  it('ORD-02 a second round keeps the same order numbers sequence and increments the round', async () => {
    const { token } = await seat();
    const first = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.201')
      .send({ items: [{ menuItemId: teaId, quantity: 1 }] })
      .expect(201);
    const second = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.201')
      .send({ items: [{ menuItemId: teaId, quantity: 3 }], notes: 'extra sugar' })
      .expect(201);

    expect(second.body.roundNumber).toBe(2);
    expect(second.body.orderNumber).toBe(first.body.orderNumber + 1);
    expect(second.body.notes).toBe('extra sugar');

    const current = await request(ctx.server)
      .get('/orders/current')
      .set('X-Table-Session', token)
      .expect(200);
    expect((current.body.data as unknown[]).length).toBe(2);
  });

  it('ORD-03 refuses unavailable dishes, foreign spice levels and unlinked add-ons', async () => {
    const { token } = await seat();

    const soldOut = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.202')
      .send({ items: [{ menuItemId: sodaId, quantity: 1 }] })
      .expect(409);
    expect(soldOut.body.code).toBe('MENU_ITEM_UNAVAILABLE');

    const spicy = await ctx.db.spicyOptions.create({
      menuItemId: biryaniId,
      nameEn: 'Hot',
      nameBn: 'ঝাল',
      sortOrder: 0,
      isDefault: false,
    });

    // A spice level that belongs to another dish is refused, not silently applied.
    await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.202')
      .send({ items: [{ menuItemId: teaId, quantity: 1, spicyOptionId: spicy.id }] })
      .expect(422);

    const addOn = await ctx.db.addOns.create({
      nameEn: 'Extra rice',
      nameBn: 'বাড়তি ভাত',
      price: '60.00',
    });
    await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.202')
      .send({ items: [{ menuItemId: biryaniId, quantity: 1, addOnIds: [addOn.id] }] })
      .expect(409);

    await ctx.db.addOns.linkToItem(biryaniId, addOn.id);
    const withAddOn = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.202')
      .send({
        items: [
          { menuItemId: biryaniId, quantity: 1, spicyOptionId: spicy.id, addOnIds: [addOn.id] },
        ],
      })
      .expect(201);
    expect(withAddOn.body.total).toBe('380.00');
    expect(withAddOn.body.items[0].spicyLabel).toBe('Hot');

    const empty = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.202')
      .send({ items: [] })
      .expect(422);
    expect(empty.body.code).toBe('VALIDATION_FAILED');
  });

  it('ORD-04 IDOR: an order is invisible to another table and to anonymous callers', async () => {
    const mine = await seat();
    const theirs = await seat();

    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', mine.token)
      .set('X-Forwarded-For', '198.51.100.203')
      .send({ items: [{ menuItemId: teaId, quantity: 1 }] })
      .expect(201);

    await request(ctx.server)
      .get(`/orders/${placed.body.id}`)
      .set('X-Table-Session', theirs.token)
      .expect(404);

    await request(ctx.server).get(`/orders/${placed.body.id}`).expect(401);
    await request(ctx.server).get('/orders/current').expect(401);

    // Staff, by contrast, may read any order — that is their job.
    const asStaff = await staffCall(waiter, 'get', `/staff/orders/${placed.body.id}`).expect(200);
    expect(asStaff.body.id).toBe(placed.body.id);
  });

  it('ORD-05 the status machine is linear, role-aware and cancelling needs a reason', async () => {
    const { token } = await seat();
    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.204')
      .send({ items: [{ menuItemId: teaId, quantity: 1 }] })
      .expect(201);

    // PLACED → SERVED skips the kitchen: refused.
    const skip = await staffCall(waiter, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'SERVED' })
      .expect(409);
    expect(skip.body.code).toBe('ORDER_INVALID_TRANSITION');

    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'ACCEPTED' })
      .expect(200);

    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'COOKING' })
      .expect(200);

    // The kitchen does not serve.
    const serveByKitchen = await staffCall(
      kitchen,
      'post',
      `/staff/orders/${placed.body.id}/status`,
    )
      .send({ status: 'SERVED' })
      .expect(403);
    expect(serveByKitchen.body.code).toBe('FORBIDDEN');

    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'READY' })
      .expect(200);

    const served = await staffCall(waiter, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'SERVED' })
      .expect(200);
    expect(served.body.status).toBe('SERVED');

    // Nothing leaves SERVED.
    await staffCall(waiter, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'CANCELLED', reason: 'too late' })
      .expect(409);

    const second = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.204')
      .send({ items: [{ menuItemId: teaId, quantity: 1 }] })
      .expect(201);

    const noReason = await staffCall(waiter, 'post', `/staff/orders/${second.body.id}/status`)
      .send({ status: 'CANCELLED' })
      .expect(422);
    expect(noReason.body.code).toBe('VALIDATION_FAILED');

    const cancelled = await staffCall(waiter, 'post', `/staff/orders/${second.body.id}/status`)
      .send({ status: 'CANCELLED', reason: 'guest changed mind' })
      .expect(200);
    expect(cancelled.body.status).toBe('CANCELLED');

    const events = await ctx.db.orders.listStatusEvents(second.body.id);
    expect(events.map((event) => event.toStatus)).toEqual(['PLACED', 'CANCELLED']);
  });

  it('ORD-06 the kitchen adjusts the ETA; the floor cannot', async () => {
    const { token } = await seat();
    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.205')
      .send({ items: [{ menuItemId: biryaniId, quantity: 1 }] })
      .expect(201);

    await staffCall(waiter, 'post', `/staff/orders/${placed.body.id}/eta`)
      .send({ estimatedMinutes: 30 })
      .expect(403);

    const adjusted = await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/eta`)
      .send({ estimatedMinutes: 40, note: 'grill is busy' })
      .expect(200);
    expect(adjusted.body.estimatedMinutes).toBe(40);

    // The guest sees the new estimate.
    const guestView = await request(ctx.server)
      .get(`/orders/${placed.body.id}`)
      .set('X-Table-Session', token)
      .expect(200);
    expect(guestView.body.estimatedMinutes).toBe(40);

    const auditor = ctx.app.get(AuditService);
    const audit = await auditor.list({ limit: 50 });
    expect(
      audit.data.some(
        (row) => row.action === 'order.eta_adjust' && row.entityId === placed.body.id,
      ),
    ).toBe(true);
  });

  it('ORD-07 a single item can be tracked separately without moving the order', async () => {
    const { token } = await seat();
    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.206')
      .send({
        items: [
          { menuItemId: teaId, quantity: 1 },
          { menuItemId: biryaniId, quantity: 1 },
        ],
      })
      .expect(201);

    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/status`)
      .send({ status: 'ACCEPTED' })
      .expect(200);

    const firstItemId = placed.body.items[0].id as string;
    // The tea is done before the biryani: the item walks its own status path.
    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/items/${firstItemId}/status`)
      .send({ status: 'COOKING' })
      .expect(200);
    const updated = await staffCall(
      kitchen,
      'post',
      `/staff/orders/${placed.body.id}/items/${firstItemId}/status`,
    )
      .send({ status: 'READY' })
      .expect(200);
    expect(updated.body.status).toBe('READY');

    // Skipping COOKING on an item is refused exactly like it is on an order.
    const secondItemId = placed.body.items[1].id as string;
    await staffCall(kitchen, 'post', `/staff/orders/${placed.body.id}/items/${secondItemId}/status`)
      .send({ status: 'READY' })
      .expect(409);

    const order = await staffCall(waiter, 'get', `/staff/orders/${placed.body.id}`).expect(200);
    expect(order.body.status).toBe('ACCEPTED');
    const items = order.body.items as { id: string; status: string }[];
    expect(items.find((item) => item.id === firstItemId)?.status).toBe('READY');
  });

  it('ORD-08 waiter calls are limited per session and move through ack → done', async () => {
    const { token } = await seat();

    const call = await request(ctx.server)
      .post('/waiter-calls')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.207')
      .send({ reason: 'WATER' })
      .expect(201);
    expect(call.body.status).toBe('PENDING');

    const open = await staffCall(waiter, 'get', '/staff/waiter-calls').expect(200);
    expect((open.body.data as { id: string }[]).some((row) => row.id === call.body.id)).toBe(true);

    const acked = await staffCall(waiter, 'post', `/staff/waiter-calls/${call.body.id}/ack`).expect(
      200,
    );
    expect(acked.body.status).toBe('ACKED');

    const done = await staffCall(waiter, 'post', `/staff/waiter-calls/${call.body.id}/done`).expect(
      200,
    );
    expect(done.body.status).toBe('DONE');

    // Acking a closed call is a conflict, not a silent success.
    await staffCall(waiter, 'post', `/staff/waiter-calls/${call.body.id}/ack`).expect(409);

    // The per-session budget is three calls in ten minutes.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await request(ctx.server)
        .post('/waiter-calls')
        .set('X-Table-Session', token)
        .set('X-Forwarded-For', '198.51.100.208')
        .send({ reason: 'CUTLERY' })
        .expect(201);
    }
    const limited = await request(ctx.server)
      .post('/waiter-calls')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.209')
      .send({ reason: 'BILL' })
      .expect(429);
    expect(limited.body.code).toBe('WAITER_CALL_LIMITED');
  });

  it('ORD-10 a bill built from ৳0.10 and ৳0.20 lines totals exactly ৳0.50', async () => {
    const cheap = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Candy',
      nameBn: 'ক্যান্ডি',
      descriptionEn: null,
      descriptionBn: null,
      price: '0.10',
      imageUrl: null,
      prepTimeMinutes: 1,
      station: 'MAIN',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 5,
    });
    const gum = await ctx.db.menuItems.create({
      categoryId,
      nameEn: 'Gum',
      nameBn: 'গাম',
      descriptionEn: null,
      descriptionBn: null,
      price: '0.20',
      imageUrl: null,
      prepTimeMinutes: 1,
      station: 'MAIN',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 6,
    });

    const { token } = await seat();
    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', '198.51.100.210')
      .send({
        items: [
          { menuItemId: cheap.id, quantity: 3 },
          { menuItemId: gum.id, quantity: 1 },
        ],
      })
      .expect(201);

    // 3 × 0.10 + 1 × 0.20: 0.6000000000000001 with floats, 0.50 with paisa.
    expect(placed.body.total).toBe('0.50');

    const reread = await request(ctx.server)
      .get(`/orders/${placed.body.id}`)
      .set('X-Table-Session', token)
      .expect(200);
    expect(reread.body.total).toBe('0.50');
  });

  it('ORD-09 business dates follow the venue clock, not UTC', () => {
    // 2026-03-14T20:00Z is already 02:00 on the 15th in Dhaka.
    expect(businessDateFor(new Date('2026-03-14T20:00:00.000Z')).toISOString()).toBe(
      '2026-03-15T00:00:00.000Z',
    );
    expect(businessDateFor(new Date('2026-03-14T17:59:00.000Z')).toISOString()).toBe(
      '2026-03-14T00:00:00.000Z',
    );
    expect(categoryId).toBeTruthy();
  });
});
