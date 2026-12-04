import { Global, Module } from '@nestjs/common';
import { MemoryRateLimitStore } from './rate-limit.store';
import { RateLimitService, RATE_LIMIT_STORE } from './rate-limit.service';

@Global()
@Module({
  providers: [
    {
      provide: RATE_LIMIT_STORE,
      // Single-process counters. See docs/dependencies.md — the interface is the
      // seam for a Redis-backed store if the API is ever scaled horizontally.
      useFactory: () => new MemoryRateLimitStore(),
    },
    RateLimitService,
  ],
  exports: [RATE_LIMIT_STORE, RateLimitService],
})
export class RateLimitModule {}
