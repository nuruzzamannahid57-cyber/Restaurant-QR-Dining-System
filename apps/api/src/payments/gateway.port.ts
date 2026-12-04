import type { PaymentMethod } from '@qrdining/shared';

/**
 * Payment gateway boundary (B5).
 *
 * Three methods, three jobs:
 *  * `createCheckout` — hand the guest a hosted-checkout URL. Card data never
 *    touches our servers (PCI SAQ A).
 *  * `verifySignature` — authenticate the webhook against the raw bytes.
 *  * `fetchTransaction` — re-query the gateway server-side. A webhook is a hint;
 *    the amount we settle is the one the gateway tells us when *we* ask.
 */
export interface CheckoutInput {
  readonly paymentId: string;
  readonly providerReference: string;
  readonly amount: string;
  readonly currency: 'BDT';
  readonly description: string;
  readonly returnUrl: string;
  readonly failUrl: string;
  readonly cancelUrl: string;
  readonly customer?: {
    readonly name?: string | null;
    readonly email?: string | null;
    readonly phone?: string | null;
  };
}

export interface CheckoutResult {
  readonly redirectUrl: string;
}

export interface VerifiedTransaction {
  readonly transactionId: string;
  readonly amount: string;
  readonly currency: string;
  readonly status: 'SUCCESS' | 'FAILED' | 'PENDING';
  readonly method: string | null;
  readonly raw: unknown;
}

/**
 * What the gateway is asked to confirm.
 *
 * `valId` is SSLCommerz's validation handle and `reference` is our own `tran_id`.
 * They are different identifiers: the validation API is keyed by `val_id`, while
 * the redirect-return fallback is keyed by `tran_id`. Mixing them up means either
 * a failed production webhook or — worse — validating the wrong transaction.
 */
export interface TransactionLookup {
  readonly reference: string;
  readonly valId?: string | null;
}

/** A lookup that came back for a different transaction than the one we asked about. */
export class GatewayLookupError extends Error {
  constructor(
    readonly code: 'REFERENCE_MISMATCH' | 'LOOKUP_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'GatewayLookupError';
  }
}

export interface WebhookRequest {
  readonly rawBody: Buffer;
  readonly contentType: string | undefined;
  readonly headers: Readonly<Record<string, string | undefined>>;
  /** Parsed form/JSON fields, for gateways that sign the field set rather than the bytes. */
  readonly fields: Readonly<Record<string, string>>;
}

export interface PaymentGatewayPort {
  readonly provider: 'MOCK' | 'SSLCOMMERZ';
  readonly label: string;
  available(method: PaymentMethod): boolean;
  createCheckout(input: CheckoutInput): Promise<CheckoutResult>;
  verifySignature(request: WebhookRequest): boolean;
  /** The event id that makes a webhook delivery unique (for the replay store). */
  externalEventId(fields: Readonly<Record<string, string>>): string | null;
  /** Provider reference that identifies the payment we asked for. */
  providerReference(fields: Readonly<Record<string, string>>): string | null;
  fetchTransaction(lookup: TransactionLookup): Promise<VerifiedTransaction>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
