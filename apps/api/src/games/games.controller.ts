import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { GamesService } from './games.service';
import { triviaQuestion } from './games.service';

const createRoomSchema = z.object({ gameCode: z.string().trim().min(2).max(32) }).strict();
const moveSchema = z
  .object({
    code: z.string().trim().length(6),
    move: z.record(z.string(), z.unknown()),
  })
  .strict();
// Long enough that free text reaches the service and is refused with the honest
// code (`GAME_REACTION_INVALID`) rather than a generic schema error.
const reactionSchema = z.object({ reaction: z.string().max(64) }).strict();
const toggleSchema = z.object({ isActive: z.boolean() }).strict();

/** Guest lobby and play surface. A table session is required for everything. */
@Controller('games')
@Public()
export class GamesController {
  constructor(
    private readonly games: GamesService,
    private readonly sessions: SessionsService,
  ) {}

  @Get()
  @RateLimit({ name: 'guest.games_lobby', primary: { scope: 'ip', burst: 120, windowSeconds: 60 } })
  async lobby() {
    const catalogue = await this.games.catalogue();
    const settings = await this.games.settingsView();
    return {
      data: catalogue
        .filter((game) => game.isActive)
        .map((game) => ({
          code: game.code,
          name: { en: game.nameEn, bn: game.nameBn },
          description: { en: game.descriptionEn, bn: game.descriptionBn },
          minPlayers: game.minPlayers,
          maxPlayers: game.maxPlayers,
          isActive: game.isActive,
        })),
      enabled: settings.gamesEnabled,
      prizesEnabled: settings.gamePrizesEnabled,
    };
  }

  // Declared before `rooms/:code`, or "leaderboard" would be read as a code.
  @Get('leaderboard')
  @RateLimit({
    name: 'guest.games_leaderboard',
    primary: { scope: 'ip', burst: 60, windowSeconds: 60 },
  })
  async leaderboard(@Query('date') date?: string) {
    return this.games.leaderboard(date);
  }

  @Get('rooms')
  @RateLimit({
    name: 'guest.games_rooms',
    primary: { scope: 'table_session', burst: 60, windowSeconds: 60 },
  })
  async mine(@Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return { data: await this.games.myRooms({ tableId: session.tableId, sessionId: session.id }) };
  }

  @Post('rooms')
  @HttpCode(201)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.game_create',
    primary: { scope: 'table_session', burst: 10, windowSeconds: 60 },
  })
  async create(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(createRoomSchema)) body: { gameCode: string },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    const view = await this.games.createRoom(
      { tableId: session.tableId, sessionId: session.id },
      body.gameCode,
    );
    return this.withQuestion(view);
  }

  @Get('rooms/:code')
  @RateLimit({
    name: 'guest.game_room',
    primary: { scope: 'table_session', burst: 120, windowSeconds: 60 },
  })
  async room(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('code') code: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    const view = await this.games.getRoom(
      { tableId: session.tableId, sessionId: session.id },
      code,
    );
    return this.withQuestion(view);
  }

  @Post('rooms/:code/join')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.game_join',
    primary: { scope: 'table_session', burst: 20, windowSeconds: 60 },
  })
  async join(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('code') code: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    const view = await this.games.joinRoom(
      { tableId: session.tableId, sessionId: session.id },
      code,
    );
    return this.withQuestion(view);
  }

  @Post('moves')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.game_move',
    primary: { scope: 'table_session', burst: 60, windowSeconds: 60 },
  })
  async move(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(moveSchema)) body: { code: string; move: Record<string, unknown> },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    const view = await this.games.move(
      { tableId: session.tableId, sessionId: session.id },
      body.code,
      body.move,
    );
    return this.withQuestion(view);
  }

  @Post('rooms/:code/reactions')
  @HttpCode(202)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.game_reaction',
    primary: { scope: 'table_session', burst: 10, windowSeconds: 10 },
  })
  async react(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('code') code: string,
    @Body(new ZodBody(reactionSchema)) body: { reaction: string },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.games.react(
      { tableId: session.tableId, sessionId: session.id },
      code,
      body.reaction,
    );
  }

  private withQuestion(view: Awaited<ReturnType<GamesService['getRoom']>>) {
    if (view.gameCode !== 'TRIVIA') return view;
    const questionId = (view.state as { questionId?: string | null }).questionId ?? null;
    return { ...view, question: triviaQuestion(questionId) };
  }
}

/** Admin: the catalogue, including games that are switched off. */
@Controller('admin/games')
@Roles('ADMIN')
export class AdminGamesController {
  constructor(private readonly games: GamesService) {}

  @Get()
  @RateLimit({
    name: 'admin.games_list',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async list() {
    const catalogue = await this.games.catalogue();
    return {
      data: catalogue.map((game) => ({
        code: game.code,
        name: { en: game.nameEn, bn: game.nameBn },
        minPlayers: game.minPlayers,
        maxPlayers: game.maxPlayers,
        isActive: game.isActive,
        sortOrder: game.sortOrder,
      })),
    };
  }

  @Post(':code/toggle')
  @HttpCode(200)
  @RateLimit({
    name: 'admin.games_toggle',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async toggle(
    @Param('code') code: string,
    @Body(new ZodBody(toggleSchema)) body: { isActive: boolean },
    @Req() request: RequestWithUser,
  ) {
    const game = await this.games.setActive(code.toUpperCase(), body.isActive, request.user!.id);
    return { item: { code: game.code, isActive: game.isActive } };
  }
}
