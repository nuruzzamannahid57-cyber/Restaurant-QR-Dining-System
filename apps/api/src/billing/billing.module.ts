import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import { GuestBillingController, StaffBillingController } from './billing.controller';
import { EbillController } from './ebill.controller';
import { EbillService } from './ebill.service';
import { RecordingMailer } from '../mail/recording.mailer';
import { MAILER } from '../mail/mailer.port';
import { BillingService } from './billing.service';

/** Bills: totals in paisa, discounts with dual control, closing a settled table. */
@Module({
  imports: [AuditModule, FloorModule],
  controllers: [GuestBillingController, StaffBillingController, EbillController],
  providers: [
    BillingService,
    EbillService,
    // The mail transport is a port: tests assert on exactly what would be sent,
    // production substitutes a transactional provider behind the same interface.
    { provide: MAILER, useClass: RecordingMailer },
  ],
  exports: [BillingService],
})
export class BillingModule {}
