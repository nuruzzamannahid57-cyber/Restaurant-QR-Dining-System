import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AppConfigService } from '../config/config.module';
import { FileSettlementReportSource } from './file-report.source';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationJob } from './reconciliation.job';
import { ReconciliationService } from './reconciliation.service';
import { SETTLEMENT_REPORT_SOURCE } from './settlement-report.port';

/**
 * The settlement report is read from disk (one JSON per provider and day) because
 * SSLCommerz does not push one; an admin usually downloads it from the panel. A
 * missing file fails the run rather than passing it.
 */
function reportSourceProvider() {
  return {
    provide: SETTLEMENT_REPORT_SOURCE,
    inject: [AppConfigService],
    // From the validated configuration, like every other operational path — a raw
    // `process.env` read here would be the one setting no boot check covers.
    useFactory: (config: AppConfigService) =>
      new FileSettlementReportSource(config.all.settlementReportDir),
  };
}

@Module({
  imports: [AuditModule],
  controllers: [ReconciliationController],
  providers: [ReconciliationService, ReconciliationJob, reportSourceProvider()],
  exports: [ReconciliationService],
})
export class ReconciliationModule {}
