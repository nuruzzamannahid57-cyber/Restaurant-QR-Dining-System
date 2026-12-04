import { Body, Controller, Headers, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { SESSION_TOKEN_HEADER } from '../floor/floor.constants';
import { SessionsService } from '../floor/sessions.service';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Public, SkipCsrf } from '../security/decorators';
import { EbillService } from './ebill.service';

const emailSchema = z.object({ email: z.string().min(3).max(254) }).strict();

/**
 * Guest: email me my bill. The address is validated for header injection inside
 * `EbillService`, before it reaches the mailer — a schema regex alone would be the
 * wrong place for that rule, because the mailer is the thing being protected.
 */
@Controller('bills')
@Public()
export class EbillController {
  constructor(
    private readonly ebill: EbillService,
    private readonly sessions: SessionsService,
  ) {}

  @Post('email')
  // 202: the request is recorded and will be sent; the guest does not wait for SMTP.
  @HttpCode(202)
  @SkipCsrf()
  @RateLimit({ name: 'guest.bill_email', primary: { scope: 'ip', burst: 5, windowSeconds: 300 } })
  async email(
    @Headers(SESSION_TOKEN_HEADER) sessionToken: string | undefined,
    @Headers('x-device-id') deviceId: string | undefined,
    @Body(new ZodBody(emailSchema)) body: { email: string },
  ) {
    const { session } = await this.sessions.requireSession(sessionToken);
    return this.ebill.emailBill(session.id, session.tableId, body.email, {
      deviceKey: deviceId ?? null,
    });
  }
}
