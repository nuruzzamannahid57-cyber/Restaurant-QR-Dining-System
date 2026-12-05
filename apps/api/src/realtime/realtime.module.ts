import { Global, Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database/database.module';
import { GameSocketBridge } from './game-socket.bridge';
import { RealtimeBus } from './realtime.bus';
import { RealtimeGateway } from './realtime.gateway';

/**
 * Realtime transport. Global so any domain service can publish to the bus without
 * importing Socket.IO, and so the gateway can resolve `Db` and `TokenService`
 * without every feature module having to re-export them.
 */
@Global()
@Module({
  imports: [AuthModule, DatabaseModule],
  providers: [RealtimeBus, GameSocketBridge, RealtimeGateway],
  exports: [RealtimeBus, GameSocketBridge],
})
export class RealtimeModule {}
