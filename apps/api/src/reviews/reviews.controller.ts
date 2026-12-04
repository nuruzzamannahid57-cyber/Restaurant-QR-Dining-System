import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { ReviewsService } from './reviews.service';

const submitSchema = z
  .object({
    menuItemId: z.string().uuid(),
    rating: z.number().int().min(1).max(5),
    comment: z.string().trim().max(1000).nullable().optional(),
    isAnonymous: z.boolean().optional(),
    customerName: z.string().trim().max(60).nullable().optional(),
  })
  .strict();

const moderateSchema = z
  .object({
    action: z.enum(['PUBLISH', 'HIDE']),
    reason: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

/** Guest surface: write one review per dish, read back only your own. */
@Controller('reviews')
@Public()
export class GuestReviewsController {
  constructor(
    private readonly reviews: ReviewsService,
    private readonly sessions: SessionsService,
  ) {}

  @Post()
  @HttpCode(201)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.review_submit',
    primary: { scope: 'ip', burst: 10, windowSeconds: 300 },
  })
  async submit(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(submitSchema))
    body: {
      menuItemId: string;
      rating: number;
      comment?: string | null;
      isAnonymous?: boolean;
      customerName?: string | null;
    },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.reviews.submit(session.id, body);
  }

  // Declared before `:id`, or "mine" would be parsed as an id.
  @Get('mine')
  @RateLimit({ name: 'guest.review_mine', primary: { scope: 'ip', burst: 60, windowSeconds: 60 } })
  async mine(@Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return { items: await this.reviews.mine(session.id) };
  }

  @Get(':id')
  @RateLimit({ name: 'guest.review_get', primary: { scope: 'ip', burst: 60, windowSeconds: 60 } })
  async one(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.reviews.forSession(id, session.id);
  }
}

/** Public: what the menu shows. Only PUBLISHED reviews ever appear here. */
@Controller('menu/items')
@Public()
export class PublicReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get(':id/reviews')
  @RateLimit({
    name: 'guest.menu_reviews',
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
  })
  async published(@Param('id', new ParseUUIDPipe()) id: string, @Query('limit') limit?: string) {
    const parsed = limit ? Number.parseInt(limit, 10) : 20;
    return {
      items: await this.reviews.publishedForMenuItem(id, Number.isFinite(parsed) ? parsed : 20),
    };
  }
}

/** Staff moderation queue. */
@Controller('staff/reviews')
@Roles('ADMIN')
export class StaffReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Get()
  @RateLimit({
    name: 'staff.reviews_queue',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async queue(@Query('status') status?: string) {
    const allowed = status === 'PUBLISHED' || status === 'HIDDEN' ? status : 'PENDING';
    return { items: await this.reviews.moderationQueue(allowed) };
  }

  @Post(':id/moderate')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.review_moderate',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async moderate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(moderateSchema)) body: { action: 'PUBLISH' | 'HIDE'; reason?: string | null },
    @Req() request: RequestWithUser,
  ) {
    const actor: AdminActor = { id: request.user!.id, role: request.user!.role };
    return this.reviews.moderate(id, body, actor);
  }
}
