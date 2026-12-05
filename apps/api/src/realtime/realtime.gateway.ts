import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { TokenService } from '../auth/token.service';
import { AppConfigService } from '../config/config.module';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { hashSessionToken } from '../floor/tokens';
import { Inject } from '@nestjs/common';
import { GameSocketBridge, GameSocketResult, SocketIdentity } from './game-socket.bridge';
import { KITCHEN_ROOM, RealtimeBus, STAFF_ROOM, tableRoom } from './realtime.bus';

/**
 * Socket.IO gateway (D-20).
 *
 * Design rules, all of them testable:
 *  * **Authentication** — a guest connects with the same table-session token the
 *    HTTP API uses; staff connect with their access token. Anything else is
 *    disconnected before a single event is accepted.
 *  * **Authorisation is server-side** — the room a socket joins is derived from
 *    the credential, never from a client-supplied room name. A guest that asks for
 *    another table's room is refused, not quietly moved.
 *  * **Per-socket budget** — clients may only send a keepalive; anything else
 *    counts against a small token bucket, so a socket cannot be used to hammer the
 *    server the way an unthrottled HTTP client could.
 *  * **Origin check** — the handshake origin must be one of the configured CORS
 *    origins; browsers cannot spoof it, and that blocks the simplest CSWSH attack.
 */
const KEEPALIVE_BUDGET = 30;
const KEEPALIVE_WINDOW_MS = 60_000;

/**
 * Per-socket budgets for game events. They are deliberately tighter than the
 * HTTP limits: a socket is cheap to hold open, so the only thing standing
 * between a scripted client and a room full of spam is this counter. Moves are
 * capped at one per 500 ms (openapi `x-rate-limit` for `/games/moves`) and 60
 * per minute; reactions at 5 per 10 s so the room stays readable.
 */
const GAME_BUDGETS = {
  create: { burst: 5, windowMs: 60_000 },
  join: { burst: 10, windowMs: 60_000 },
  move: { burst: 60, windowMs: 60_000, minGapMs: 500 },
  react: { burst: 5, windowMs: 10_000 },
} as const;

type GameBudgetName = keyof typeof GAME_BUDGETS;

const keepaliveSchema = z.object({ t: z.number().int().optional() }).strict();
const createSchema = z.object({ gameCode: z.string().min(2).max(32) }).strict();
const joinSchema = z.object({ code: z.string().length(6) }).strict();
const moveSchema = z
  .object({ code: z.string().length(6), move: z.record(z.string(), z.unknown()) })
  .strict();
const reactSchema = z.object({ code: z.string().length(6), reaction: z.string().max(8) }).strict();

/** Zod → the tiny parse interface `gameEvent` needs, so its payload type is exact. */
function parsed<T>(schema: {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}) {
  return (value: unknown): T | null => {
    const result = schema.safeParse(value);
    return result.success ? result.data : null;
  };
}

interface SocketState {
  kind: 'guest' | 'staff';
  tableId?: string;
  sessionId?: string;
  role?: string;
  keepalives: number[];
  gameEvents: Partial<Record<GameBudgetName, number[]>>;
}

