import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { AppLogger } from '../logging/logger.module';

/**
 * Housekeeping that keeps tables bounded (D-17 retention). Runs every ten minutes
 * because it now has a time-critical job: a cash request that nobody confirms in
 * fifteen minutes has to be cancelled, or a table stays "awaiting payment" for
 * ever. The sweep is in-process and needs no scheduler dependency.
 */
@Injectable()
export class MaintenanceService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly logger: AppLogger,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(
      () => {
        void this.sweep();
      },
      10 * 60 * 1000,
    );
    // Do not keep the process alive just for a timer.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
    await this.expirePayments();
    try {
      const deleted = await this.db.refreshTokens.deleteExpired(
        new Date(Date.now() - 24 * 60 * 60 * 1000),
      );
      if (deleted > 0) this.logger.info('purged expired refresh tokens', { deleted });
    } catch (error) {
      this.logger.warn('refresh-token purge failed', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  /**
   * Cancels payment attempts whose window has closed. Only INITIATED/PENDING rows
   * are touched: a SUCCESS row is money in the bank and must never be swept.
   */
  async expirePayments(): Promise<number> {
    try {
      const expired = await this.db.payments.listExpired(new Date(), 200);
      for (const payment of expired) {
        await this.db.payments.update(payment.id, {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: 'expired',
        });
      }
      if (expired.length > 0)
        this.logger.info('cancelled expired payments', { count: expired.length });
      return expired.length;
    } catch (error) {
      this.logger.warn('payment expiry sweep failed', {
        reason: error instanceof Error ? error.name : 'unknown',
      });
      return 0;
    }
  }
}
