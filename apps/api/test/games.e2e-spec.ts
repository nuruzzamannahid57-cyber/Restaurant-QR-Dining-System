import request from 'supertest';
import { generateSessionToken, hashSessionToken } from '../src/floor/tokens';
import { SESSION_TOKEN_HEADER } from '../src/floor/floor.constants';
import {
  createStaff,
  createTestApp,
  login,
  Session,
  StaffFixture,
  TestContext,
} from './support/test-app';

/**
 * Game rooms (step 6).
 *
 * The interesting properties are all negative ones: a table cannot play in a
 * room it is not in, cannot move out of turn, cannot chat, cannot exceed the
 * per-table room cap, and cannot win more prize coupons than the admin allowed.
 */
describe('games: rooms, turns, isolation and prizes', () => {
  let ctx: TestContext;
  let adminUser: StaffFixture;
  let admin: Session;
  let tableNumber = 2100;

  interface Seat {
    tableId: string;
    sessionId: string;
    token: string;
  }

  async function seat(): Promise<Seat> {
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
    return { tableId: table.id, sessionId: session.id, token };
  }

  const as = (who: Seat) => ({ [SESSION_TOKEN_HEADER]: who.token });

  beforeAll(async () => {
    ctx = await createTestApp();
    adminUser = await createStaff(ctx, { role: 'ADMIN', mfa: 'enrolled' });
    admin = await login(ctx, adminUser);
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('GAME-01 seeds exactly the four games and lists them to a guest', async () => {
    const response = await request(ctx.server).get('/games').expect(200);
    expect(response.body.enabled).toBe(true);
    expect(response.body.data.map((item: { code: string }) => item.code).sort()).toEqual([
      'MEMORY',
      'RPS',
      'TICTACTOE',
      'TRIVIA',
    ]);
    // Names are bilingual, and only active games are listed to guests.
    expect(response.body.data[0].name).toHaveProperty('en');
  });

  it('GAME-02 creates an open room with a six-character code and the host in seat 0', async () => {
    const host = await seat();
    const response = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);

    expect(response.body.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(response.body.status).toBe('OPEN');
    expect(response.body.yourSeat).toBe(0);
    expect(response.body.players).toHaveLength(1);
    expect(response.body.state).toMatchObject({
      game: 'TICTACTOE',
      board: [0, 0, 0, 0, 0, 0, 0, 0, 0],
      turn: 0,
    });
  });

  it('GAME-03 lets a second table join, starting play; a third cannot join a full room', async () => {
    const host = await seat();
    const guest = await seat();
    const third = await seat();

    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'RPS' })
      .expect(201);
    const code = created.body.code;

    const joined = await request(ctx.server)
      .post(`/games/rooms/${code}/join`)
      .set(as(guest))
      .expect(200);
    expect(joined.body.status).toBe('IN_PROGRESS');
    expect(joined.body.players).toHaveLength(2);
    expect(joined.body.yourSeat).toBe(1);

    const full = await request(ctx.server)
      .post(`/games/rooms/${code}/join`)
      .set(as(third))
      .expect(409);
    expect(full.body.code).toBe('GAME_ROOM_FULL');
  });

  it('GAME-04 keeps a room isolated: a table that is not in it can neither read nor move', async () => {
    const host = await seat();
    const guest = await seat();
    const outsider = await seat();

    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
    const code = created.body.code;
    await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(guest)).expect(200);

    // Knowing the code is not authorisation.
    const read = await request(ctx.server)
      .get(`/games/rooms/${code}`)
      .set(as(outsider))
      .expect(404);
    expect(read.body.code).toBe('GAME_ROOM_NOT_FOUND');

    const write = await request(ctx.server)
      .post('/games/moves')
      .set(as(outsider))
      .send({ code, move: { cell: 0 } })
      .expect(403);
    expect(write.body.code).toBe('GAME_NOT_PLAYER');

    // Reacting is membership-gated too.
    const reaction = await request(ctx.server)
      .post(`/games/rooms/${code}/reactions`)
      .set(as(outsider))
      .send({ reaction: '🔥' })
      .expect(404);
    expect(reaction.body.code).toBe('GAME_ROOM_NOT_FOUND');
  });

  it('GAME-05 rejects an illegal move without mutating the board', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
    await request(ctx.server).post(`/games/rooms/${created.body.code}/join`).set(as(guest));

    const first = await request(ctx.server)
      .post('/games/moves')
      .set(as(host))
      .send({ code: created.body.code, move: { cell: 4 } })
      .expect(200);
    expect(first.body.state.board[4]).toBe(1);

    // Seat 1 tries the same square.
    const illegal = await request(ctx.server)
      .post('/games/moves')
      .set(as(guest))
      .send({ code: created.body.code, move: { cell: 4 } })
      .expect(422);
    expect(illegal.body.code).toBe('GAME_ILLEGAL_MOVE');

    const current = await request(ctx.server)
      .get(`/games/rooms/${created.body.code}`)
      .set(as(guest))
      .expect(200);
    expect(current.body.state.board).toEqual([0, 0, 0, 0, 1, 0, 0, 0, 0]);
    expect(current.body.state.turn).toBe(1);
  });

  it('GAME-06 refuses a move out of turn', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
    await request(ctx.server).post(`/games/rooms/${created.body.code}/join`).set(as(guest));

    const wrong = await request(ctx.server)
      .post('/games/moves')
      .set(as(guest))
      .send({ code: created.body.code, move: { cell: 0 } })
      .expect(409);
    expect(wrong.body.code).toBe('GAME_NOT_YOUR_TURN');
  });

  it('GAME-07 finishes a won game, records both results and feeds the daily leaderboard', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
    const code = created.body.code;
    await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(guest));

    const play = async (who: Seat, cell: number) => {
      // The API allows one move per table per 500 ms; a real table takes longer
      // than that between taps, a test loop does not.
      await new Promise((resolve) => setTimeout(resolve, 520));
      const response = await request(ctx.server)
        .post('/games/moves')
        .set(as(who))
        .send({ code, move: { cell } })
        .expect(200);
      return response.body;
    };

    await play(host, 0);
    await play(guest, 3);
    await play(host, 1);
    await play(guest, 4);
    const final = await play(host, 2);

    expect(final.status).toBe('FINISHED');
    expect(final.winnerTableId).toBe(host.tableId);
    expect(final.state.board.slice(0, 3)).toEqual([1, 1, 1]);
    expect(final.players.map((player: { result: string }) => player.result).sort()).toEqual([
      'LOSS',
      'WIN',
    ]);

    const board = await request(ctx.server).get('/games/leaderboard').expect(200);
    const entry = board.body.entries.find(
      (candidate: { tableId: string }) => candidate.tableId === host.tableId,
    );
    expect(entry).toMatchObject({ wins: 1, games: 1 });
    expect(entry.tableNumber).toBeGreaterThan(0);
    expect(board.body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('GAME-08 caps a table at three open rooms', async () => {
    const host = await seat();
    for (let index = 0; index < 3; index += 1) {
      await request(ctx.server)
        .post('/games/rooms')
        .set(as(host))
        .send({ gameCode: 'TICTACTOE' })
        .expect(201);
    }
    const fourth = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(429);
    expect(fourth.body.code).toBe('GAME_ROOM_LIMIT');
  });

  it('GAME-09 accepts only preset reactions, never free text', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'MEMORY' })
      .expect(201);
    await request(ctx.server).post(`/games/rooms/${created.body.code}/join`).set(as(guest));

    await request(ctx.server)
      .post(`/games/rooms/${created.body.code}/reactions`)
      .set(as(host))
      .send({ reaction: '👏' })
      .expect(202);

    const text = await request(ctx.server)
      .post(`/games/rooms/${created.body.code}/reactions`)
      .set(as(host))
      .send({ reaction: 'you are terrible at this' })
      .expect(422);
    expect(text.body.code).toBe('GAME_REACTION_INVALID');

    // An emoji outside the preset list is equally refused.
    await request(ctx.server)
      .post(`/games/rooms/${created.body.code}/reactions`)
      .set(as(host))
      .send({ reaction: '💩' })
      .expect(422);
  });

  it('GAME-10 hides an RPS pick from the opponent until both have chosen', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'RPS' })
      .expect(201);
    const code = created.body.code;
    await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(guest));

    const afterPick = await request(ctx.server)
      .post('/games/moves')
      .set(as(host))
      .send({ code, move: { choice: 'ROCK' } })
      .expect(200);
    // The mover sees their own pick; the stored state sent to anyone else must not.
    expect(afterPick.body.state.picks[0]).toBe('ROCK');
    const forGuest = await request(ctx.server)
      .get(`/games/rooms/${code}`)
      .set(as(guest))
      .expect(200);
    expect(forGuest.body.state.picks[0]).toBeNull();
    expect(forGuest.body.state.youPicked).toBe(false);

    const resolved = await request(ctx.server)
      .post('/games/moves')
      .set(as(guest))
      .send({ code, move: { choice: 'SCISSORS' } })
      .expect(200);
    expect(resolved.body.state.lastRound).toEqual({
      picks: ['ROCK', 'SCISSORS'],
      winner: 0,
    });
  });

  it('GAME-11 serves a trivia question without its answer key', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TRIVIA' })
      .expect(201);
    const code = created.body.code;
    await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(guest));

    const room = await request(ctx.server).get(`/games/rooms/${code}`).set(as(host)).expect(200);
    expect(room.body.question).toMatchObject({ id: expect.any(String) });
    expect(room.body.question.options.en).toHaveLength(4);
    expect(JSON.stringify(room.body)).not.toContain('correctIndex');
    expect(room.body.state).not.toHaveProperty('questions');
  });

  it('GAME-12 enforces one move per 500 ms per table', async () => {
    const host = await seat();
    const guest = await seat();
    const created = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'MEMORY' })
      .expect(201);
    const code = created.body.code;
    await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(guest));

    const state = (await request(ctx.server).get(`/games/rooms/${code}`).set(as(host))).body.state;
    void state;
    await request(ctx.server)
      .post('/games/moves')
      .set(as(host))
      .send({ code, move: { card: 0 } })
      .expect(200);
    const tooFast = await request(ctx.server)
      .post('/games/moves')
      .set(as(host))
      .send({ code, move: { card: 1 } })
      .expect(429);
    expect(tooFast.body.code).toBe('RATE_LIMITED');
    await new Promise((resolve) => setTimeout(resolve, 520));
    await request(ctx.server)
      .post('/games/moves')
      .set(as(host))
      .send({ code, move: { card: 1 } })
      .expect(200);
  });

  it('GAME-13 validates the leaderboard date instead of silently defaulting', async () => {
    const bad = await request(ctx.server).get('/games/leaderboard?date=03-12-2026').expect(422);
    expect(bad.body.code).toBe('LEADERBOARD_DATE_INVALID');
    const ok = await request(ctx.server).get('/games/leaderboard?date=2026-12-03').expect(200);
    expect(ok.body.date).toBe('2026-12-03');
  });

  it('GAME-14 lets an admin switch one game off, and refuses to let others do it', async () => {
    const cashierUser = await createStaff(ctx, { role: 'CASHIER', mfa: 'enrolled' });
    const cashier = await login(ctx, cashierUser);
    const season = request.agent(ctx.server);

    await season
      .post('/admin/games/MEMORY/toggle')
      .set('Authorization', `Bearer ${cashier.accessToken}`)
      .set('X-CSRF-Token', cashier.csrfToken)
      .set('Cookie', cashier.cookies)
      .send({ isActive: false })
      .expect(403);

    const toggled = await season
      .post('/admin/games/MEMORY/toggle')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('Cookie', admin.cookies)
      .send({ isActive: false })
      .expect(200);
    expect(toggled.body.item).toEqual({ code: 'MEMORY', isActive: false });

    const host = await seat();
    const blocked = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'MEMORY' })
      .expect(403);
    expect(blocked.body.code).toBe('GAME_DISABLED');

    // The lobby no longer offers it, and the audit trail says who did it.
    const lobby = await request(ctx.server).get('/games').expect(200);
    expect(lobby.body.data.map((item: { code: string }) => item.code)).not.toContain('MEMORY');
    const audit = await request(ctx.server)
      .get('/admin/audit?action=games.toggled')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('Cookie', admin.cookies);
    expect(audit.status).toBe(200);
    expect(audit.body.data[0]).toMatchObject({ action: 'games.toggled' });

    // Put it back for the rest of the suite.
    await season
      .post('/admin/games/MEMORY/toggle')
      .set('Authorization', `Bearer ${admin.accessToken}`)
      .set('X-CSRF-Token', admin.csrfToken)
      .set('Cookie', admin.cookies)
      .send({ isActive: true })
      .expect(200);
  });
});

