import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import { AdminMenuController } from './admin-menu.controller';
import { GuestMenuController } from './guest-menu.controller';
import { MenuService } from './menu.service';

/** Menu: categories, dishes, spicy levels, add-ons and availability. */
@Module({
  imports: [AuditModule, FloorModule],
  controllers: [GuestMenuController, AdminMenuController],
  providers: [MenuService],
  exports: [MenuService],
})
export class MenuModule {}
