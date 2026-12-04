import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { AppConfigService } from '../config/config.module';
import { FloorModule } from '../floor/floor.module';
import { MockGateway } from './mock.gateway';
import { PAYMENT_GATEWAY } from './gateway.port';
import { GuestPaymentsController, StaffPaymentsController } from './payments.controller';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';
import { PaymentsService } from './payments.service';
import { PaymentVelocityService } from './velocity.service';
import { SslcommerzGateway } from './sslcommerz.gateway';

/**
 * Gateway selection, from the validated configuration only (never from raw
 * `process.env` at request time). The choice is already constrained at boot:
 * production must be SSLCommerz, and mock construction is refused there.
 */
function gatewayProvider() {
  return {
    provide: PAYMENT_GATEWAY,
    inject: [AppConfigService],
    useFactory: (config: AppConfigService) => {
      const payments = config.all.payments;

      if (payments.gateway === 'sslcommerz') {
        const settings = payments.sslcommerz;
        if (!settings) throw new Error('SSLCommerz is selected but not configured');
        return new SslcommerzGateway({ ...settings, publicBaseUrl: payments.returnBaseUrl });
      }

      if (!payments.mockSecret) {
        throw new Error('MOCK_GATEWAY_SECRET is required when PAYMENT_GATEWAY=mock');
      }
      return new MockGateway(payments.mockSecret, payments.returnBaseUrl);
    },
  };
}

@Module({
  imports: [AuditModule, BillingModule, FloorModule],
  controllers: [GuestPaymentsController, StaffPaymentsController, RefundsController],
  providers: [PaymentsService, PaymentVelocityService, RefundsService, gatewayProvider()],
  exports: [PaymentsService],
})
export class PaymentsModule {}