describe('games: settings toggles and prize abuse limits', () => {
  let ctx: TestContext;
  let tableNumber = 2300;

  interface Seat {
    tableId: string;
    sessionId: string;
    token: string;
  }

  /** A seated visit. A prize needs a device fingerprint, so tests name one. */
  async function seat(deviceFingerprint: string | null = null): Promise<Seat> {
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
      deviceFingerprint,
    });
    return { tableId: table.id, sessionId: session.id, token };
  }

  /** A real order for the visit: prizes only pay out to a table that ate. */
  async function placeOrder(who: Seat, total = '1200.00'): Promise<void> {
    await ctx.db.orders.create({
      orderNumber: Math.floor(Math.random() * 100_000),
      businessDate: new Date(),
      tableId: who.tableId,
      sessionId: who.sessionId,
      roundNumber: 1,
      notes: null,
      estimatedMinutes: 15,
      estimatedReadyAt: new Date(),
      status: 'SERVED',
      items: [
        {
          menuItemId: 'item-biryani',
          nameEnSnapshot: 'Kacchi Biryani',
          nameBnSnapshot: 'কাচ্চি',
          unitPrice: total,
          quantity: 1,
          spicyOptionId: null,
          spicyLabelSnapshot: null,
          specialNote: null,
          estimatedMinutes: 15,
          estimatedReadyAt: new Date(),
          addOns: [],
        },
      ],
    });
  }

  const as = (who: Seat) => ({ [SESSION_TOKEN_HEADER]: who.token });

  beforeAll(async () => {
    ctx = await createTestApp({
      gamePrizesEnabled: true,
      gamePrizeWinsPerDay: 1,
      gamePrizeDiscountType: 'PERCENT',
      gamePrizeDiscountValue: '15.00',
    });
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('GAME-15 refuses to create rooms when games are switched off globally', async () => {
    const host = await seat();
    await ctx.db.settings.update({ gamesEnabled: false });
    const blocked = await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(403);
    expect(blocked.body.code).toBe('GAMES_DISABLED');

    const lobby = await request(ctx.server).get('/games').expect(200);
    expect(lobby.body.enabled).toBe(false);

    await ctx.db.settings.update({ gamesEnabled: true });
    await request(ctx.server)
      .post('/games/rooms')
      .set(as(host))
      .send({ gameCode: 'TICTACTOE' })
      .expect(201);
  });

  it('GAME-16 issues one prize coupon per win, then stops at the daily limit', async () => {
    const winner = await seat('winner-tablet');
    await placeOrder(winner);
    const loser = await seat('loser-tablet');

    const winOne = async (): Promise<void> => {
      const created = await request(ctx.server)
        .post('/games/rooms')
        .set(as(winner))
        .send({ gameCode: 'TICTACTOE' })
        .expect(201);
      const code = created.body.code;
      await request(ctx.server).post(`/games/rooms/${code}/join`).set(as(loser)).expect(200);
      const moves: [Seat, number][] = [
        [winner, 0],
        [loser, 3],
        [winner, 1],
        [loser, 4],
      ];
      for (const [who, cell] of moves) {
        await new Promise((resolve) => setTimeout(resolve, 520));
        await request(ctx.server)
          .post('/games/moves')
          .set(as(who))
          .send({ code, move: { cell } })
          .expect(200);
      }
      await new Promise((resolve) => setTimeout(resolve, 520));
      await request(ctx.server)
        .post('/games/moves')
        .set(as(winner))
        .send({ code, move: { cell: 2 } })
        .expect(200);
    };

    await winOne();
    const coupons = await ctx.db.coupons.listByTable(winner.tableId);
    expect(coupons).toHaveLength(1);
    expect(coupons[0]).toMatchObject({
      discountType: 'PERCENT',
      discountValue: '15.00',
      issuedToTableId: winner.tableId,
      issuedToSessionId: winner.sessionId,
      minBillAmount: '500.00',
      maxDiscountAmount: '200.00',
      redeemedAt: null,
    });
    expect(coupons[0]!.code).toMatch(/^GIFT-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(coupons[0]!.validTo!.getTime()).toBeGreaterThan(Date.now());

    // The same table wins again the same day: no second coupon.
    await winOne();
    expect(await ctx.db.coupons.listByTable(winner.tableId)).toHaveLength(1);
    // The loser never gets one.
    expect(await ctx.db.coupons.listByTable(loser.tableId)).toHaveLength(0);
  }, 20_000);
});
