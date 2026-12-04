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
import { currentContext } from '../common/request-context';
import { ZodBody } from '../common/zod.pipe';
import { ApiError } from '../common/problem';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { AdminActor } from '../floor/tables.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, RequireStepUp, Roles, SkipCsrf } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { PaymentsService } from './payments.service';

const startSchema = z
  .object({
    method: z.enum(['BKASH', 'NAGAD', 'ROCKET', 'BANK', 'CARD', 'CASH']),
    splitType: z.enum(['NONE', 'ITEMS', 'EQUAL']).optional(),
    splitShareIndex: z.number().int().min(1).max(50).nullable().optional(),
    splitShareCount: z.number().int().min(2).max(50).nullable().optional(),
  })
  .strict();

/** Guest payment surface: start a payment, and look at your own payment. */
@Controller()
@Public()
export class GuestPaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('payments')
  @HttpCode(201)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.payment_start',
    // A flood ceiling, not a fairness control. The whole room shares one public
    // address, so this number has to clear a busy hour (forty tables paying at once
    // is normal trade); *who* may pay is decided by `PaymentVelocityService`, which
    // counts per session, per table and — for failures — per device (D-38).
    primary: { scope: 'ip', burst: 120, windowSeconds: 60 },
    offSite: { scope: 'ip', burst: 30, windowSeconds: 60 },
  })
  async start(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-device-id') deviceId: string | undefined,
    @Body(new ZodBody(startSchema))
    body: {
      method: 'BKASH' | 'NAGAD' | 'ROCKET' | 'BANK' | 'CARD' | 'CASH';
      splitType?: 'NONE' | 'ITEMS' | 'EQUAL';
      splitShareIndex?: number | null;
      splitShareCount?: number | null;
    },
  ) {
    if (!idempotencyKey || !/^[A-Za-z0-9_-]{16,80}$/.test(idempotencyKey)) {
      throw new ApiError('VALIDATION_FAILED', 'Send an Idempotency-Key header (16–80 chars).');
    }
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.payments.start(
      session.id,
      session.tableId,
      { ...body, idempotencyKey },
      { ip: currentContext()?.clientIp ?? null, deviceId: deviceId ?? null },
    );
  }

  /**
   * Where the hosted checkout sends the guest back. Deliberately does not trust
   * the query string: it looks the payment up by `tran_id` and settles only if the
   * gateway's own transaction search agrees. Safe to hit twice.
   */
  @Get('payments/returns/:provider')
  @RateLimit({
    name: 'guest.payment_return',
    primary: { scope: 'ip', burst: 60, windowSeconds: 60 },
  })
  async returned(@Param('provider') provider: string, @Query('tran_id') tranId?: string) {
    if (provider !== 'mock' && provider !== 'sslcommerz') {
      throw new ApiError('NOT_FOUND', 'Unknown provider.');
    }
    if (!tranId) throw new ApiError('VALIDATION_FAILED', 'Missing tran_id.');
    return this.payments.settleFromReturn(tranId);
  }

  @Get('payments/:id')
  @RateLimit({ name: 'guest.payment_get', primary: { scope: 'ip', burst: 120, windowSeconds: 60 } })
  async get(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.payments.get(id, session.id);
  }

  /**
   * Gateway webhook. Public by necessity (the gateway has no session), authenticated
   * by the signature, protected by the replay store and by the server-side
   * re-query — see `PaymentsService.handleWebhook`.
   */
  @Post('payments/webhooks/:provider')
  @HttpCode(200)
  @SkipCsrf()
  @RateLimit({
    name: 'guest.payment_webhook',
    primary: { scope: 'ip', burst: 240, windowSeconds: 60 },
  })
  async webhook(
    @Param('provider') provider: string,
    @Req() request: RequestWithUser & { rawBody?: Buffer },
    @Body() body: Record<string, unknown>,
  ) {
    if (provider !== 'mock' && provider !== 'sslcommerz') {
      throw new ApiError('NOT_FOUND', 'Unknown provider.');
    }
    // A prototype-less map, and never a `__proto__`/`constructor` key: the field
    // names here come from the request and are later used as lookup keys.
    const fields = Object.create(null) as Record<string, string>;
    for (const [key, value] of Object.entries(body ?? {})) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (value === null || value === undefined) continue;
      fields[key] = String(value);
    }
    return this.payments.handleWebhook({
      rawBody: request.rawBody ?? Buffer.from(JSON.stringify(body ?? {})),
      contentType: request.headers['content-type'] as string | undefined,
      headers: {
        'x-mock-signature': request.headers['x-mock-signature'] as string | undefined,
      },
      fields,
    });
  }
}

/** Cash confirmation: a human says the money is in the drawer. */
@Controller('staff/payments')
@Roles('CASHIER', 'ADMIN')
export class StaffPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post(':id/cash-confirm')
  @HttpCode(200)
  @RequireStepUp('CASH_CONFIRM')
  @RateLimit({
    name: 'staff.cash_confirm',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async confirm(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    const actor: AdminActor = { id: request.user!.id, role: request.user!.role };
    return this.payments.confirmCash(id, actor);
  }
}
