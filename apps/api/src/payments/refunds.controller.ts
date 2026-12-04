import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { RequireStepUp, Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { RefundsService } from './refunds.service';

const refundSchema = z
  .object({
    amount: z.string().regex(/^\d{1,9}\.\d{2}$/),
    reason: z.string().trim().min(3).max(200),
    secondApproverId: z.string().uuid().nullable().optional(),
  })
  .strict();

const voidSchema = z
  .object({
    reason: z.string().trim().min(3).max(200),
  })
  .strict();

/**
 * Refunds and voids. Both require a `REFUND`-scoped step-up token; a refund above
 * the dual-control threshold additionally requires a second approver in the body
 * (see `RefundsService`).
 */
@Controller('staff/payments')
@Roles('CASHIER', 'ADMIN')
export class RefundsController {
  constructor(private readonly refunds: RefundsService) {}

  @Post(':id/refund')
  @HttpCode(200)
  @RequireStepUp('REFUND')
  @RateLimit({
    name: 'staff.payment_refund',
    primary: { scope: 'account', burst: 20, windowSeconds: 60 },
  })
  async refund(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(refundSchema))
    body: { amount: string; reason: string; secondApproverId?: string | null },
    @Req() request: RequestWithUser,
  ) {
    return this.refunds.refund(id, body, actorOf(request));
  }

  @Post(':id/void')
  @HttpCode(200)
  @RequireStepUp('REFUND')
  @RateLimit({
    name: 'staff.payment_void',
    primary: { scope: 'account', burst: 20, windowSeconds: 60 },
  })
  async void(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(voidSchema)) body: { reason: string },
    @Req() request: RequestWithUser,
  ) {
    return this.refunds.void(id, body, actorOf(request));
  }

  @Get(':id/refunds')
  @RateLimit({
    name: 'staff.payment_refunds',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async list(@Param('id', new ParseUUIDPipe()) id: string) {
    return { items: await this.refunds.list(id) };
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
