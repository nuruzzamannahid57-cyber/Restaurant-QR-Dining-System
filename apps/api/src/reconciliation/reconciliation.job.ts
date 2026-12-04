import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ReconciliationService } from './reconciliation.service';

/**
 * The daily reconciliation run.
 *
 * A once-a-day job that fires after 02:00 UTC (a venue in Dhaka closes around
 * 23:00 local, so the aggregator's cut-off has passed) and reconciles *yesterday*.
 * It is idempotent per day: the run is keyed by business date, so a restart in the
 * morning updates the same row instead of creating a second opinion. A missing
 * settlement file produces a FAILED run and an alert — the job never reports a
 * clean day it did not actually check.
 */
@Injectable()
export class ReconciliationJob implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReconciliationJob.name);
  private timer: NodeJS.Timeout | null = null;
  private lastRunDate: string | null = null;

  constructor(private readonly reconciliation: ReconciliationService) {}

  onModuleInit(): void {
    this.timer = setInterval(
      () => {
        void this.tick();
      },
      15 * 60 * 1000,
    );
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Exposed so a test can drive the schedule without waiting for a clock. */
  async tick(now: Date = new Date()): Promise<boolean> {
    // Freshness is checked every tick, not once a day: the whole point is to notice
    // that nobody has uploaded a report, and that is true at 09:00 as much as at 02:00.
    await this.reconciliation.checkReportFreshness(now);

    const day = now.toISOString().slice(0, 10);
    if (now.getUTCHours() < 2 || this.lastRunDate === day) return false;

    try {
      const result = await this.reconciliation.runYesterday();
      this.lastRunDate = day;
      if (result.status !== 'MATCHED') {
        this.logger.error('daily reconciliation did not match', {
          businessDate: result.businessDate,
          status: result.status,
          mismatches: result.mismatchCount,
        });
      }
      return true;
    } catch (error) {
      this.logger.warn('daily reconciliation failed to run', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return false;
    }
  }
}
