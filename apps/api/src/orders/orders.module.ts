import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import { GuestOrdersController } from './guest-orders.controller';
import { OrdersService } from './orders.service';
import { StaffOrdersController } from './staff-orders.controller';
import { WaiterCallsService } from './waiter-calls.service';

/** Ordering: rounds, statuses, kitchen queue, ETA and waiter calls. */
@Module({
  imports: [AuditModule, FloorModule],
  controllers: [GuestOrdersController, StaffOrdersController],
  providers: [OrdersService, WaiterCallsService],
  exports: [OrdersService, WaiterCallsService],
})
export class OrdersModule {}
