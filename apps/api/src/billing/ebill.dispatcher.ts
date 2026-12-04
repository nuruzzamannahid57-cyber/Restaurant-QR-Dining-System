import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EbillService } from './ebill.service';

/**
 * The e-bill dispatcher (D-39).
 *
 * A small interval rather than a queue product: there is one process per venue, the
 * work is a few hundred rows a day, and leasing lives in the database
 * (`claimDue`), so a second instance is safe without either of them owning a broker.
 * The interval exists so a send never happens inside a guest's request — an SMTP
 * server that takes twenty seconds to answer must not become a twenty-second
 * checkout.
 */
@Injectable()
export class EbillDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EbillDispatcher.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly ebill: EbillService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tick();
    }, 5_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Exposed so a test (or an operator command) can drive it directly. */
  async tick(now: Date = new Date()): Promise<boolean> {
    if (this.running) return false;
    this.running = true;
    try {
      const result = await this.ebill.dispatchDue(now);
      if (result.sent > 0 || result.failed > 0) {
        this.logger.log(
          `e-bill dispatch: ${result.sent} sent, ${result.failed} given up, ${result.deferred} deferred`,
        );
      }
      return result.sent > 0 || result.failed > 0;
    } catch (error) {
      // A dispatcher that throws on every tick would flood the log; one line per
      // failure is enough, and the next tick tries again.
      this.logger.warn(
        `e-bill dispatch pass failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return false;
    } finally {
      this.running = false;
    }
  }
}
