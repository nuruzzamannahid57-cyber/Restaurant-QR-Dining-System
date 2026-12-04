import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuditModule } from '../audit/audit.module';
import { TrafficModule } from '../traffic/traffic.module';
import { AdminTablesController } from './admin.controller';
import { GuestController } from './guest.controller';
import { StaffFloorController } from './staff.controller';
import { SessionsService } from './sessions.service';
import { TablesService } from './tables.service';

/** Floor domain: tables, QR tokens, table sessions and seating requests. */
@Module({
  imports: [AuthModule, AuditModule, TrafficModule],
  controllers: [GuestController, StaffFloorController, AdminTablesController],
  providers: [TablesService, SessionsService],
  exports: [TablesService, SessionsService],
})
export class FloorModule {}
