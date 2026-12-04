import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { AddressInfo } from 'node:net';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { createStaff, createTestApp, login, Session, TestContext } from './support/test-app';

/**
 * Realtime gateway: authentication, server-side room authorisation, per-socket
 * budget and origin checking. Everything here is what a malicious browser could
 * try; the happy path is one test.
 */
describe('realtime: socket authorisation and fan-out', () => {
  let ctx: TestContext;
  let baseUrl: string;
  const openSockets: Socket[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({}, { listen: true });
    const address = ctx.app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/rt`;
  });

  afterAll(async () => {
    for (const socket of openSockets) socket.disconnect();
    await ctx?.close();
  });

  function connect(auth: Record<string, unknown>, headers: Record<string, string> = {}): Socket {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      auth,
      extraHeaders: headers,
    });
    openSockets.push(socket);
    return socket;
  }

  function next<T>(socket: Socket, event: string, timeoutMs = 3000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${event}`)),
        timeoutMs,
      );
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  async function seat(): Promise<{ tableId: string; token: string }> {
    const table = await ctx.db.tables.create({
      number: Math.floor(Math.random() * 900) + 300,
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

  it('RT-01 a guest joins only its own table room and receives its order events', async () => {
    const { tableId, token } = await seat();
    const socket = connect({ sessionToken: token });

    const ready = await next<{ kind: string; tableId: string }>(socket, 'ready');
    expect(ready).toEqual({ kind: 'guest', tableId });

    // A waiter moving the order must reach this socket.
    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const waiter: Session = await login(ctx, waiterUser);

    const menuCategory = await ctx.db.categories.create({
      nameEn: 'RT',
      nameBn: 'আরটি',
      descriptionEn: null,
      descriptionBn: null,
      imageUrl: null,
      sortOrder: 0,
      isActive: true,
    });
    const item = await ctx.db.menuItems.create({
      categoryId: menuCategory.id,
      nameEn: 'Tea',
      nameBn: 'চা',
      descriptionEn: null,
      descriptionBn: null,
      price: '20.00',
      imageUrl: null,
      prepTimeMinutes: 3,
      station: 'BEVERAGE',
      isVeg: true,
      availableFrom: null,
      availableTo: null,
      sortOrder: 0,
    });

    const placed = await request(ctx.app.getHttpServer())
      .post('/orders')
      .set('X-Table-Session', token)
      .send({ items: [{ menuItemId: item.id, quantity: 1 }] })
      .expect(201);

    const statusEvent = next<{ orderId: string; status: string }>(socket, 'order.status');
    await request(ctx.app.getHttpServer())
      .post(`/staff/orders/${placed.body.id}/status`)
      .set('Authorization', `Bearer ${waiter.accessToken}`)
      .set('Cookie', waiter.cookies)
      .set('X-CSRF-Token', waiter.csrfToken)
      .send({ status: 'ACCEPTED' })
      .expect(200);

    expect(await statusEvent).toEqual({ orderId: placed.body.id, status: 'ACCEPTED' });
  }, 15000);

  it('RT-02 a forged session token is disconnected before any event', async () => {
    const socket = connect({ sessionToken: 'forged-token-value' });
    const error = await next<{ code: string }>(socket, 'error');
    expect(error.code).toBe('SESSION_INVALID');
    expect(socket.connected).toBe(false);
  }, 15000);

  it('RT-03 a client cannot subscribe itself to another room', async () => {
    const { token } = await seat();
    const socket = connect({ sessionToken: token });
    await next(socket, 'ready');

    // Subscribe before emitting: the refusal is delivered synchronously.
    const error = next<{ code: string }>(socket, 'error');
    const ack = await new Promise<{ ok: boolean; code: string }>((resolve) => {
      socket.emit('join', { room: 'kitchen' }, resolve);
    });
    expect(ack).toEqual({ ok: false, code: 'ROOM_FORBIDDEN' });
    expect((await error).code).toBe('ROOM_FORBIDDEN');
  }, 15000);

  it('RT-04 staff receive waiter calls; the service still enforces its own budget', async () => {
    const waiterUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const waiter: Session = await login(ctx, waiterUser);

    const socket = connect({ accessToken: waiter.accessToken });
    const ready = await next<{ kind: string; role: string }>(socket, 'ready');
    expect(ready).toEqual({ kind: 'staff', role: 'WAITER' });

    const { token } = await seat();
    const callEvent = next<{ reason: string }>(socket, 'waiter_call.created');
    await request(ctx.app.getHttpServer())
      .post('/waiter-calls')
      .set('X-Table-Session', token)
      .send({ reason: 'BILL' })
      .expect(201);

    expect((await callEvent).reason).toBe('BILL');
  }, 15000);

  it('RT-05 keepalives are validated and rate limited per socket', async () => {
    const { token } = await seat();
    const socket = connect({ sessionToken: token });
    await next(socket, 'ready');

    const ok = await new Promise<{ ok: boolean }>((resolve) =>
      socket.emit('keepalive', { t: 1 }, resolve),
    );
    expect(ok).toEqual({ ok: true });

    const malformed = await new Promise<{ ok: boolean }>((resolve) =>
      socket.emit('keepalive', { t: 'not-a-number' }, resolve),
    );
    expect(malformed).toEqual({ ok: false });

    const limited = next<{ code: string }>(socket, 'error');
    for (let index = 0; index < 40; index += 1) {
      await new Promise<void>((resolve) => socket.emit('keepalive', {}, () => resolve()));
    }
    expect((await limited).code).toBe('RATE_LIMITED');
  }, 20000);

  it('RT-06 an unlisted origin cannot open a socket', async () => {
    const { token } = await seat();
    const socket = connect({ sessionToken: token }, { Origin: 'https://evil.example' });
    const error = await next<{ code: string }>(socket, 'error');
    expect(error.code).toBe('ORIGIN_NOT_ALLOWED');
  }, 15000);
});
