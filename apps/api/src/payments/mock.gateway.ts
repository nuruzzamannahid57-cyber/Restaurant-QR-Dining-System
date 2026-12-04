import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentMethod } from '@qrdining/shared';
import { RETIRED_MOCK_SECRET } from '../config/env.schema';
import {
  CheckoutInput,
  CheckoutResult,
  GatewayLookupError,
  PaymentGatewayPort,
  TransactionLookup,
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
  ) {
    // Three independent refusals: the mock is a development tool, it cannot exist
    // without a secret of its own, and the secret that shipped in git history is
    // treated as public knowledge.
    if (process.env.NODE_ENV === 'production') {
      throw new Error('the mock payment gateway cannot be constructed in production');
    }
    if (!secret) {
      throw new Error('the mock payment gateway requires a secret (MOCK_GATEWAY_SECRET)');
    }
    if (secret === RETIRED_MOCK_SECRET) {
      throw new Error('refusing the retired default mock gateway secret; set MOCK_GATEWAY_SECRET');
    }
  }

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

  async fetchTransaction(lookup: TransactionLookup): Promise<VerifiedTransaction> {
    // The mock has no separate val_id: its reference is both handles.
    const entry = this.ledger.get(lookup.reference);
    if (!entry)
      throw new GatewayLookupError('LOOKUP_FAILED', `unknown mock reference ${lookup.reference}`);
    return entry;
  }

  /** Test/dev helper: force the ledger to report a specific outcome. */
  setTransaction(providerReference: string, transaction: VerifiedTransaction): void {
    this.ledger.set(providerReference, transaction);
  }
}
