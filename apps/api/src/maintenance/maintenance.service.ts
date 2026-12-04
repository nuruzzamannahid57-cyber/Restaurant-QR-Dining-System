import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { AppLogger } from '../logging/logger.module';

/**
 * Housekeeping that keeps tables bounded (D-17 retention): expired refresh
 * tokens are deleted hourly. A restaurant generates a few thousand sessions a
 * month, so an hourly sweep is plenty and needs no scheduler dependency.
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
      60 * 60 * 1000,
    );
    // Do not keep the process alive just for a timer.
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<void> {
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
}
