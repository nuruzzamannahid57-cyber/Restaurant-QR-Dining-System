import { io, Socket } from 'socket.io-client';
import { AddressInfo } from 'node:net';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { createStaff, createTestApp, login, TestContext } from './support/test-app';

/**
 * Games over `/rt`. The gateway owns authentication and the per-socket budget;
 * the game rules still live in the service, so a socket client gets exactly the
 * same answers an HTTP client would — including the refusals.
 */
describe('games over the realtime gateway', () => {
  let ctx: TestContext;
  let baseUrl: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({}, { listen: true });
    const address = ctx.app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}/rt`;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.disconnect();
    await ctx?.close();
  });

  function connect(auth: Record<string, unknown>): Socket {
    const socket = io(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      auth,
    });
    sockets.push(socket);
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

  function ready(socket: Socket): Promise<void> {
    return next<unknown>(socket, 'ready').then(() => undefined);
  }

  function emit<T>(socket: Socket, event: string, payload: unknown): Promise<T> {
    return socket.timeout(4000).emitWithAck(event, payload) as Promise<T>;
  }

  async function seat(): Promise<{ tableId: string; token: string }> {
    const table = await ctx.db.tables.create({
      number: Math.floor(Math.random() * 900) + 400,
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

  interface Ack {
    ok: boolean;
    code?: string;
    data?: Record<string, unknown>;
  }

  it('SOCK-01 creates, joins and plays a room, fanning every move to both tables', async () => {
    const host = await seat();
    const guest = await seat();
    const hostSocket = connect({ sessionToken: host.token });
    const guestSocket = connect({ sessionToken: guest.token });
    await Promise.all([ready(hostSocket), ready(guestSocket)]);

    const created = await emit<Ack>(hostSocket, 'game:create', { gameCode: 'TICTACTOE' });
    expect(created.ok).toBe(true);
    const code = (created.data as { code: string }).code;
    expect(code).toMatch(/^[A-Z2-9]{6}$/);

    const joined = await emit<Ack>(guestSocket, 'game:join', { code });
    expect(joined.ok).toBe(true);
    expect((joined.data as { status: string }).status).toBe('IN_PROGRESS');

    // The guest socket is now in the room, so it hears the host's move.
    const moveEvent = next<{ moveNumber: number; state: { board: number[] } }>(
      guestSocket,
      'game.move',
    );
    const moved = await emit<Ack>(hostSocket, 'game:move', { code, move: { cell: 4 } });
    expect(moved.ok).toBe(true);
    const broadcast = await moveEvent;
    expect(broadcast.moveNumber).toBe(1);
    expect(broadcast.state.board[4]).toBe(1);

    // ...and the reaction, with no free text anywhere in the payload.
    const reaction = next<{ reaction: string; tableId: string }>(guestSocket, 'game.reaction');
    const reacted = await emit<Ack>(hostSocket, 'game:reaction', { code, reaction: '🎉' });
    expect(reacted.ok).toBe(true);
    expect(await reaction).toEqual({ code, tableId: host.tableId, reaction: '🎉' });
  });

  it('SOCK-02 refuses a move that arrives faster than one per 500 ms, on the socket itself', async () => {
    const host = await seat();
    const guest = await seat();
    const hostSocket = connect({ sessionToken: host.token });
    const guestSocket = connect({ sessionToken: guest.token });
    await Promise.all([ready(hostSocket), ready(guestSocket)]);

    const created = await emit<Ack>(hostSocket, 'game:create', { gameCode: 'MEMORY' });
    const code = (created.data as { code: string }).code;
    await emit<Ack>(guestSocket, 'game:join', { code });

    // The gateway's per-socket budget rejects the second event inside 500 ms.
    const first = await emit<Ack>(hostSocket, 'game:move', { code, move: { card: 0 } });
    expect(first.ok).toBe(true);
    const second = await emit<Ack>(hostSocket, 'game:move', { code, move: { card: 1 } });
    expect(second.ok).toBe(false);
    expect(second.code).toBe('RATE_LIMITED');

    // After the window, the same move is accepted.
    await new Promise((resolve) => setTimeout(resolve, 520));
    const third = await emit<Ack>(hostSocket, 'game:move', { code, move: { card: 1 } });
    expect(third.ok).toBe(true);
  });

  it('SOCK-03 refuses malformed payloads and staff sockets before touching a room', async () => {
    const host = await seat();
    const hostSocket = connect({ sessionToken: host.token });
    await ready(hostSocket);

    const malformed = await emit<Ack>(hostSocket, 'game:create', { game: '' });
    expect(malformed).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });

    const unknownEvent = await emit<Ack>(hostSocket, 'game:move', { code: 'ABC', move: {} });
    expect(unknownEvent).toMatchObject({ ok: false, code: 'VALIDATION_FAILED' });

    // A staff socket is authenticated but is not a table: games are guest-only.
    const staffUser = await createStaff(ctx, { role: 'WAITER', mfa: 'enrolled' });
    const staffSession = await login(ctx, staffUser);
    const staffSocket = connect({ accessToken: staffSession.accessToken });
    await ready(staffSocket);
    const refused = await emit<Ack>(staffSocket, 'game:create', { gameCode: 'TICTACTOE' });
    expect(refused).toMatchObject({ ok: false, code: 'GAME_GUEST_ONLY' });
  });
});
