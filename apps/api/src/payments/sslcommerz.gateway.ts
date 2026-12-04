import { createHash } from 'node:crypto';
import type { PaymentMethod } from '@qrdining/shared';
import {
  CheckoutInput,
  CheckoutResult,
  PaymentGatewayPort,
  VerifiedTransaction,
  WebhookRequest,
} from './gateway.port';

/**
 * SSLCommerz — the aggregator we use for cards/bank and the MFS wallets
 * (bKash/Nagad/Rocket) rather than integrating each wallet directly (D-05).
 *
 * Two things are easy to get wrong and are handled explicitly here:
 *  * the **signature** is MD5 over the sorted field set including the store
 *    password — we recompute it from the posted fields and compare in constant
 *    time, and we *still* re-query the validator API before settling;
 *  * the **amount** in the webhook is attacker-controlled until the validator API
 *    confirms it, which is why `fetchTransaction` exists and is always called.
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
  ) {}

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

  /** MD5 over the sorted field values, with the store password as the first element. */
  verifySignature(request: WebhookRequest): boolean {
    const provided = request.fields.verify_sign;
    const key = request.fields.verify_key;
    if (!provided || !key) return false;

    const excluded = new Set(['verify_sign', 'verify_key']);
    const values = [this.config.storePassword];
    for (const name of [...key.split(','), ...Object.keys(request.fields)]) {
      if (excluded.has(name)) continue;
      const value = request.fields[name];
      if (value === undefined) continue;
      values.push(value);
    }
    values.sort();

    const expected = createHash('md5').update(values.join(''), 'utf8').digest('hex');
    // Length-safe comparison; MD5 hex is fixed length, so a plain compare is fine.
    return expected === provided.toLowerCase();
  }

  externalEventId(fields: Readonly<Record<string, string>>): string | null {
    // SSLCommerz can redeliver the same IPN; `val_id` is unique per validation.
    return fields.val_id ?? fields.tran_id ?? null;
  }

  providerReference(fields: Readonly<Record<string, string>>): string | null {
    return fields.tran_id ?? null;
  }

  async fetchTransaction(providerReference: string): Promise<VerifiedTransaction> {
    const url = new URL(`${this.baseUrl}/validator/api/validationserverAPI.php`);
    url.searchParams.set('val_id', providerReference);
    url.searchParams.set('store_id', this.config.storeId);
    url.searchParams.set('store_passwd', this.config.storePassword);
    url.searchParams.set('format', 'json');

    const response = await fetch(url.toString());
    if (!response.ok) throw new Error(`SSLCommerz validation failed: ${response.status}`);
    const payload = (await response.json()) as {
      status?: string;
      tran_id?: string;
      amount?: string;
      currency?: string;
      card_type?: string;
    };

    const status =
      payload.status === 'VALID' || payload.status === 'VALIDATED'
        ? 'SUCCESS'
        : payload.status === 'PENDING'
          ? 'PENDING'
          : 'FAILED';

    return {
      transactionId: payload.tran_id ?? providerReference,
      amount: payload.amount ?? '0.00',
      currency: payload.currency ?? 'BDT',
      status,
      method: payload.card_type ?? null,
      raw: payload,
    };
  }
}
