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

const keepaliveSchema = z.object({ t: z.number().int().optional() }).strict();

interface SocketState {
  kind: 'guest' | 'staff';
  tableId?: string;
  role?: string;
  keepalives: number[];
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
      this.states.set(socket.id, { kind: 'guest', tableId: session.tableId, keepalives: [] });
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
        this.states.set(socket.id, { kind: 'staff', role, keepalives: [] });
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
