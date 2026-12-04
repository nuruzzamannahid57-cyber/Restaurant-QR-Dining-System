import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SslcommerzGateway } from './sslcommerz.gateway';
import { GatewayLookupError, WebhookRequest } from './gateway.port';

/**
 * SSLCommerz adapter against recorded fixtures.
 *
 * The JSON files under `test/fixtures/sslcommerz/` mirror the documented sandbox
 * IPN and the two validator responses (by `val_id`, and by `tran_id`). No network
 * is involved: `fetch` is stubbed, so the tests pin *which* endpoint is called and
 * what is done with the answer.
 */
const fixtures = join(__dirname, '..', '..', 'test', 'fixtures', 'sslcommerz');
const read = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(join(fixtures, name), 'utf8')) as Record<string, string>;

const STORE_ID = 'bhojontest';
const STORE_PASSWORD = 'sandbox-store-pass-7Kd2';

/** SSLCommerz's documented signature: md5(password ‖ values, keys sorted). */
function documentedSign(fields: Record<string, string>, password = STORE_PASSWORD): string {
  const names = Object.keys(fields)
    .filter((name) => name !== 'verify_sign')
    .sort();
  return createHash('md5')
    .update(password + names.map((name) => fields[name] ?? '').join(''), 'utf8')
    .digest('hex');
}

function signedIpn(overrides: Record<string, string> = {}): Record<string, string> {
  const base = read('ipn.json');
  const fields: Record<string, string> = { ...base, ...overrides };
  delete fields._source;
  fields.verify_sign = documentedSign(fields);
  return fields;
}

function requestFor(fields: Record<string, string>): WebhookRequest {
  return {
    rawBody: Buffer.from(JSON.stringify(fields)),
    contentType: 'application/json',
    headers: {},
    fields,
  };
}

function gateway(sandbox = true): SslcommerzGateway {
  return new SslcommerzGateway({
    storeId: STORE_ID,
    storePassword: STORE_PASSWORD,
    sandbox,
    publicBaseUrl: 'https://api.bhojondine.test',
  });
}

describe('SSLCommerz adapter (B5)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('verifies a correctly signed sandbox IPN and separates val_id from tran_id', () => {
    const ipn = signedIpn();
    const adapter = gateway();

    expect(adapter.verifySignature(requestFor(ipn))).toBe(true);
    expect(adapter.externalEventId(ipn)).toBe(ipn.val_id);
    expect(adapter.providerReference(ipn)).toBe(ipn.tran_id);
    // The two identifiers are different values: confusing them is the bug this
    // test exists to catch.
    expect(ipn.val_id).not.toBe(ipn.tran_id);
  });

  it('rejects an IPN whose amount was altered after signing', () => {
    const ipn = signedIpn();
    const tampered = { ...ipn, amount: '1.00' };
    expect(gateway().verifySignature(requestFor(tampered))).toBe(false);
  });

  it('rejects an IPN signed with another store password, and one without a signature', () => {
    const ipn = signedIpn();
    const wrongStore = { ...ipn, verify_sign: documentedSign(ipn, 'some-other-store-password') };
    expect(gateway().verifySignature(requestFor(wrongStore))).toBe(false);

    const unsigned = { ...ipn };
    delete unsigned.verify_sign;
    expect(gateway().verifySignature(requestFor(unsigned))).toBe(false);
  });

  it('validates by val_id (never by tran_id) and returns the confirmed amount', async () => {
    const validation = read('validation.json');
    const calls: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify(validation), { status: 200 });
    });

    const transaction = await gateway().fetchTransaction({
      reference: 'qrd_4f2a9c1b_m0x1y2_8d3e5f7a9b1c2d4e',
      valId: '2601011200012QkR8mZ4tYb',
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('validationserverAPI.php');
    expect(calls[0]).toContain('val_id=2601011200012QkR8mZ4tYb');
    expect(calls[0]).not.toContain('tran_id=');

    expect(transaction.amount).toBe('1000.00');
    expect(transaction.currency).toBe('BDT');
    expect(transaction.status).toBe('SUCCESS');
    expect(transaction.transactionId).toBe(validation.tran_id);
  });

  it('falls back to the transaction-ID endpoint only when no val_id is available', async () => {
    const search = read('transid-search.json');
    const calls: string[] = [];
    jest.spyOn(global, 'fetch').mockImplementation(async (input: string | URL | Request) => {
      calls.push(String(input));
      return new Response(JSON.stringify(search), { status: 200 });
    });

    const transaction = await gateway().fetchTransaction({
      reference: 'qrd_4f2a9c1b_m0x1y2_8d3e5f7a9b1c2d4e',
      valId: null,
    });

    expect(calls[0]).toContain('merchantTransIDvalidationAPI.php');
    expect(calls[0]).toContain('tran_id=qrd_4f2a9c1b_m0x1y2_8d3e5f7a9b1c2d4e');
    expect(calls[0]).not.toContain('val_id=');
    // The element of the list wrapper is what carries the transaction fields.
    expect(transaction.amount).toBe('1000.00');
    expect(transaction.currency).toBe('BDT');
  });

  it('refuses a validation response that confirms a different transaction', async () => {
    const validation = { ...read('validation.json'), tran_id: 'qrd_someone_else' };
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(validation), { status: 200 }));

    await expect(
      gateway().fetchTransaction({
        reference: 'qrd_4f2a9c1b_m0x1y2_8d3e5f7a9b1c2d4e',
        valId: 'val_1',
      }),
    ).rejects.toBeInstanceOf(GatewayLookupError);

    await expect(
      gateway().fetchTransaction({
        reference: 'qrd_4f2a9c1b_m0x1y2_8d3e5f7a9b1c2d4e',
        valId: 'val_1',
      }),
    ).rejects.toMatchObject({ code: 'REFERENCE_MISMATCH' });
  });

  it('maps the documented status values, and refuses an answer without an amount', async () => {
    const cases: Array<[string, string]> = [
      ['VALID', 'SUCCESS'],
      ['PENDING', 'PENDING'],
      ['FAILED', 'FAILED'],
      ['CANCELLED', 'FAILED'],
    ];
    for (const [gatewayStatus, expected] of cases) {
      const body: Record<string, string> = { ...read('validation.json'), status: gatewayStatus };
      jest
        .spyOn(global, 'fetch')
        .mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));
      const transaction = await gateway().fetchTransaction({
        reference: body.tran_id as string,
        valId: body.val_id as string,
      });
      expect(transaction.status).toBe(expected);
    }

    const noAmount: Record<string, string> = { ...read('validation.json') };
    delete noAmount.amount;
    delete noAmount.currency_amount;
    jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify(noAmount), { status: 200 }));
    await expect(
      gateway().fetchTransaction({
        reference: noAmount.tran_id as string,
        valId: noAmount.val_id as string,
      }),
    ).rejects.toMatchObject({ code: 'LOOKUP_FAILED' });
  });

  it('cannot be constructed without store credentials', () => {
    expect(
      () =>
        new SslcommerzGateway({
          storeId: '',
          storePassword: 'x',
          sandbox: true,
          publicBaseUrl: 'https://a.test',
        }),
    ).toThrow('SSLCOMMERZ_STORE_ID');
  });
});
