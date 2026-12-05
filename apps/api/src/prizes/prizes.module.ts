import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { FloorModule } from '../floor/floor.module';
import {
  AdminPrizeController,
  GuestPrizeController,
  StaffPrizeController,
} from './prizes.controller';
import { PrizesService } from './prizes.service';

/**
 * Prize coupons (D-44): redemption in integer paisa, once per visit, reversed with
 * the refund that kills the bill it was used on.
 */
@Module({
  imports: [AuditModule, BillingModule, FloorModule],
  controllers: [GuestPrizeController, StaffPrizeController, AdminPrizeController],
  providers: [PrizesService],
  exports: [PrizesService],
})
export class PrizesModule {}
