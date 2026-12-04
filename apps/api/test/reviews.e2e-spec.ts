import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  TestContext,
} from './support/test-app';

/**
 * Reviews (step 5b): the session token is the authorization boundary, and only a
 * moderated, PUBLISHED review is visible to the public menu.
 */
describe('reviews: ownership, moderation and visibility', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let waiterUser: StaffFixture;
  let waiter: Session;
  let itemId: string;
  let otherItemId: string;
  let tableNumber = 1400;
  let ipCounter = 1;
  const uniqueIp = () => `198.51.100.${150 + (ipCounter++ % 90)}`;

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
    const base = {
      categoryId: category.id,
      nameBn: 'খাবার',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      prepTimeMinutes: 10,
      station: 'MAIN' as const,
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    };
    const first = await ctx.db.menuItems.create({ ...base, nameEn: 'Biryani', price: '300.00' });
    const second = await ctx.db.menuItems.create({
      ...base,
      nameEn: 'Kebab',
      price: '200.00',
      sortOrder: 1,
    });
    itemId = first.id;
    otherItemId = second.id;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function seated(menuItemIds: string[]): Promise<{ token: string; sessionId: string }> {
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
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .send({ items: menuItemIds.map((id) => ({ menuItemId: id, quantity: 1 })) })
      .expect(201);
    return { token, sessionId: session.id };
  }

  function review(token: string, menuItemId: string, rating = 5, comment = 'Lovely') {
    return request(ctx.server)
      .post('/reviews')
      .set('X-Table-Session', token)
      .set('X-Forwarded-For', uniqueIp())
      .send({ menuItemId, rating, comment });
  }

  it('RV-01 a guest can review a dish they ordered, and it starts pending', async () => {
    const { token } = await seated([itemId]);
    const created = await review(token, itemId).expect(201);
    expect(created.body.status).toBe('PENDING');

    // Nothing shows on the public menu until moderation publishes it.
    const publicList = await request(ctx.server).get(`/menu/items/${itemId}/reviews`).expect(200);
    expect(publicList.body.items).toHaveLength(0);
  });

  it('RV-02 a guest cannot review a dish from another table’s order', async () => {
    const { token } = await seated([itemId]);
    const notMine = await review(token, otherItemId).expect(422);
    expect(notMine.body.code).toBe('REVIEW_NOT_ALLOWED');
  });

  it('RV-03 the same dish cannot be reviewed twice from one session', async () => {
    const { token } = await seated([itemId, otherItemId]);
    await review(token, itemId).expect(201);
    const duplicate = await review(token, itemId, 1, 'Actually awful').expect(409);
    expect(duplicate.body.code).toBe('REVIEW_ALREADY_SUBMITTED');
  });

  it('RV-04 reading another session’s review is an IDOR, not a look-up', async () => {
    const mine = await seated([itemId]);
    const theirs = await seated([itemId]);
    const created = await review(mine.token, itemId).expect(201);

    const stolen = await request(ctx.server)
      .get(`/reviews/${created.body.id}`)
      .set('X-Table-Session', theirs.token)
      .set('X-Forwarded-For', uniqueIp())
      .expect(404);
    expect(stolen.body.code).toBe('NOT_FOUND');

    // The owner can read it back.
    const own = await request(ctx.server)
      .get(`/reviews/${created.body.id}`)
      .set('X-Table-Session', mine.token)
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);
    expect(own.body.id).toBe(created.body.id);

    // And `mine` never lists anybody else's.
    const list = await request(ctx.server)
      .get('/reviews/mine')
      .set('X-Table-Session', theirs.token)
      .set('X-Forwarded-For', uniqueIp())
      .expect(200);
    expect(list.body.items.map((row: { id: string }) => row.id)).not.toContain(created.body.id);
  });

  it('RV-05 a hidden review disappears from the menu', async () => {
    const { token } = await seated([itemId]);
    const created = await review(token, itemId).expect(201);

    // Publish: it appears.
    await request(ctx.server)
      .post(`/staff/reviews/${created.body.id}/moderate`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ action: 'PUBLISH' })
      .expect(200);

    const visible = await request(ctx.server).get(`/menu/items/${itemId}/reviews`).expect(200);
    expect(visible.body.items.map((row: { id: string }) => row.id)).toContain(created.body.id);

    // Hide: gone, everywhere.
    await request(ctx.server)
      .post(`/staff/reviews/${created.body.id}/moderate`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ action: 'HIDE', reason: 'abusive language' })
      .expect(200);

    const hidden = await request(ctx.server).get(`/menu/items/${itemId}/reviews`).expect(200);
    expect(hidden.body.items.map((row: { id: string }) => row.id)).not.toContain(created.body.id);

    const audit = await ctx.db.audit.list({ action: 'review.hidden', limit: 5 });
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(audit[0]?.metadata).toBeDefined();
  });

  it('RV-06 moderation is ADMIN-only, and the queue shows what is pending', async () => {
    const { token } = await seated([itemId]);
    const created = await review(token, itemId).expect(201);

    const forbidden = await request(ctx.server)
      .post(`/staff/reviews/${created.body.id}/moderate`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .send({ action: 'PUBLISH' })
      .expect(403);
    expect(forbidden.body.code).toBe('FORBIDDEN');

    const queue = await request(ctx.server)
      .get('/staff/reviews?status=PENDING')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .expect(200);
    expect(queue.body.items.map((row: { id: string }) => row.id)).toContain(created.body.id);
  });

  it('RV-07 an anonymous review never exposes the name it was given', async () => {
    const { token } = await seated([itemId]);
    const created = await request(ctx.server)
      .post('/reviews')
      .set('X-Table-Session', token)
      .send({
        menuItemId: itemId,
        rating: 4,
        comment: 'Fine',
        isAnonymous: true,
        customerName: 'Rahim',
      })
      .expect(201);

    expect(created.body.customerName).toBeNull();
    const row = await ctx.db.reviews.byId(created.body.id as string);
    expect(row?.customerName).toBeNull();
  });
});
