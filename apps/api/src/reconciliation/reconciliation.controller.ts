import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ZodBody } from '../common/zod.pipe';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { Roles } from '../security/decorators';
import { ReconciliationService } from './reconciliation.service';

const runSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    provider: z.enum(['SSLCOMMERZ', 'MOCK']).optional(),
    /** The downloaded report, pasted in. Omitted → read from SETTLEMENT_REPORT_DIR. */
    lines: z
      .array(
        z
          .object({
            reference: z.string().min(4).max(120),
            amount: z.string().regex(/^\d{1,9}\.\d{2}$/),
            currency: z.string().length(3),
          })
          .strict(),
      )
      .max(5000)
      .optional(),
  })
  .strict();

/** Admin-only: run the reconciliation for a day, and read recent runs. */
@Controller('admin/reconciliation')
@Roles('ADMIN')
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Post('run')
  @HttpCode(200)
  @RateLimit({
    name: 'admin.reconciliation_run',
    primary: { scope: 'account', burst: 10, windowSeconds: 300 },
  })
  async run(
    @Body(new ZodBody(runSchema))
    body: {
      date: string;
      provider?: 'SSLCOMMERZ' | 'MOCK';
      lines?: Array<{ reference: string; amount: string; currency: string }>;
    },
  ) {
    return this.reconciliation.runForDate(
      new Date(`${body.date}T00:00:00.000Z`),
      body.provider ?? 'MOCK',
      body.lines,
    );
  }

  @Get('runs')
  @RateLimit({
    name: 'admin.reconciliation_runs',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async runs(@Query('limit') limit?: string) {
    const parsed = limit ? Number.parseInt(limit, 10) : 30;
    return { items: await this.reconciliation.history(Math.min(Math.max(parsed || 30, 1), 100)) };
  }
}
