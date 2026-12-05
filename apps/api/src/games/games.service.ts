import { Inject, Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/problem';
import { toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { businessDayRange as commonBusinessDayRange } from '../common/business-time';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import type {
  CouponRow,
  GameCode,
  GameRoomRow,
  GameRow,
  GamePlayerRow,
} from '../database/games.types';
import { RealtimeBus, STAFF_ROOM } from '../realtime/realtime.bus';
import { budgetAlertDue } from '../prizes/prize-math';
import { SettingsService } from '../settings/settings.service';
import {
  applyMove,
  broadcastState,
  IllegalMove,
  initialState,
  isGameState,
  publicState,
  type GameState,
  type RandomSource,
} from './engine';
import { questionById, TRIVIA_ANSWER_KEY } from './questions';

/** Preset reactions only — there is no free-text chat in a game room. */
export const GAME_REACTIONS = ['👏', '🔥', '😮', '😂', '🎉', '😭'] as const;
export type GameReaction = (typeof GAME_REACTIONS)[number];

export function isGameReaction(value: unknown): value is GameReaction {
  return typeof value === 'string' && (GAME_REACTIONS as readonly string[]).includes(value);
}

export const MAX_ROOMS_PER_TABLE = 3;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PRIZE_VALID_DAYS = 7;
export const MIN_MOVE_INTERVAL_MS = 500;

/** The four games, as they are seeded on boot (idempotent by code). */
export const GAME_CATALOGUE = [
  {
    code: 'TICTACTOE' as GameCode,
    nameEn: 'Tic-tac-toe',
    nameBn: 'টিক-ট্যাক-টো',
    descriptionEn: 'Two tables, nine squares, three in a row.',
    descriptionBn: 'দুই টেবিল, নয় ঘর, এক সারিতে তিনটি।',
    minPlayers: 2,
    maxPlayers: 2,
    sortOrder: 1,
  },
  {
    code: 'TRIVIA' as GameCode,
    nameEn: 'Quiz night',
    nameBn: 'কুইজ নাইট',
    descriptionEn: 'Five questions, fastest correct table wins.',
    descriptionBn: 'পাঁচটি প্রশ্ন, সঠিক উত্তর দিয়ে এগিয়ে থাকুন।',
    minPlayers: 2,
    maxPlayers: 2,
    sortOrder: 2,
  },
  {
    code: 'RPS' as GameCode,
    nameEn: 'Rock, paper, scissors',
    nameBn: 'রক, পেপার, সিজার',
    descriptionEn: 'Best of three, picks stay hidden until both have chosen.',
    descriptionBn: 'তিন রাউন্ডের সেরা, দুজনেই বাছাই না করা পর্যন্ত গোপন।',
    minPlayers: 2,
    maxPlayers: 2,
    sortOrder: 3,
  },
  {
    code: 'MEMORY' as GameCode,
    nameEn: 'Memory match',
    nameBn: 'মেমোরি ম্যাচ',
    descriptionEn: 'Flip four by four cards, most pairs wins.',
    descriptionBn: 'চার বাই চার কার্ড উল্টান, বেশি জোড়া যার সে জিতবে।',
    minPlayers: 2,
    maxPlayers: 2,
    sortOrder: 4,
  },
] as const;

export interface RoomView {
  id: string;
  code: string;
  /** The catalogue code, e.g. `TICTACTOE` — the same value clients send in. */
  gameCode: string;
  game: { code: string; nameEn: string; nameBn: string };
  status: GameRoomRow['status'];
  hostTableId: string;
  yourSeat: number | null;
  players: {
    seat: number;
    tableId: string;
    tableNumber: number | null;
    score: number;
    result: string;
  }[];
  state: Record<string, unknown>;
  winnerTableId: string | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
}

export interface LeaderboardEntry {
  rank: number;
  tableId: string;
  tableNumber: number | null;
  wins: number;
  games: number;
}

export interface GameIdentity {
  tableId: string;
  sessionId: string;
}

@Injectable()
export class GamesService {
  private readonly logger = new Logger(GamesService.name);
  private readonly lastMoveAt = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimeBus,
  ) {}

  /** Idempotent: creates any missing catalogue row. Called on boot and in tests. */
  async ensureCatalogue(): Promise<void> {
    for (const definition of GAME_CATALOGUE) {
      const existing = await this.db.games.byCode(definition.code);
      if (existing) continue;
      await this.db.games.create({
        ...definition,
        descriptionEn: definition.descriptionEn,
        descriptionBn: definition.descriptionBn,
        isActive: true,
      });
    }
  }

  /** The bits of settings the lobby needs, without the secrets around them. */
  async settingsView(): Promise<{ gamesEnabled: boolean; gamePrizesEnabled: boolean }> {
    const row = await this.settings.row();
    return { gamesEnabled: row.gamesEnabled, gamePrizesEnabled: row.gamePrizesEnabled };
  }

  async catalogue(): Promise<GameRow[]> {
    return this.db.games.list();
  }

  async setActive(code: string, isActive: boolean, actorId: string): Promise<GameRow> {
    const game = await this.requireGame(code);
    const before = game.isActive;
    const updated = await this.db.games.update(game.id, { isActive });
    await this.audit.record({
      action: 'games.toggled',
      entity: 'Game',
      entityId: game.id,
      actorId,
      before: { isActive: before },
      after: { isActive: updated.isActive },
      metadata: { code: game.code },
    });
    // Lobby views are cached client-side; tell every open table it changed.
    this.realtime.publish({
      room: 'games:lobby',
      event: 'games.lobby_updated',
      payload: { code: game.code, isActive: updated.isActive },
    });
    return updated;
  }

  // ── rooms ────────────────────────────────────────────────────────────

  async createRoom(identity: GameIdentity, gameCode: string): Promise<RoomView> {
    await this.requireGamesEnabled();
    const game = await this.requireGame(gameCode);
    if (!game.isActive) throw new ApiError('GAME_DISABLED', 'That game is switched off.');

    const open = await this.db.gameRooms.countActiveByTable(identity.tableId);
    if (open >= MAX_ROOMS_PER_TABLE) {
      throw new ApiError(
        'GAME_ROOM_LIMIT',
        `A table can keep ${MAX_ROOMS_PER_TABLE} rooms open at a time.`,
      );
    }

    const code = await this.uniqueRoomCode();
    const state = initialState(game.code as GameCode, TRIVIA_ANSWER_KEY);
    const room = await this.db.gameRooms.create({
      code,
      gameId: game.id,
      hostTableId: identity.tableId,
      state,
      status: 'OPEN',
    });
    await this.db.gamePlayers.create({
      roomId: room.id,
      tableId: identity.tableId,
      sessionId: identity.sessionId,
    });

    this.publishRoom(room, game);
    return this.view(room, game, identity.tableId);
  }

  async joinRoom(identity: GameIdentity, code: string): Promise<RoomView> {
    await this.requireGamesEnabled();
    const room = await this.requireRoom(code);
    const game = await this.requireGameById(room.gameId);

    if (room.hostTableId === identity.tableId) {
      throw new ApiError('GAME_SELF_JOIN', 'You are already in this room.');
    }
    const players = await this.db.gamePlayers.listByRoom(room.id);
    if (players.some((player) => player.tableId === identity.tableId)) {
      throw new ApiError('GAME_SELF_JOIN', 'You are already in this room.');
    }
    // Fullness is reported before "already started": a third table asking for a
    // two-table room learns why it cannot play, not just that the door shut.
    if (players.length >= game.maxPlayers) {
      throw new ApiError('GAME_ROOM_FULL', 'This room is full.');
    }
    if (room.status !== 'OPEN') {
      throw new ApiError('GAME_ROOM_CLOSED', 'This room is no longer open.');
    }

    await this.db.gamePlayers.create({
      roomId: room.id,
      tableId: identity.tableId,
      sessionId: identity.sessionId,
    });

    const updated =
      players.length + 1 >= game.minPlayers
        ? await this.db.gameRooms.update(room.id, {
            status: 'IN_PROGRESS',
            startedAt: new Date(),
          })
        : room;

    this.publishRoom(updated, game);
    return this.view(updated, game, identity.tableId);
  }

  async getRoom(identity: GameIdentity, code: string): Promise<RoomView> {
    const room = await this.requireRoom(code);
    const game = await this.requireGameById(room.gameId);
    // Isolation: a room is only readable by the tables that are in it. A code
    // alone is not enough to watch another table's board.
    const players = await this.db.gamePlayers.listByRoom(room.id);
    if (!players.some((player) => player.tableId === identity.tableId)) {
      throw new ApiError('GAME_ROOM_NOT_FOUND', 'No such room.');
    }
    return this.view(room, game, identity.tableId);
  }

  async myRooms(identity: GameIdentity): Promise<RoomView[]> {
    const rooms = await this.db.gameRooms.listByTable(identity.tableId, 20);
    const views: RoomView[] = [];
    for (const room of rooms) {
      const game = await this.requireGameById(room.gameId);
      views.push(await this.view(room, game, identity.tableId));
    }
    return views;
  }

  // ── play ─────────────────────────────────────────────────────────────

  async move(identity: GameIdentity, code: string, move: unknown): Promise<RoomView> {
    await this.requireGamesEnabled();
    this.enforceMoveSpacing(identity.tableId);
    const room = await this.requireRoom(code);
    const game = await this.requireGameById(room.gameId);

    if (room.status !== 'IN_PROGRESS') {
      throw new ApiError('GAME_ROOM_CLOSED', 'This room is not in play.');
    }
    const players = await this.db.gamePlayers.listByRoom(room.id);
    const seat = players.findIndex((player) => player.tableId === identity.tableId);
    if (seat < 0) throw new ApiError('GAME_NOT_PLAYER', 'You are not in this room.');

    const state = this.parseState(room);
    let result;
    try {
      result = applyMove(state, seat, move, TRIVIA_ANSWER_KEY);
    } catch (error) {
      if (error instanceof IllegalMove) {
        throw new ApiError(
          error.reason === 'NOT_YOUR_TURN' ? 'GAME_NOT_YOUR_TURN' : 'GAME_ILLEGAL_MOVE',
          error.message,
        );
      }
      throw error;
    }

    const moveNumber = (await this.db.gameMoves.countByRoom(room.id)) + 1;
    const player = players[seat];
    if (!player) throw new ApiError('GAME_NOT_PLAYER', 'You are not in this room.');

    await this.db.gameMoves.create({
      roomId: room.id,
      playerId: player.id,
      moveNumber,
      payload: { seat, move },
    });

    const updated = await this.persistResult(room, game, result);
    await this.applyScores(players, result, updated);
    this.realtime.publish({
      room: `game:${updated.code}`,
      event: 'game.move',
      payload: {
        code: updated.code,
        game: game.code,
        moveNumber,
        state: broadcastState(result.state),
        status: updated.status,
      },
    });
    this.publishRoom(updated, game);
    if (result.finished) {
      await this.settleFinished(updated, game);
    }
    return this.view(updated, game, identity.tableId);
  }

  async react(identity: GameIdentity, code: string, reaction: unknown): Promise<{ ok: true }> {
    if (!isGameReaction(reaction)) {
      throw new ApiError('GAME_REACTION_INVALID', 'Pick one of the preset reactions.');
    }
    const room = await this.requireRoom(code);
    const players = await this.db.gamePlayers.listByRoom(room.id);
    if (!players.some((player) => player.tableId === identity.tableId)) {
      throw new ApiError('GAME_ROOM_NOT_FOUND', 'No such room.');
    }
    this.realtime.publish({
      room: `game:${room.code}`,
      event: 'game.reaction',
      payload: { code: room.code, tableId: identity.tableId, reaction },
    });
    return { ok: true };
  }

  // ── leaderboard ──────────────────────────────────────────────────────

  async leaderboard(date?: string): Promise<{ date: string; entries: LeaderboardEntry[] }> {
    const businessDate = parseBusinessDate(date);
    const { from, to, label } = businessDayRange(businessDate);
    const rooms = await this.db.gameRooms.listFinishedBetween(from, to);
    const players = await this.db.gamePlayers.listByRooms(rooms.map((room) => room.id));
    const tables = new Map((await this.db.tables.list()).map((table) => [table.id, table.number]));

    const totals = new Map<string, { wins: number; games: number }>();
    for (const room of rooms) {
      for (const player of players.filter((candidate) => candidate.roomId === room.id)) {
        const total = totals.get(player.tableId) ?? { wins: 0, games: 0 };
        total.games += 1;
        if (player.result === 'WIN') total.wins += 1;
        totals.set(player.tableId, total);
      }
    }

    const entries = [...totals.entries()]
      .map(([tableId, total]) => ({
        tableId,
        tableNumber: tables.get(tableId) ?? null,
        wins: total.wins,
        games: total.games,
      }))
      .filter((entry) => entry.games > 0)
      .sort((left, right) => right.wins - left.wins || right.games - left.games)
      .slice(0, 20)
      .map((entry, index) => ({ rank: index + 1, ...entry }));

    return { date: label, entries };
  }

  // ── internals ────────────────────────────────────────────────────────

  private async persistResult(
    room: GameRoomRow,
    game: GameRow,
    result: { state: GameState; finished: boolean; winner: number | null },
  ): Promise<GameRoomRow> {
    void game;
    const patch: Parameters<Db['gameRooms']['update']>[1] = { state: result.state };
    if (result.finished) {
      patch.status = 'FINISHED';
      patch.endedAt = new Date();
      patch.winnerTableId = result.winner === null ? null : await this.tableAt(room, result.winner);
    }
    return this.db.gameRooms.update(room.id, patch);
  }

  private async tableAt(room: GameRoomRow, seat: number): Promise<string | null> {
    const players = await this.db.gamePlayers.listByRoom(room.id);
    return players[seat]?.tableId ?? null;
  }

  private async applyScores(
    players: GamePlayerRow[],
    result: { finished: boolean; winner: number | null; state: GameState },
    room: GameRoomRow,
  ): Promise<void> {
    if (!result.finished) return;
    for (const [seat, player] of players.entries()) {
      const outcome = result.winner === null ? 'DRAW' : result.winner === seat ? 'WIN' : 'LOSS';
      await this.db.gamePlayers.update(player.id, {
        score: scoreOf(result.state, seat),
        result: outcome,
      });
    }
    void room;
  }

  private async settleFinished(room: GameRoomRow, game: GameRow): Promise<void> {
    this.realtime.publish({
      room: `game:${room.code}`,
      event: 'game.finished',
      payload: {
        code: room.code,
        game: game.code,
        winnerTableId: room.winnerTableId,
      },
    });
    this.realtime.publish({
      room: 'games:lobby',
      event: 'games.lobby_updated',
      payload: { code: room.code, status: room.status },
    });
    if (room.winnerTableId) {
      await this.issuePrize(room);
    }
  }

  /**
   * Prizes are opt-in and gated by three independent checks (D-44).
   *
   *  1. The winning visit must have actually sat down and ordered something. A
   *     rematch between two empty tables is not a visit, and paying coupons for it
   *     is the cheapest way to drain the budget.
   *  2. The two visits must have come from different devices. One guest playing
   *     both seats from the same phone wins every time; with a device check it
   *     takes two real phones at two real tables.
   *  3. The restaurant's daily budget (count and value) must still have room, and
   *     the check and the insert happen in one serialised unit of work, so two
   *     rooms finishing at the same instant cannot both spend the last slot.
   *
   * The coupon is bound to the winning *session*, not the table: it can only be
   * used on that visit's bill, by that guest, once.
   */
  private async issuePrize(room: GameRoomRow): Promise<CouponRow | null> {
    const settings = await this.settings.row();
    if (!settings.gamePrizesEnabled || settings.gamePrizeWinsPerDay <= 0) return null;
    const tableId = room.winnerTableId;
    if (!tableId) return null;

    const players = await this.db.gamePlayers.listByRoom(room.id);
    const winner = players.find((player) => player.tableId === tableId);
    const opponents = winner ? players.filter((player) => player.id !== winner.id) : [];
    if (!winner?.sessionId || opponents.length === 0) return null;

    const sessions = await Promise.all(
      [winner, ...opponents].map((player) =>
        player.sessionId ? this.db.tableSessions.byId(player.sessionId) : Promise.resolve(null),
      ),
    );
    const [winnerSession, ...opponentSessions] = sessions;
    if (!winnerSession) return null;

    // Everyone in the room has to be on a distinct, identified device. If any
    // player's visit has no fingerprint there is nothing to compare, so no prize.
    const devices = [winnerSession, ...opponentSessions].map(
      (session) => session?.deviceFingerprint,
    );
    if (devices.some((device) => !device)) return null;
    if (new Set(devices).size !== devices.length) return null;

    const orders = await this.db.orders.bySession(winnerSession.id);
    const realOrders = orders.filter((order) => order.status !== 'CANCELLED');
    if (realOrders.length === 0) return null;

    const { from } = businessDayRange(new Date());
    const already = await this.db.coupons.countIssuedToTableSince(tableId, from);
    if (already >= settings.gamePrizeWinsPerDay) return null;

    const now = new Date();
    const outcome = await this.db.coupons.issuePrize({
      roomId: room.id,
      tableId,
      sessionId: winnerSession.id,
      titleEn: 'Game night prize',
      titleBn: 'গেম নাইট পুরস্কার',
      descriptionEn: 'Won at the table — use it on this visit before you pay.',
      descriptionBn: 'টেবিলেই জিতেছেন — বিল দেওয়ার আগে এই ভিজিটেই ব্যবহার করুন।',
      discountType: settings.gamePrizeDiscountType,
      discountValue: settings.gamePrizeDiscountValue,
      minBillAmount: settings.gamePrizeMinBillAmount,
      maxDiscountAmount: settings.gamePrizeMaxDiscountAmount,
      validFrom: now,
      validTo: new Date(now.getTime() + PRIZE_VALID_DAYS * 24 * 60 * 60 * 1000),
      now,
      budget: {
        maxCount: settings.gamePrizeDailyBudgetCount,
        maxPaisa: toPaisa(settings.gamePrizeDailyBudgetAmount),
      },
    });

    if (outcome.reason === 'BUDGET') {
      this.realtime.publish({
        room: STAFF_ROOM,
        event: 'prize.budget_exhausted',
        payload: { usedCount: outcome.usedCount, usedPaisa: outcome.usedPaisa },
      });
      await this.audit.record({
        action: 'prize.budget.exhausted',
        entity: 'Coupon',
        entityId: room.id,
        actorType: 'SYSTEM',
        metadata: { tableId, roomId: room.id, usedCount: outcome.usedCount },
      });
      return null;
    }
    const coupon = outcome.coupon;
    if (!coupon) return null;

    await this.audit.record({
      action: 'games.prize_issued',
      entity: 'Coupon',
      entityId: coupon.id,
      actorType: 'SYSTEM',
      metadata: {
        tableId,
        roomId: room.id,
        sessionId: winnerSession.id,
        discountType: coupon.discountType,
        discountValue: coupon.discountValue,
        maxDiscountAmount: coupon.maxDiscountAmount,
        minBillAmount: coupon.minBillAmount,
      },
    });

    // Warn the floor while there is still budget left to spend deliberately.
    const used = {
      count: outcome.usedCount + 1,
      paisa: outcome.usedPaisa + toPaisa(coupon.maxDiscountAmount),
    };
    if (
      budgetAlertDue(
        used,
        {
          maxCount: settings.gamePrizeDailyBudgetCount,
          maxPaisa: toPaisa(settings.gamePrizeDailyBudgetAmount),
        },
        settings.gamePrizeBudgetAlertPercent,
      )
    ) {
      this.realtime.publish({
        room: STAFF_ROOM,
        event: 'prize.budget_alert',
        payload: {
          usedCount: used.count,
          usedPaisa: used.paisa,
          percent: settings.gamePrizeBudgetAlertPercent,
        },
      });
      await this.audit.record({
        action: 'prize.budget.alert',
        entity: 'Coupon',
        entityId: room.id,
        actorType: 'SYSTEM',
        metadata: { usedCount: used.count, usedPaisa: used.paisa },
      });
    }

    return coupon;
  }

  private publishRoom(room: GameRoomRow, game: GameRow): void {
    this.realtime.publish({
      room: `game:${room.code}`,
      event: 'game.room_updated',
      payload: {
        code: room.code,
        game: game.code,
        status: room.status,
        winnerTableId: room.winnerTableId,
      },
    });
  }

  private async view(room: GameRoomRow, game: GameRow, tableId: string): Promise<RoomView> {
    const players = await this.db.gamePlayers.listByRoom(room.id);
    const tables = new Map((await this.db.tables.list()).map((table) => [table.id, table.number]));
    const seat = players.findIndex((player) => player.tableId === tableId);
    const state = this.parseState(room);
    return {
      id: room.id,
      code: room.code,
      gameCode: game.code,
      game: { code: game.code, nameEn: game.nameEn, nameBn: game.nameBn },
      status: room.status,
      hostTableId: room.hostTableId,
      yourSeat: seat >= 0 ? seat : null,
      players: players.map((player, index) => ({
        seat: index,
        tableId: player.tableId,
        tableNumber: tables.get(player.tableId) ?? null,
        score: player.score,
        result: player.result,
      })),
      state: publicState(state, seat >= 0 ? seat : 0),
      winnerTableId: room.winnerTableId,
      createdAt: room.createdAt.toISOString(),
      startedAt: room.startedAt?.toISOString() ?? null,
      endedAt: room.endedAt?.toISOString() ?? null,
    };
  }

  private parseState(room: GameRoomRow): GameState {
    if (!isGameState(room.state)) {
      // A room stored by an older engine shape cannot be replayed safely.
      throw new ApiError('GAME_ROOM_CLOSED', 'This room can no longer be played.');
    }
    return room.state;
  }

  /**
   * One move per 500 ms per table, enforced server-side and independent of the
   * transport: the socket gateway caps events per socket, but the same table may
   * hold two tabs, and the HTTP path has no socket at all.
   */
  private enforceMoveSpacing(tableId: string): void {
    const now = Date.now();
    const last = this.lastMoveAt.get(tableId) ?? 0;
    if (now - last < MIN_MOVE_INTERVAL_MS) {
      throw new ApiError('RATE_LIMITED', 'Slow down — one move every half second.');
    }
    this.lastMoveAt.set(tableId, now);
  }

  private async requireGame(code: string): Promise<GameRow> {
    const game = await this.db.games.byCode(code);
    if (!game) throw new ApiError('GAME_NOT_FOUND', 'No such game.');
    return game;
  }

  private async requireGameById(id: string): Promise<GameRow> {
    const games = await this.db.games.list();
    const game = games.find((candidate) => candidate.id === id);
    if (!game) throw new ApiError('GAME_NOT_FOUND', 'No such game.');
    return game;
  }

  private async requireRoom(code: string): Promise<GameRoomRow> {
    const room = await this.db.gameRooms.byCode(code.toUpperCase());
    if (!room) throw new ApiError('GAME_ROOM_NOT_FOUND', 'No such room.');
    return room;
  }

  private async requireGamesEnabled(): Promise<void> {
    const settings = await this.settings.row();
    if (!settings.gamesEnabled) {
      throw new ApiError('GAMES_DISABLED', 'Games are switched off right now.');
    }
  }

  private async uniqueRoomCode(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = randomCode(6);
      if (!(await this.db.gameRooms.byCode(code))) return code;
    }
    throw new ApiError('CONFLICT', 'Could not allocate a room code. Try again.');
  }

  private async uniqueCouponCode(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const code = `GAME-${randomCode(6)}`;
      if (!(await this.db.coupons.byCode(code))) return code;
    }
    throw new ApiError('CONFLICT', 'Could not allocate a coupon code. Try again.');
  }
}

