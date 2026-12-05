import { Injectable, OnModuleInit } from '@nestjs/common';
import { ApiError } from '../common/problem';
import {
  GameSocketBridge,
  GameSocketHandler,
  GameSocketResult,
  SocketIdentity,
} from '../realtime/game-socket.bridge';
import { GamesService, GameIdentity } from './games.service';

/**
 * Registration point for the `/rt` gateway. The gateway authenticates a socket
 * and hands the resulting identity here; nothing about a room's membership is
 * taken from the client beyond the room *code*, which is checked against the
 * player table.
 */
@Injectable()
export class GamesSocketHandler implements GameSocketHandler, OnModuleInit {
  constructor(
    private readonly bridge: GameSocketBridge,
    private readonly games: GamesService,
  ) {}

  onModuleInit(): void {
    this.bridge.register(this);
  }

  async createRoom(
    identity: SocketIdentity,
    payload: { gameCode: string },
  ): Promise<GameSocketResult> {
    const view = await this.games.createRoom(this.player(identity), payload.gameCode);
    return { room: `game:${view.code}`, data: view };
  }

  async joinRoom(identity: SocketIdentity, payload: { code: string }): Promise<GameSocketResult> {
    const view = await this.games.joinRoom(this.player(identity), payload.code);
    return { room: `game:${view.code}`, data: view };
  }

  async move(
    identity: SocketIdentity,
    payload: { code: string; move: unknown },
  ): Promise<GameSocketResult> {
    const view = await this.games.move(this.player(identity), payload.code, payload.move);
    return { room: `game:${view.code}`, data: view };
  }

  async react(
    identity: SocketIdentity,
    payload: { code: string; reaction: string },
  ): Promise<GameSocketResult> {
    await this.games.react(this.player(identity), payload.code, payload.reaction);
    return { room: `game:${payload.code.toUpperCase()}` };
  }

  private player(identity: SocketIdentity): GameIdentity {
    if (identity.kind !== 'guest' || !identity.tableId || !identity.sessionId) {
      throw new ApiError('FORBIDDEN', 'Only a seated table can play.');
    }
    return { tableId: identity.tableId, sessionId: identity.sessionId };
  }
}
