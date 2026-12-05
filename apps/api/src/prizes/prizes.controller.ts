import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, RequireStepUp, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { PrizesService } from './prizes.service';

const couponSchema = z
  .object({
    // Codes are read off a phone screen, so accept what a person would type:
    // lowercase, with or without the dashes, then normalise server-side.
    code: z
      .string()
      .trim()
      .min(4)
      .max(24)
      .regex(/^[A-Za-z0-9-]+$/),
  })
  .strict();

/** The guest applies their own prize to their own visit's bill. */
@Controller('bills')
@Public()
export class GuestPrizeController {
  constructor(
    private readonly prizes: PrizesService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('coupon')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.bill_coupon',
    // A code has ~10¹² possibilities, so guessing is hopeless anyway; this only
    // stops a script from fishing for the 404 vs 403 vs 409 oracle at speed.
    primary: { scope: 'ip', burst: 8, windowSeconds: 300 },
  })
  async apply(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Body(new ZodBody(couponSchema)) body: { code: string },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.prizes.redeemForSession(session.id, session.tableId, body.code);
  }
}

/** The till applies a prize the guest read out, under a DISCOUNT step-up. */
@Controller('staff/bills')
@Roles('CASHIER', 'ADMIN')
export class StaffPrizeController {
  constructor(private readonly prizes: PrizesService) {}

  @Post(':id/coupon')
  @HttpCode(200)
  @RequireStepUp('DISCOUNT')
  @RateLimit({
    name: 'staff.bill_coupon',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async apply(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(couponSchema)) body: { code: string },
    @Req() request: RequestWithUser,
  ) {
    const actor: AdminActor = { id: request.user!.id, role: request.user!.role };
    return this.prizes.redeemForStaff(id, body.code, actor);
  }
}

/** Admin: how much of today's prize budget has been spent. */
@Controller('admin/prizes')
@Roles('ADMIN')
export class AdminPrizeController {
  constructor(private readonly prizes: PrizesService) {}

  @Get('budget')
  @RateLimit({
    name: 'admin.prize_budget',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  budget() {
    return this.prizes.budget();
  }
}
