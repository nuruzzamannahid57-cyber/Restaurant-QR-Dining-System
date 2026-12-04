import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { EbillService } from './ebill.service';

/**
 * The admin side of the e-bill: what is pending, what failed, and a manual resend
 * (D-39). Delivery is asynchronous by design, so "the guest says it never arrived"
 * has to be answerable from our own records rather than from an SMTP log nobody kept.
 */
@Controller('admin/bill-emails')
@Roles('ADMIN')
export class EbillAdminController {
  constructor(private readonly ebill: EbillService) {}

  @Get()
  @RateLimit({
    name: 'admin.bill_emails',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async list(@Query('limit') rawLimit?: string) {
    const limit = Math.min(200, Math.max(1, Number.parseInt(rawLimit ?? '50', 10) || 50));
    const rows = await this.ebill.forAdmin(limit);
    return {
      items: rows.map((row) => ({
        id: row.id,
        billId: row.billId,
        // The address is part of what the admin needs to answer "did it go to her?".
        email: row.email,
        status: row.status,
        attempts: row.attempts,
        provider: row.provider,
        error: row.error,
        nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        sentAt: row.sentAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  @Post(':id/resend')
  @HttpCode(202)
  @RateLimit({
    name: 'admin.bill_email_resend',
    primary: { scope: 'account', burst: 20, windowSeconds: 60 },
  })
  async resend(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: RequestWithUser) {
    return this.ebill.resend(id, { id: request.user?.id ?? '' });
  }
}
