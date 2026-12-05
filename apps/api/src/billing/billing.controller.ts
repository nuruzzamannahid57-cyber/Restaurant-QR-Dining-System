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
import { Public, RequireStepUp, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { BillingService } from './billing.service';

const discountSchema = z
  .object({
    amount: z.string().regex(/^\d{1,7}\.\d{2}$/),
    note: z.string().trim().max(200).nullable().optional(),
    secondApproverId: z.string().uuid().nullable().optional(),
  })
  .strict();

/** The guest's bill: read it, ask for it. Paying lives in the payments module. */
@Controller('bills')
@Public()
export class GuestBillingController {
  constructor(
    private readonly billing: BillingService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('current')
  @RateLimit({
    name: 'guest.bill_current',
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
  })
  async current(
    @Headers(SESSION_TOKEN_HEADER) sessionToken?: string,
    @Query('shares') shares?: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    const view = await this.billing.forSession(session.id, session.tableId);
    const count = shares ? Number.parseInt(shares, 10) : undefined;
    return count && count > 1
      ? {
          ...view,
          equalShares: {
            count,
            shares: (await import('./bill.math')).splitEqually(view.total, count),
          },
        }
      : view;
  }

  @Post('request')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.bill_request',
    primary: { scope: 'ip', burst: 10, windowSeconds: 300 },
  })
  async request(@Headers(SESSION_TOKEN_HEADER) sessionToken?: string) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.billing.request(session.id, session.tableId);
  }
}

/** Cashier and admin: discounts (with dual control) and closing a settled bill. */
@Controller('staff/bills')
@Roles('CASHIER', 'ADMIN')
export class StaffBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get(':id')
  @RateLimit({
    name: 'staff.bill_get',
    primary: { scope: 'account', burst: 240, windowSeconds: 60 },
  })
  async get(@Param('id', new ParseUUIDPipe()) id: string, @Query('shares') shares?: string) {
    const count = shares ? Number.parseInt(shares, 10) : undefined;
    return this.billing.forStaff(id, count);
  }

  @Post(':id/discount')
  @HttpCode(200)
  @RequireStepUp('DISCOUNT')
  @RateLimit({
    name: 'staff.bill_discount',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async discount(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body(new ZodBody(discountSchema))
    body: { amount: string; note?: string | null; secondApproverId?: string | null },
    @Req() request: RequestWithUser,
  ) {
    return this.billing.applyDiscount(id, body, actorOf(request));
  }

  @Post(':id/close')
  @HttpCode(200)
  @RateLimit({
    name: 'staff.bill_close',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async close(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.billing.close(id, actorOf(request));
  }
}

/**
 * Cashier-first bill lookup: by table, because that is how the floor is described
 * ("table 4 wants to pay"), not by an opaque bill id nobody has written down.
 */
@Controller('staff/tables')
@Roles('CASHIER', 'ADMIN')
export class StaffTableBillController {
  constructor(private readonly billing: BillingService) {}

  @Get(':id/bill')
  @RateLimit({
    name: 'staff.table_bill',
    primary: { scope: 'account', burst: 120, windowSeconds: 60 },
  })
  async bill(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.billing.forTable(id);
  }
}

function actorOf(request: RequestWithUser): AdminActor {
  return { id: request.user!.id, role: request.user!.role };
}
