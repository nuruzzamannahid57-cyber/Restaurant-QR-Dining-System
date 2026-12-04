import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentMethod } from '@qrdining/shared';
import {
  CheckoutInput,
  CheckoutResult,
  PaymentGatewayPort,
  VerifiedTransaction,
  WebhookRequest,
} from './gateway.port';

/**
 * The mock gateway: a real implementation of the same contract, with an HMAC
 * signature and an in-memory ledger. It exists so the whole payment path —
 * checkout, signed webhook, server-side re-query, settlement — is exercised in
 * tests and in local development without an aggregator account.
 */
export class MockGateway implements PaymentGatewayPort {
  readonly provider = 'MOCK' as const;
  readonly label = 'Mock gateway (development)';

  private readonly ledger = new Map<string, VerifiedTransaction>();

  constructor(
    private readonly secret: string,
    private readonly publicBaseUrl: string,
  ) {}

  available(method: PaymentMethod): boolean {
    return method !== 'CASH';
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    this.ledger.set(input.providerReference, {
      transactionId: `mock_${input.providerReference}`,
      amount: input.amount,
      currency: input.currency,
      status: 'SUCCESS',
      method: 'MOCK',
      raw: { reference: input.providerReference },
    });
    return { redirectUrl: `${this.publicBaseUrl}/mock-pay/${input.providerReference}` };
  }

  /** Signature covers the raw body, so field re-ordering cannot be used to forge. */
  verifySignature(request: WebhookRequest): boolean {
    const provided = request.headers['x-mock-signature'];
    if (!provided) return false;
    const expected = this.sign(request.rawBody);
    const left = Buffer.from(provided, 'utf8');
    const right = Buffer.from(expected, 'utf8');
    return left.length === right.length && timingSafeEqual(left, right);
  }

  sign(rawBody: Buffer): string {
    return createHmac('sha256', this.secret).update(rawBody).digest('hex');
  }

  externalEventId(fields: Readonly<Record<string, string>>): string | null {
    return fields.eventId ?? null;
  }

  providerReference(fields: Readonly<Record<string, string>>): string | null {
    return fields.reference ?? null;
  }

  async fetchTransaction(providerReference: string): Promise<VerifiedTransaction> {
    const entry = this.ledger.get(providerReference);
    if (!entry) throw new Error(`unknown mock reference ${providerReference}`);
    return entry;
  }

  /** Test/dev helper: force the ledger to report a specific outcome. */
  setTransaction(providerReference: string, transaction: VerifiedTransaction): void {
    this.ledger.set(providerReference, transaction);
  }
}
