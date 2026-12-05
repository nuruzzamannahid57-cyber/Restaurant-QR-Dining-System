import { Injectable } from '@nestjs/common';

/**
 * The one seam between the authenticated Socket.IO gateway and the games
 * domain. The gateway owns authentication and per-socket budgets; the games
 * module owns the rules and the database. Keeping the dependency pointing this
 * way (gateway → interface, games → bridge) means neither module imports the
 * other, so there is no provider cycle between `/rt` and `/games`.
 */
export interface SocketIdentity {
  kind: 'guest' | 'staff';
  tableId?: string;
  sessionId?: string;
  role?: string;
}

export interface GameSocketResult {
  /** Room the socket should be joined to before the ack is sent. */
  room?: string;
  data?: unknown;
}

export interface GameSocketHandler {
  createRoom(identity: SocketIdentity, payload: { gameCode: string }): Promise<GameSocketResult>;
  joinRoom(identity: SocketIdentity, payload: { code: string }): Promise<GameSocketResult>;
  move(
    identity: SocketIdentity,
    payload: { code: string; move: unknown },
  ): Promise<GameSocketResult>;
  react(
    identity: SocketIdentity,
    payload: { code: string; reaction: string },
  ): Promise<GameSocketResult>;
}

@Injectable()
export class GameSocketBridge {
  private handler: GameSocketHandler | null = null;

  register(handler: GameSocketHandler): void {
    this.handler = handler;
  }

  get current(): GameSocketHandler | null {
    return this.handler;
  }
}
