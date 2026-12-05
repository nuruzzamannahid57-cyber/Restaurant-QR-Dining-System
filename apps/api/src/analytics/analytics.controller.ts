import { Controller, Get, Header, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { RequireStepUp, Roles } from '../security/decorators';
import { RequestWithUser } from '../security/jwt-auth.guard';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { AnalyticsService } from './analytics.service';
import { toCsv, toXlsx } from './export';
import { QueryBudget } from './query-budget';

/**
 * Admin analytics. Every route is ADMIN-only and every route is bounded: the
 * range is capped at 366 days, the export at 20 000 rows, and at most two
 * analytics queries run at once per process.
 */
@Controller('admin/analytics')
@Roles('ADMIN')
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly budget: QueryBudget,
  ) {}

  @Get('summary')
  @RateLimit({
    name: 'admin.analytics_summary',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async summary(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.summary(this.budget.parse(from, to));
  }

  @Get('timeseries')
  @RateLimit({
    name: 'admin.analytics_timeseries',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async timeseries(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.timeseries(this.budget.parse(from, to));
  }

  @Get('top-items')
  @RateLimit({
    name: 'admin.analytics_top_items',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async topItems(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
  ) {
    const range = this.budget.parse(from, to);
    const parsed = limit === undefined ? 10 : Number.parseInt(limit, 10);
    // The cap lives here, not in the client: an unbounded LIMIT is a free scan.
    const capped = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 100) : 10;
    return this.analytics.topItems(range, capped);
  }

  @Get('peak-hours')
  @RateLimit({
    name: 'admin.analytics_peak_hours',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async peakHours(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.peakHours(this.budget.parse(from, to));
  }

  @Get('payment-methods')
  @RateLimit({
    name: 'admin.analytics_payment_methods',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async paymentMethods(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.paymentMethods(this.budget.parse(from, to));
  }

  @Get('table-turnover')
  @RateLimit({
    name: 'admin.analytics_turnover',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async turnover(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.tableTurnover(this.budget.parse(from, to));
  }

  @Get('ratings')
  @RateLimit({
    name: 'admin.analytics_ratings',
    primary: { scope: 'account', burst: 30, windowSeconds: 60 },
  })
  async ratings(@Query('from') from?: string, @Query('to') to?: string) {
    return this.analytics.ratings(this.budget.parse(from, to));
  }

  /**
   * Streamed export. Step-up is required because this is the one analytics
   * route that leaves the building with the restaurant's numbers in it, and the
   * export itself is audited (who exported which range, in which format).
   */
  @Get('export')
  @RequireStepUp('ANALYTICS_EXPORT')
  @RateLimit({
    name: 'admin.analytics_export',
    primary: { scope: 'account', burst: 5, windowSeconds: 600 },
  })
  @Header('Cache-Control', 'no-store')
  async export(
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('format') format: string | undefined,
    @Req() request: RequestWithUser,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    const range = this.budget.parse(from, to);
    const sheets = await this.analytics.exportSheets(range);
    const kind = format === 'xlsx' ? 'xlsx' : 'csv';
    await this.analytics.recordExport(range, kind, request.user!.id);

    const filename = `analytics_${range.fromLabel}_${range.toLabel}.${kind}`;
    response.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    if (kind === 'xlsx') {
      response.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      return new StreamableFile(toXlsx(sheets));
    }
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return new StreamableFile(Buffer.from(toCsv(sheets), 'utf8'));
  }
}
