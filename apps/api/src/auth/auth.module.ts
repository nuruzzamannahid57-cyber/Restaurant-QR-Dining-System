import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { MemoryTtlStore } from '../rate-limit/rate-limit.store';
import { AuthController } from './auth.controller';
import { AuthService, CHALLENGE_STORE } from './auth.service';
import { BreachCheckService } from './breach-check.service';
import { LockoutService } from './lockout.service';
import { MfaService } from './mfa.service';
import { PasswordService } from './password.service';
import { TokenService } from './token.service';

@Module({
  imports: [AuditModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    PasswordService,
    MfaService,
    LockoutService,
    BreachCheckService,
    // Short-lived MFA challenge counters. A restart drops them, which costs the
    // user one extra password entry and nothing else.
    { provide: CHALLENGE_STORE, useClass: MemoryTtlStore },
  ],
  exports: [AuthService, TokenService, PasswordService, MfaService, LockoutService],
})
export class AuthModule {}
