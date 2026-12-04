import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import { GuestBillingController, StaffBillingController } from './billing.controller';
import { BillingService } from './billing.service';

/** Bills: totals in paisa, discounts with dual control, closing a settled table. */
@Module({
  imports: [AuditModule, FloorModule],
  controllers: [GuestBillingController, StaffBillingController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
