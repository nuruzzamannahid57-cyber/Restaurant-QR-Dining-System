import { createHash } from 'node:crypto';
import type { PaymentMethod } from '@qrdining/shared';
import {
  CheckoutInput,
  CheckoutResult,
  GatewayLookupError,
  PaymentGatewayPort,
  TransactionLookup,
  VerifiedTransaction,
  WebhookRequest,
} from './gateway.port';

/** The subset of SSLCommerz's IPN and validation responses we rely on. */
export interface SslcommerzPayload {
  status?: string;
  tran_id?: string;
  val_id?: string;
  amount?: string;
  currency?: string;
  currency_amount?: string;
  card_type?: string;
  bank_tran_id?: string;
  error?: string;
  /** Present on the merchant-trans-ID API, which returns a list of matches. */
  element?: SslcommerzPayload[];
}

/**
 * SSLCommerz — cards/bank and the MFS wallets (bKash/Nagad/Rocket) through one
 * aggregator (D-05).
 *
 * The identifier trap: an IPN carries **both** `val_id` (the validation handle)
 * and `tran_id` (our own reference). The validation API is keyed by `val_id`;
 * the transaction-search API is keyed by `tran_id`. We validate with `val_id` and
 * then assert the response's `tran_id` is the one we asked about, so a valid
 * `val_id` for somebody else's transaction cannot settle our bill. The `tran_id`
 * API is only a fallback for the browser redirect-return, where no `val_id` was
 * ever delivered to us.
 *
 * Signature: `verify_sign` is MD5 over the store password followed by every
 * posted value in ascending key order (SSLCommerz's documented algorithm) — and
 * it is *not* trusted as proof of amount; the amount is always re-read from the
 * validation API.
 */
export class SslcommerzGateway implements PaymentGatewayPort {
  readonly provider = 'SSLCOMMERZ' as const;
  readonly label = 'SSLCommerz';

  constructor(
    private readonly config: {
      storeId: string;
      storePassword: string;
      sandbox: boolean;
      publicBaseUrl: string;
    },
  ) {
    if (!config.storeId || !config.storePassword) {
      throw new Error('SSLCommerz requires SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD');
    }
  }

  private get baseUrl(): string {
    return this.config.sandbox
      ? 'https://sandbox.sslcommerz.com'
      : 'https://securepay.sslcommerz.com';
  }

  available(method: PaymentMethod): boolean {
    return method !== 'CASH';
  }

  async createCheckout(input: CheckoutInput): Promise<CheckoutResult> {
    const body = new URLSearchParams({
      store_id: this.config.storeId,
      store_passwd: this.config.storePassword,
      total_amount: input.amount,
      currency: input.currency,
      tran_id: input.providerReference,
      success_url: input.returnUrl,
      fail_url: input.failUrl,
      cancel_url: input.cancelUrl,
      cus_name: input.customer?.name ?? 'Guest',
      cus_email: input.customer?.email ?? 'guest@example.invalid',
      cus_phone: input.customer?.phone ?? '0000000000',
      cus_add1: 'Dhaka',
      cus_city: 'Dhaka',
      cus_country: 'Bangladesh',
      shipping_method: 'NO',
      product_name: input.description,
      product_category: 'food',
      product_profile: 'general',
      num_of_item: '1',
    });

    const response = await fetch(`${this.baseUrl}/gwprocess/v4/api.php`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) throw new Error(`SSLCommerz session failed: ${response.status}`);
    const payload = (await response.json()) as {
      status?: string;
      GatewayPageURL?: string;
      failedreason?: string;
    };
    if (payload.status !== 'SUCCESS' || !payload.GatewayPageURL) {
      throw new Error(`SSLCommerz refused the session: ${payload.failedreason ?? 'unknown'}`);
    }
    return { redirectUrl: payload.GatewayPageURL };
  }

  /** MD5(store password ‖ every other field's value, fields sorted by name). */
  verifySignature(request: WebhookRequest): boolean {
    const provided = request.fields.verify_sign;
    if (!provided) return false;

    const names = Object.keys(request.fields)
      .filter((name) => name !== 'verify_sign')
      .sort();
    const hashable = names.map((name) => request.fields[name] ?? '').join('');
    const expected = createHash('md5')
      .update(this.config.storePassword + hashable, 'utf8')
      .digest('hex');

    return expected === provided.toLowerCase();
  }

  /**
   * The IPN's replay key. `val_id` is unique per validation, so the same IPN
   * redelivered is deduplicated, while a genuinely new payment is not.
   */
  externalEventId(fields: Readonly<Record<string, string>>): string | null {
    return fields.val_id ?? fields.tran_id ?? null;
  }

  providerReference(fields: Readonly<Record<string, string>>): string | null {
    return fields.tran_id ?? null;
  }

  /**
   * Confirms a transaction server-side.
   *
   * With a `val_id` (webhook): the validation API. Without one (redirect return):
   * the merchant transaction-ID API. Either way the returned `tran_id` must match
   * the reference we hold, or the lookup is rejected.
   */
  async fetchTransaction(lookup: TransactionLookup): Promise<VerifiedTransaction> {
    const payload = lookup.valId
      ? await this.validateByValId(lookup.valId)
      : await this.searchByTranId(lookup.reference);

    if (payload.tran_id !== lookup.reference) {
      throw new GatewayLookupError(
        'REFERENCE_MISMATCH',
        'the gateway confirmed a different transaction than the one requested',
      );
    }

    const status =
      payload.status === 'VALID' || payload.status === 'VALIDATED' || payload.status === 'SUCCESS'
        ? 'SUCCESS'
        : payload.status === 'PENDING'
          ? 'PENDING'
          : 'FAILED';

    const amount = payload.amount ?? payload.currency_amount;
    if (!amount) {
      throw new GatewayLookupError('LOOKUP_FAILED', 'the gateway did not report an amount');
    }

    return {
      transactionId: payload.tran_id,
      amount,
      currency: payload.currency ?? 'BDT',
      status,
      method: payload.card_type ?? null,
      raw: payload,
    };
  }

  private async validateByValId(valId: string): Promise<SslcommerzPayload> {
    const url = new URL(`${this.baseUrl}/validator/api/validationserverAPI.php`);
    url.searchParams.set('val_id', valId);
    url.searchParams.set('store_id', this.config.storeId);
    url.searchParams.set('store_passwd', this.config.storePassword);
    url.searchParams.set('format', 'json');

    const response = await fetch(url.toString());
    if (!response.ok)
      throw new GatewayLookupError('LOOKUP_FAILED', `validation API ${response.status}`);
    return (await response.json()) as SslcommerzPayload;
  }

  /** Fallback for the redirect-return path only: no `val_id` has reached us yet. */
  private async searchByTranId(tranId: string): Promise<SslcommerzPayload> {
    const url = new URL(`${this.baseUrl}/validator/api/merchantTransIDvalidationAPI.php`);
    url.searchParams.set('tran_id', tranId);
    url.searchParams.set('store_id', this.config.storeId);
    url.searchParams.set('store_passwd', this.config.storePassword);
    url.searchParams.set('format', 'json');

    const response = await fetch(url.toString());
    if (!response.ok)
      throw new GatewayLookupError('LOOKUP_FAILED', `trans-ID API ${response.status}`);
    const payload = (await response.json()) as SslcommerzPayload;

    const match = payload.element?.find((entry) => entry.tran_id === tranId);
    if (!match) {
      throw new GatewayLookupError('LOOKUP_FAILED', 'no transaction matches that reference');
    }
    // The element carries the transaction fields; the wrapper carries APIConnection.
    return { ...match, currency: match.currency ?? payload.currency };
  }
}
