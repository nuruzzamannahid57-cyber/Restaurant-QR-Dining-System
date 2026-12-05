import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, describeError } from './api';
import { setStaffAccessToken } from './tokens';

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];

function mockFetch(response: { status?: number; json?: () => Promise<unknown> }) {
  const spy = vi.fn<(...args: FetchArgs) => Promise<Response>>(async () => {
    const status = response.status ?? 200;
    return {
      ok: status < 400,
      status,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'application/json' }),
      json: response.json ?? (async () => ({})),
    } as unknown as Response;
  });
  vi.stubGlobal('fetch', spy);
  return spy;
}

describe('api client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setStaffAccessToken(null);
  });

  it('sends the CSRF header on mutations and never on reads', async () => {
    document.cookie = 'csrf=token-abc; Path=/';
    const fetchMock = mockFetch({ json: async () => ({ ok: true }) });

    await api('/orders', { method: 'POST', body: { items: [] } });
    await api('/orders/current');

    const postHeaders = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    const getHeaders = (fetchMock.mock.calls[1]![1] as RequestInit).headers as Record<
      string,
      string
    >;
    expect(postHeaders['X-CSRF-Token']).toBe('token-abc');
    expect(getHeaders['X-CSRF-Token']).toBeUndefined();
    expect(postHeaders['Content-Type']).toBe('application/json');
  });

  it('keeps the session token in a header, never in the URL', async () => {
    const fetchMock = mockFetch({ json: async () => [] });
    await api('/orders/current', { sessionToken: 'session-value' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/orders/current');
    expect(url).not.toContain('session-value');
    expect((init?.headers as Record<string, string>)['X-Table-Session']).toBe('session-value');
  });

  it('surfaces a problem document as a typed error with its code', async () => {
    mockFetch({
      status: 409,
      json: async () => ({
        type: 'https://errors.bhojondine.com/conflict',
        title: 'Conflict',
        status: 409,
        code: 'COUPON_ALREADY_USED',
        detail: 'That prize has already been used.',
      }),
    });

    await expect(api('/bills/coupon', { method: 'POST' })).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.code === 'COUPON_ALREADY_USED',
    );
    expect(
      describeError(
        new ApiError(
          { type: 'x', title: 'Conflict', status: 409, code: 'COUPON_ALREADY_USED' },
          409,
        ),
      ),
    ).toEqual({
      code: 'COUPON_ALREADY_USED',
      message: 'Conflict',
    });
  });

  it('treats a dropped connection as an offline state, not a crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down');
      }),
    );
    await expect(api('/orders/current')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.code === 'NETWORK_UNAVAILABLE',
    );
  });

  it('attaches the in-memory staff token as a bearer', async () => {
    setStaffAccessToken('access-123');
    const fetchMock = mockFetch({ json: async () => ({}) });
    await api('/staff/tables');
    const headers = (fetchMock.mock.calls[0]![1]?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer access-123');
  });
});
