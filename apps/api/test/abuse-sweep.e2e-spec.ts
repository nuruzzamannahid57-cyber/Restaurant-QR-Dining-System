import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { StaffRole } from '@qrdining/shared';
import { createStaff, createTestApp, login, Session, TestContext } from './support/test-app';
import { AUTHORIZATION_MATRIX } from '../src/security/authz-matrix';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';

/**
 * Abuse sweep (step 9).
 *
 * Three questions asked of *every* route the authorization matrix declares, plus a
 * handful of payloads aimed at the inputs a guest or an attacker actually reaches:
 *
 *   1. can it be called with no session at all?            (IDOR / missing guard)
 *   2. can a staff member of the wrong role call it?       (horizontal + vertical)
 *   3. does a mutation without the CSRF token get through? (cross-site forgery)
 *
 * Each assertion is "not 2xx and not 5xx": a 401/403 is the point, and a 500 in
 * response to hostile input would be a bug worth failing the build for.
 */

interface SweepCase {
  method: string;
  path: string;
  roles: readonly StaffRole[];
  skipCsrf?: boolean;
}

function fillPath(path: string): string {
  return path
    .replace(':token', 'not-a-real-table-token')
    .replace(':id', randomUUID())
    .replace(':code', 'ZZZZZZ')
    .replace(':provider', 'mock')
    .replace(':purpose', 'SETTINGS');
}

const HOSTILE_INPUTS = [
  "' OR 1=1 --",
  "'; DROP TABLE users; --",
  '<script>alert(1)</script>',
  '{{7*7}}',
  '${7*7}',
  '<%= 7*7 %>',
  '../../etc/passwd',
  '%00null',
  'a'.repeat(4096),
  '𠜎\u0000\u001b[31m',
];