/** Question text for a state, so the room view can send it without the answer. */
export function triviaQuestion(questionId: string | null): unknown {
  if (!questionId) return null;
  const question = questionById(questionId);
  if (!question) return null;
  return {
    id: question.id,
    category: question.category,
    prompt: { en: question.promptEn, bn: question.promptBn },
    options: { en: question.optionsEn, bn: question.optionsBn },
  };
}

function scoreOf(state: GameState, seat: number): number {
  switch (state.game) {
    case 'TICTACTOE':
      return 0;
    case 'RPS':
      return state.wins[seat] ?? 0;
    case 'TRIVIA':
    case 'MEMORY':
      return state.scores[seat] ?? 0;
    default:
      return 0;
  }
}

export function randomCode(length: number, random: RandomSource = Math.random): string {
  let code = '';
  for (let index = 0; index < length; index += 1) {
    code += ROOM_CODE_ALPHABET[Math.floor(random() * ROOM_CODE_ALPHABET.length)];
  }
  return code;
}

export function businessDayRange(date: Date): { from: Date; to: Date; label: string } {
  return commonBusinessDayRange(date);
}

/** `YYYY-MM-DD` → a Date inside that business day (UTC noon), else today. */
function parseBusinessDate(date?: string): Date {
  if (!date) return new Date();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new ApiError('LEADERBOARD_DATE_INVALID', 'date must be YYYY-MM-DD.');
  const [, year, month, day] = match;
  const parsed = new Date(`${year}-${month}-${day}T12:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiError('LEADERBOARD_DATE_INVALID', 'date must be YYYY-MM-DD.');
  }
  return parsed;
}
