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
  fetchTransaction(providerReference: string): Promise<VerifiedTransaction>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