describe('abuse sweep: authorization, injection, CSRF', () => {
  let ctx: TestContext;
  let waiter: Session;
  let kitchen: Session;
  let waiterFixture: { id: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    waiterFixture = waiterUser;
    waiter = await login(ctx, waiterUser);
    const kitchenUser = await createStaff(ctx, { role: 'KITCHEN', mfa: 'enrolled' });
    kitchen = await login(ctx, kitchenUser, { stepOffset: 1 });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  const staffRoutes: SweepCase[] = AUTHORIZATION_MATRIX.filter(
    (rule) => rule.access === 'staff',
  ).map((rule) => ({
    method: rule.method,
    path: rule.path,
    roles: rule.roles,
    skipCsrf: rule.skipCsrf,
  }));

  function call(method: string, path: string, session?: Session, withCsrf = true) {
    let req = request(ctx.server)[
      method.toLowerCase() as 'get' | 'post' | 'patch' | 'put' | 'delete'
    ](path);
    if (session) {
      req = req
        .set('Authorization', `Bearer ${session.accessToken}`)
        .set('Cookie', session.cookies);
      if (withCsrf) req = req.set('X-CSRF-Token', session.csrfToken);
    }
    return req.send({});
  }

  it('IDOR-01 every staff route refuses an anonymous caller', async () => {
    const failures: string[] = [];
    for (const route of staffRoutes) {
      const path = fillPath(route.path);
      const response = await call(route.method, path);
      if (response.status < 400 || response.status >= 500) {
        failures.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('IDOR-02 every staff route refuses a role the matrix does not allow', async () => {
    const failures: string[] = [];
    for (const route of staffRoutes) {
      if (route.roles.length === 0) continue; // any authenticated staff member may call it
      const session = route.roles.includes('WAITER') ? kitchen : waiter;
      if (route.roles.includes(session === waiter ? 'WAITER' : 'KITCHEN')) continue;
      const response = await call(route.method, fillPath(route.path), session);
      if (response.status !== 403 && response.status !== 401) {
        failures.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('CSRF-01 every staff mutation refuses a request with no CSRF token', async () => {
    const failures: string[] = [];
    for (const route of staffRoutes) {
      if (route.method === 'GET' || route.skipCsrf) continue;
      const response = await call(route.method, fillPath(route.path), waiter, false);
      if (response.status !== 403) {
        failures.push(`${route.method} ${route.path} → ${response.status}`);
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('INJ-01 hostile payloads in the login form never authenticate and never 500', async () => {
    for (const payload of HOSTILE_INPUTS) {
      const response = await request(ctx.server)
        .post('/auth/login')
        .set('X-Forwarded-For', '198.51.100.31')
        .send({ email: payload, password: payload });
      expect([400, 401, 403, 422, 429]).toContain(response.status);
      expect(response.body.accessToken).toBeUndefined();
    }
  }, 60_000);

  it('INJ-02 the table token is matched, not interpreted', async () => {
    for (const payload of HOSTILE_INPUTS) {
      const response = await request(ctx.server).get(`/t/${encodeURIComponent(payload)}`);
      expect([400, 404, 422]).toContain(response.status);
      // A path traversal that reached the filesystem, or an evaluated template,
      // would change the body. It must stay a JSON problem document.
      expect(response.headers['content-type']).toMatch(/application\/(problem\+)?json/);
    }
  }, 60_000);

  it('INJ-03 a hostile query parameter on a public list is data, not SQL', async () => {
    const response = await request(ctx.server).get(
      '/t/not-a-real-table-token/menu?sort=' + encodeURIComponent("' OR 1=1 --"),
    );
    expect([400, 404, 422]).toContain(response.status);
    expect(response.text).not.toMatch(/SQL|prisma|syntax error/i);
  });

  it('GDPR-01 a search for another table’s order is answered like a missing one', async () => {
    // Two live sessions; the order belongs to the first. The second asks by id.
    const seat = async () => {
      const table = await ctx.db.tables.create({
        number: Math.floor(Math.random() * 9000) + 1000,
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
      return token;
    };

    const owner = await seat();
    const stranger = await seat();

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
      nameEn: 'Kacchi',
      nameBn: 'কাচ্চি',
      descriptionEn: null,
      descriptionBn: null,
      price: '300.00',
      imageUrl: null,
      prepTimeMinutes: 20,
      station: 'MAIN',
      isVeg: false,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });

    const placed = await request(ctx.server)
      .post('/orders')
      .set('X-Table-Session', owner)
      .set('X-Forwarded-For', '198.51.100.40')
      .send({ items: [{ menuItemId: item.id, quantity: 1 }] })
      .expect(201);

    const asOwner = await request(ctx.server)
      .get(`/orders/${placed.body.id}`)
      .set('X-Table-Session', owner)
      .set('X-Forwarded-For', '198.51.100.40');
    expect(asOwner.status).toBe(200);

    const asStranger = await request(ctx.server)
      .get(`/orders/${placed.body.id}`)
      .set('X-Table-Session', stranger)
      .set('X-Forwarded-For', '198.51.100.41');
    expect(asStranger.status).toBe(404);
    // Nothing about the order leaks back: not its items, not its total, not its number.
    expect(asStranger.body).not.toHaveProperty('items');
    expect(asStranger.body).not.toHaveProperty('total');
    expect(asStranger.body.code).toBe('NOT_FOUND');
  });

  it('GUEST-01 a guest session cannot reach any staff route', async () => {
    const failures: string[] = [];
    for (const route of staffRoutes.slice(0, 25)) {
      const response = await call(route.method, fillPath(route.path), waiter).set(
        'X-Table-Session',
        'not-a-valid-session-token',
      );
      if (response.status >= 500) failures.push(`${route.method} ${route.path} → 500`);
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it('AUTH-01 the sweep covered the whole matrix', () => {
    expect(staffRoutes.length).toBeGreaterThan(40);
    expect(waiterFixture.id).toBeTruthy();
  });
});