@WebSocketGateway({
  namespace: '/rt',
  cors: { origin: true, credentials: true },
  maxHttpBufferSize: 16 * 1024,
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeGateway.name);
  private readonly states = new Map<string, SocketState>();
  private readonly subscription;

  @WebSocketServer()
  server!: Server;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tokens: TokenService,
    private readonly bus: RealtimeBus,
    private readonly config: AppConfigService,
    private readonly games: GameSocketBridge,
  ) {
    this.subscription = this.bus.subscribe().subscribe((event) => {
      this.server?.to(event.room).emit(event.event, event.payload);
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }

  async handleConnection(socket: Socket): Promise<void> {
    const origin = socket.handshake.headers.origin;
    if (origin && !this.isAllowedOrigin(origin)) {
      socket.emit('error', { code: 'ORIGIN_NOT_ALLOWED' });
      socket.disconnect(true);
      return;
    }

    const auth = (socket.handshake.auth ?? {}) as { sessionToken?: unknown; accessToken?: unknown };

    if (typeof auth.sessionToken === 'string' && auth.sessionToken.length > 0) {
      const session = await this.db.tableSessions.byClientTokenHash(
        hashSessionToken(auth.sessionToken),
      );
      if (!session || session.status !== 'ACTIVE' || session.expiresAt <= new Date()) {
        socket.emit('error', { code: 'SESSION_INVALID' });
        socket.disconnect(true);
        return;
      }
      this.states.set(socket.id, {
        kind: 'guest',
        tableId: session.tableId,
        sessionId: session.id,
        keepalives: [],
        gameEvents: {},
      });
      await socket.join(tableRoom(session.tableId));
      socket.emit('ready', { kind: 'guest', tableId: session.tableId });
      return;
    }

    if (typeof auth.accessToken === 'string' && auth.accessToken.length > 0) {
      try {
        const claims = this.tokens.verifyAccessToken(auth.accessToken);
        const user = await this.db.users.byId(claims.sub);
        if (!user || !user.isActive) throw new Error('inactive');
        const role = user.role;
        this.states.set(socket.id, { kind: 'staff', role, keepalives: [], gameEvents: {} });
        await socket.join(STAFF_ROOM);
        if (role === 'KITCHEN' || role === 'ADMIN' || role === 'WAITER' || role === 'CASHIER') {
          await socket.join(KITCHEN_ROOM);
        }
        socket.emit('ready', { kind: 'staff', role });
        return;
      } catch {
        socket.emit('error', { code: 'TOKEN_INVALID' });
        socket.disconnect(true);
        return;
      }
    }

    socket.emit('error', { code: 'AUTH_REQUIRED' });
    socket.disconnect(true);
  }

  handleDisconnect(socket: Socket): void {
    this.states.delete(socket.id);
  }

  /**
   * The only client → server event. Rooms are never client-chosen; a `join` here
   * would be an authorisation bypass, so there is no such message.
   */
  @SubscribeMessage('keepalive')
  keepalive(@ConnectedSocket() socket: Socket, @MessageBody() payload: unknown): { ok: boolean } {
    const state = this.states.get(socket.id);
    if (!state) return { ok: false };
    if (!keepaliveSchema.safeParse(payload ?? {}).success) return { ok: false };

    const now = Date.now();
    state.keepalives = state.keepalives.filter((at) => now - at < KEEPALIVE_WINDOW_MS);
    if (state.keepalives.length >= KEEPALIVE_BUDGET) {
      socket.emit('error', { code: 'RATE_LIMITED' });
      return { ok: false };
    }
    state.keepalives.push(now);
    return { ok: true };
  }

  /** Explicitly refuse room subscription attempts instead of ignoring them. */
  @SubscribeMessage('join')
  refuseJoin(@ConnectedSocket() socket: Socket): { ok: false; code: string } {
    socket.emit('error', { code: 'ROOM_FORBIDDEN' });
    return { ok: false, code: 'ROOM_FORBIDDEN' };
  }

  // ── games (step 6) ───────────────────────────────────────────────────
  //
  // Every event goes through the same three gates: the socket must be
  // authenticated (set at connection time), the payload must match its schema,
  // and the per-socket budget must have room. A room is joined only when the
  // domain service says this table is a member of it.

  @SubscribeMessage('game:create')
  async gameCreate(@ConnectedSocket() socket: Socket, @MessageBody() payload: unknown) {
    return this.gameEvent(socket, 'create', payload, parsed(createSchema), (identity, value) =>
      this.games.current!.createRoom(identity, value),
    );
  }

  @SubscribeMessage('game:join')
  async gameJoin(@ConnectedSocket() socket: Socket, @MessageBody() payload: unknown) {
    return this.gameEvent(socket, 'join', payload, parsed(joinSchema), (identity, value) =>
      this.games.current!.joinRoom(identity, value),
    );
  }

  @SubscribeMessage('game:move')
  async gameMove(@ConnectedSocket() socket: Socket, @MessageBody() payload: unknown) {
    return this.gameEvent(socket, 'move', payload, parsed(moveSchema), (identity, value) =>
      this.games.current!.move(identity, value),
    );
  }

  @SubscribeMessage('game:reaction')
  async gameReaction(@ConnectedSocket() socket: Socket, @MessageBody() payload: unknown) {
    return this.gameEvent(socket, 'react', payload, parsed(reactSchema), (identity, value) =>
      this.games.current!.react(identity, value),
    );
  }

  private async gameEvent<T>(
    socket: Socket,
    budget: GameBudgetName,
    raw: unknown,
    parse: (value: unknown) => T | null,
    run: (identity: SocketIdentity, body: T) => Promise<GameSocketResult>,
  ): Promise<{ ok: boolean; code?: string; data?: unknown }> {
    const state = this.states.get(socket.id);
    if (!state) {
      socket.emit('error', { code: 'AUTH_REQUIRED' });
      return { ok: false, code: 'AUTH_REQUIRED' };
    }
    if (state.kind !== 'guest' || !state.tableId) {
      socket.emit('error', { code: 'GAME_GUEST_ONLY' });
      return { ok: false, code: 'GAME_GUEST_ONLY' };
    }
    const parsed = parse(raw ?? {});
    if (parsed === null) {
      socket.emit('error', { code: 'VALIDATION_FAILED' });
      return { ok: false, code: 'VALIDATION_FAILED' };
    }
    if (!this.consumeGameBudget(state, budget)) {
      socket.emit('error', { code: 'RATE_LIMITED' });
      return { ok: false, code: 'RATE_LIMITED' };
    }
    const handler = this.games.current;
    if (!handler) {
      socket.emit('error', { code: 'GAMES_UNAVAILABLE' });
      return { ok: false, code: 'GAMES_UNAVAILABLE' };
    }

    try {
      const result = await run(
        { kind: 'guest', tableId: state.tableId, sessionId: state.sessionId },
        parsed,
      );
      if (result.room) await socket.join(result.room);
      return { ok: true, data: result.data };
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'INTERNAL_ERROR';
      socket.emit('error', { code, message: (error as Error).message });
      return { ok: false, code };
    }
  }

  private consumeGameBudget(state: SocketState, budget: GameBudgetName): boolean {
    const rule = GAME_BUDGETS[budget];
    const now = Date.now();
    const events = (state.gameEvents[budget] ?? []).filter((at) => now - at < rule.windowMs);
    const last = events[events.length - 1];
    if ('minGapMs' in rule && last !== undefined && now - last < rule.minGapMs) {
      return false;
    }
    if (events.length >= rule.burst) return false;
    events.push(now);
    state.gameEvents[budget] = events;
    return true;
  }

  private isAllowedOrigin(origin: string): boolean {
    const allowed = this.config.all.corsOrigins;
    if (allowed.includes('*')) return true;
    try {
      return allowed.includes(new URL(origin).origin);
    } catch {
      return false;
    }
  }
}
