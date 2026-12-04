import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { FloorModule } from '../floor/floor.module';
import { MockGateway } from './mock.gateway';
import { PAYMENT_GATEWAY } from './gateway.port';
import { GuestPaymentsController, StaffPaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { SslcommerzGateway } from './sslcommerz.gateway';

/**
 * Gateway selection, read at start-up. The mock is a full implementation of the
 * same contract and signs its webhooks with HMAC-SHA256, so the whole path is
 * testable; SSLCommerz is the production aggregator (D-05).
 */
function gatewayProvider() {
  return {
    provide: PAYMENT_GATEWAY,
    useFactory: () => {
      const base = process.env.PUBLIC_BASE_URL ?? 'http://localhost:3000';
      if (process.env.PAYMENT_GATEWAY === 'sslcommerz') {
        return new SslcommerzGateway({
          storeId: process.env.SSLCOMMERZ_STORE_ID ?? '',
          storePassword: process.env.SSLCOMMERZ_STORE_PASSWORD ?? '',
          sandbox: process.env.SSLCOMMERZ_SANDBOX !== 'false',
          publicBaseUrl: base,
        });
      }
      return new MockGateway(
        process.env.MOCK_GATEWAY_SECRET ?? 'mock-gateway-secret-for-tests',
        base,
      );
    },
  };
}

@Module({
  imports: [AuditModule, BillingModule, FloorModule],
  controllers: [GuestPaymentsController, StaffPaymentsController],
  providers: [PaymentsService, gatewayProvider()],
  exports: [PaymentsService],
})
export class PaymentsModule {}
