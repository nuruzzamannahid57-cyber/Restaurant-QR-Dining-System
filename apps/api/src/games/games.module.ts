import { Module, OnModuleInit } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorModule } from '../floor/floor.module';
import { SettingsModule } from '../settings/settings.module';
import { AdminGamesController, GamesController } from './games.controller';
import { GamesService } from './games.service';
import { GamesSocketHandler } from './games.socket';

@Module({
  imports: [AuditModule, SettingsModule, FloorModule],
  controllers: [GamesController, AdminGamesController],
  providers: [GamesService, GamesSocketHandler],
  exports: [GamesService],
})
export class GamesModule implements OnModuleInit {
  constructor(private readonly games: GamesService) {}

  /** The catalogue is data, not code: seeding on boot keeps both drivers equal. */
  async onModuleInit(): Promise<void> {
    await this.games.ensureCatalogue();
  }
}
