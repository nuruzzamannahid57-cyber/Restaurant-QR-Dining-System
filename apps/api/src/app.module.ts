import { MiddlewareConsumer, Module, NestModule, Provider } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AuthModule } from './auth/auth.module';
import { AppConfigService, ConfigModule } from './config/config.module';
import { ProblemFilter } from './common/problem.filter';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { LoggingModule, AppLogger } from './logging/logger.module';
import { RequestLoggingMiddleware } from './logging/request-logging.middleware';
import { MaintenanceService } from './maintenance/maintenance.service';
import { RateLimitGuard } from './rate-limit/rate-limit.guard';
import { RateLimitModule } from './rate-limit/rate-limit.module';
import { CsrfGuard } from './security/csrf.guard';
import { CsrfService } from './security/csrf.service';
import { JwtAuthGuard } from './security/jwt-auth.guard';
import { RolesGuard } from './security/roles.guard';
import { StepUpGuard } from './security/step-up.guard';
import { AnalyticsModule } from './analytics/analytics.module';
import { GamesModule } from './games/games.module';
import { PrizesModule } from './prizes/prizes.module';
import { SettingsModule } from './settings/settings.module';
import { TrafficModule } from './traffic/traffic.module';
import { FloorModule } from './floor/floor.module';
import { MenuModule } from './menu/menu.module';
import { BillingModule } from './billing/billing.module';
import { MailModule } from './mail/mail.module';
import { OrdersModule } from './orders/orders.module';
import { PaymentsModule } from './payments/payments.module';
import { ReconciliationModule } from './reconciliation/reconciliation.module';
import { ReviewsModule } from './reviews/reviews.module';
import { RealtimeModule } from './realtime/realtime.module';
import { UploadsModule } from './uploads/uploads.module';
import { UsersModule } from './users/users.module';

/**
 * Guard order matters and is asserted by test/guard-order.spec.ts:
 *   1. rate limit  — cheapest rejection, protects everything behind it
 *   2. auth        — who is calling
 *   3. CSRF        — did the browser really mean it
 *   4. step-up     — is this particular action re-authorised
 *   5. roles       — is this role allowed
 */
const globalGuards: Provider[] = [
  { provide: APP_GUARD, useClass: RateLimitGuard },
  { provide: APP_GUARD, useClass: JwtAuthGuard },
  { provide: APP_GUARD, useClass: CsrfGuard },
  { provide: APP_GUARD, useClass: StepUpGuard },
  { provide: APP_GUARD, useClass: RolesGuard },
];

@Module({
  imports: [
    ConfigModule,
    LoggingModule,
    DatabaseModule,
    TrafficModule,
    RateLimitModule,
    AuditModule,
    HealthModule,
    AuthModule,
    FloorModule,
    MenuModule,
    MailModule,
    BillingModule,
    OrdersModule,
    PaymentsModule,
    ReconciliationModule,
    ReviewsModule,
    GamesModule,
    PrizesModule,
    AnalyticsModule,
    RealtimeModule,
    UploadsModule,
    UsersModule,
    SettingsModule,
  ],
  providers: [
    ...globalGuards,
    { provide: APP_FILTER, useClass: ProblemFilter },
    CsrfService,
    MaintenanceService,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestLoggingMiddleware).forRoutes('*');
  }
}

export { AppConfigService, AppLogger };
