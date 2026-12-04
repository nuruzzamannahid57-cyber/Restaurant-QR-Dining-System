import { Global, Module } from '@nestjs/common';
import { RealtimeBus } from './realtime.bus';

/** Global so any domain service can publish without importing the transport. */
@Global()
@Module({
  providers: [RealtimeBus],
  exports: [RealtimeBus],
})
export class RealtimeModule {}
