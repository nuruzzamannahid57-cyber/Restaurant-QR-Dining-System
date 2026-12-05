import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import {
  GuestBillingController,
  StaffBillingController,
  StaffTableBillController,
} from './billing.controller';
import { EbillAdminController } from './ebill.admin.controller';
import { EbillController } from './ebill.controller';
import { EbillDispatcher } from './ebill.dispatcher';
import { EbillService } from './ebill.service';
import { BillingService } from './billing.service';

/** Bills: totals in paisa, discounts with dual control, closing a settled table. */
@Module({
  imports: [AuditModule, FloorModule],
  controllers: [
    GuestBillingController,
    StaffBillingController,
    StaffTableBillController,
    EbillController,
    EbillAdminController,
  ],
  providers: [
    BillingService,
    EbillService,
    EbillDispatcher,
    // The mail transport comes from `MailModule`, chosen by the validated
    // environment: SMTP in production, the recorder in tests. Nothing here binds a
    // transport, so a test double cannot become the default by accident (D-39).
  ],
  exports: [BillingService],
})
export class BillingModule {}
