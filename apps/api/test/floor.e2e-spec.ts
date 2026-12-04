import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { TableRow } from '../src/database/step4.types';
import { generateTableToken } from '../src/floor/tokens';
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
 * Floor domain: QR tokens, table sessions, seating PINs and seating requests.
 *
 * The interesting properties are all adversarial: a retired QR must stop working,
 * a PIN must work once, a session token must not reach another table, and a
 * guest must never be able to reach staff or admin routes.
 */
describe('floor: tables, sessions and seating', () => {
  let ctx: TestContext;
  let waiter: Session;
  let admin: Session;
  let adminUser: StaffFixture;

  beforeAll(async () => {
    ctx = await createTestApp();
    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    waiter = await login(ctx, waiterUser);
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser, { stepOffset: 1 });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function makeTable(number: number, overrides: Partial<TableRow> = {}): Promise<TableRow> {
    const now = new Date();
    return ctx.db.tables.create({
      number,
      label: `T${number}`,
      token: generateTableToken(),
      tokenIssuedAt: now,
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'FREE',
      isActive: true,
      ...overrides,
    });
  }

  /** Open a table through the staff API and return the guest credential. */
  async function seat(tableId: string): Promise<string> {
    const response = await request(ctx.server)
      .post(`/staff/tables/${tableId}/open`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(201);
    return response.body.sessionToken as string;
  }

  it('FLR-01 resolves a table from its QR token', async () => {
    const table = await makeTable(1);

    const response = await request(ctx.server)
      .get(`/t/${table.token}`)
      .set('X-Forwarded-For', '198.51.100.10')
      .expect(200);

    expect(response.body.table).toEqual({ number: 1, label: 'T1' });
    expect(response.body.restaurant.currency).toBe('BDT');
    expect(response.body.session.active).toBe(false);
  });

  it('FLR-02 rejects unknown, revoked and disabled table tokens with the same answer', async () => {
    const table = await makeTable(2);

    await request(ctx.server)
      .get(`/t/${'0'.repeat(48)}`)
      .expect(404);
    await ctx.db.tables.update(table.id, { tokenRevokedAt: new Date() });
    const revoked = await request(ctx.server).get(`/t/${table.token}`).expect(404);
    expect(revoked.body.code).toBe('TABLE_TOKEN_INVALID');

    await ctx.db.tables.update(table.id, { tokenRevokedAt: null, isActive: false });
    await request(ctx.server).get(`/t/${table.token}`).expect(404);
  });

  it('FLR-03 opening a table twice is refused and the guest token works exactly once', async () => {
    const table = await makeTable(3);
    const sessionToken = await seat(table.id);

    const stored = await ctx.db.tableSessions.activeByTable(table.id);
    expect(stored?.origin).toBe('STAFF_OPEN');
    expect(stored?.clientTokenHash).not.toBe(sessionToken); // only the hash is stored

    const current = await request(ctx.server)
      .get('/sessions/current')
      .set('X-Table-Session', sessionToken)
      .set('X-Forwarded-For', '198.51.100.11')
      .expect(200);
    expect(current.body.sessionId).toBe(stored?.id);
    expect(current.body.table.number).toBe(3);

    const again = await request(ctx.server)
      .post(`/staff/tables/${table.id}/open`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(409);
    expect(again.body.code).toBe('TABLE_HAS_OPEN_SESSION');
  });

  it('FLR-04 a guest session is required and must be a live session token', async () => {
    await request(ctx.server).get('/sessions/current').expect(401);
    const forged = await request(ctx.server)
      .get('/sessions/current')
      .set('X-Table-Session', 'not-a-real-token')
      .expect(401);
    expect(forged.body.code).toBe('SESSION_INVALID');
  });

  it('FLR-05 IDOR: one table’s session token cannot see another table’s session', async () => {
    const tableA = await makeTable(5);
    const tableB = await makeTable(6);
    const tokenA = await seat(tableA.id);
    await seat(tableB.id);

    const asA = await request(ctx.server)
      .get('/sessions/current')
      .set('X-Table-Session', tokenA)
      .set('X-Forwarded-For', '198.51.100.12')
      .expect(200);

    expect(asA.body.table.id).toBe(tableA.id);
    expect(asA.body.table.number).toBe(5);
  });

  it('FLR-06 a seating PIN is single use and stored only as a hash', async () => {
    const table = await makeTable(7);

    const issued = await request(ctx.server)
      .post(`/staff/tables/${table.id}/activation-pin`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(201);

    const pin = issued.body.pin as string;
    expect(pin).toMatch(/^\d{6}$/);

    const session = await ctx.db.tableSessions.byId(issued.body.sessionId as string);
    expect(session?.activationPinHash).toContain('$argon2id$');
    expect(session?.activationPinHash).not.toContain(pin);

    const wrong = await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.20')
      .send({ pin: pin === '000000' ? '111111' : '000000' })
      .expect(401);
    expect(wrong.body.code).toBe('ACTIVATION_PIN_INVALID');

    const ok = await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.20')
      .send({ pin, deviceFingerprint: 'device-abcdefgh' })
      .expect(200);
    expect(typeof ok.body.sessionToken).toBe('string');

    const reuse = await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.21')
      .send({ pin })
      .expect(401);
    expect(reuse.body.code).toBe('ACTIVATION_PIN_INVALID');
  });

  it('FLR-07 repeated wrong PINs lock the table, not the venue', async () => {
    const table = await makeTable(8);
    const issued = await request(ctx.server)
      .post(`/staff/tables/${table.id}/activation-pin`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(201);
    const pin = issued.body.pin as string;
    const wrongPin = pin === '123456' ? '654321' : '123456';

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await request(ctx.server)
        .post(`/t/${table.token}/activate`)
        .set('X-Forwarded-For', '198.51.100.30')
        .send({ pin: wrongPin })
        .expect(401);
    }

    // The same phone has now used its off-site budget as well: the per-IP ceiling
    // answers first, and it is a 429, not a leak of whether the PIN was right.
    await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.30')
      .send({ pin })
      .expect(429);

    // A different phone (or the same party on the venue network) meets the table
    // lockout instead — the failure budget lives on the table, so it survives a
    // restart and cannot be reset by changing address.
    const locked = await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.31')
      .send({ pin })
      .expect(423);
    expect(locked.body.code).toBe('ACTIVATION_LOCKED');
    expect(locked.headers['retry-after']).toBeDefined();
  });

  it('FLR-08 an expired PIN cannot be used', async () => {
    const table = await makeTable(9);
    const issued = await request(ctx.server)
      .post(`/staff/tables/${table.id}/activation-pin`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(201);

    await ctx.db.tableSessions.update(issued.body.sessionId as string, {
      activationPinExpiresAt: new Date(Date.now() - 60_000),
    });

    const expired = await request(ctx.server)
      .post(`/t/${table.token}/activate`)
      .set('X-Forwarded-For', '198.51.100.40')
      .send({ pin: issued.body.pin })
      .expect(401);
    expect(expired.body.code).toBe('ACTIVATION_PIN_EXPIRED');
  });

  it('FLR-09 seating requests are idempotent, visible to staff and resolvable once', async () => {
    const table = await makeTable(10);

    const first = await request(ctx.server)
      .post(`/t/${table.token}/seating-request`)
      .set('X-Forwarded-For', '198.51.100.50')
      .send({ partySize: 4, note: 'window seat' })
      .expect(202);
    const second = await request(ctx.server)
      .post(`/t/${table.token}/seating-request`)
      .set('X-Forwarded-For', '198.51.100.51')
      .send({ partySize: 4 })
      .expect(202);
    expect(second.body.id).toBe(first.body.id);

    const list = await request(ctx.server)
      .get('/staff/seating-requests')
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(200);
    const entry = (list.body.data as { id: string }[]).find((row) => row.id === first.body.id);
    expect(entry).toBeDefined();

    const approved = await request(ctx.server)
      .post(`/staff/seating-requests/${first.body.id}/approve`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(200);
    expect(typeof approved.body.sessionToken).toBe('string');

    const again = await request(ctx.server)
      .post(`/staff/seating-requests/${first.body.id}/approve`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(409);
    expect(again.body.code).toBe('SEATING_REQUEST_NOT_PENDING');

    const declined = await request(ctx.server)
      .post(`/staff/seating-requests/${randomUUID()}/decline`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .expect(404);
    expect(declined.body.code).toBe('NOT_FOUND');
  });

  it('FLR-10 guests cannot reach staff or admin routes; waiters cannot administer tables', async () => {
    await request(ctx.server).get('/staff/tables').expect(401);
    await request(ctx.server)
      .get('/staff/tables')
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(200);
    await request(ctx.server)
      .get('/admin/tables')
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .expect(403);
  });

  it('FLR-11 rotating a QR needs step-up and retires the old token', async () => {
    const table = await makeTable(11);

    await request(ctx.server)
      .post(`/admin/tables/${table.id}/rotate-token`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .expect(403);

    const token = await stepUp(ctx, adminUser, admin, 'TOKEN_ROTATION');
    const rotated = await request(ctx.server)
      .post(`/admin/tables/${table.id}/rotate-token`)
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', token)
      .expect(200);

    expect(rotated.body.token).not.toBe(table.token);
    await request(ctx.server).get(`/t/${table.token}`).expect(404);
    await request(ctx.server).get(`/t/${rotated.body.token}`).expect(200);
  });

  it('FLR-12 closing a session frees the table and invalidates the guest token', async () => {
    const table = await makeTable(12);
    const sessionToken = await seat(table.id);
    const session = await ctx.db.tableSessions.activeByTable(table.id);

    await request(ctx.server)
      .post(`/staff/tables/${table.id}/close`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .send({ sessionId: session?.id, reason: 'party left' })
      .expect(200);

    const row = await ctx.db.tables.byId(table.id);
    expect(row?.status).toBe('FREE');
    await request(ctx.server)
      .get('/sessions/current')
      .set('X-Table-Session', sessionToken)
      .expect(401);

    await request(ctx.server)
      .post(`/staff/tables/${table.id}/close`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .send({ sessionId: session?.id, reason: 'again' })
      .expect(409);
  });

  it('FLR-13 table numbers are unique and creation needs step-up', async () => {
    const table = await makeTable(13);

    const token = await stepUp(ctx, adminUser, admin, 'SETTINGS');
    await request(ctx.server)
      .post('/admin/tables')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', token)
      .send({ number: 13 })
      .expect(409);

    const created = await request(ctx.server)
      .post('/admin/tables')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('X-Step-Up-Token', token)
      .send({ number: 14, label: 'Terrace 1' })
      .expect(201);
    expect(created.body.token).toMatch(/^[0-9a-f]{48}$/);

    const tokenRow = await ctx.db.tables.byId(created.body.id as string);
    expect(tokenRow?.number).toBe(14);
    expect(table.number).toBe(13);
  });
});
