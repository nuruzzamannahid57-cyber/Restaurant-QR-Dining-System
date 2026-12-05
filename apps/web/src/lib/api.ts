'use client';

import { API_BASE } from './config';
import { getStaffAccessToken, readCsrfCookie } from './tokens';

/** An RFC 9457 problem document, as the API emits it. */
export interface Problem {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly requestId?: string;
  readonly errors?: readonly { path: string; message: string }[];
}

export class ApiError extends Error {
  constructor(
    readonly problem: Problem,
    readonly status: number,
  ) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
  }

  /** Stable machine code, for copy decisions. Never branch on `message`. */
  get code(): string {
    return this.problem.code;
  }
}

export interface RequestOptions {
  readonly method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly body?: unknown;
  /** Guest session token, sent as `X-Table-Session`. */
  readonly sessionToken?: string | null;
  /** Staff bearer token; defaults to the in-memory one. */
  readonly accessToken?: string | null;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
  /** Idempotency key for money-touching POSTs. */
  readonly idempotencyKey?: string;
  readonly keepalive?: boolean;
}

const SAFE_METHODS = new Set(['GET']);

/**
 * The only way the browser talks to the API.
 *
 * Responsibilities, in order of importance:
 *
 *  1. **Same-origin only.** `API_BASE` is a path, so a request cannot be aimed at
 *     another host by injected content.
 *  2. **No tokens in URLs.** The session token travels in a header, never a query
 *     string, so it cannot land in a proxy log or a `Referer`.
 *  3. **CSRF on every mutation.** The double-submit token is echoed from the
 *     cookie; the API rejects a mutation that does not carry it.
 *  4. **Errors as data.** A problem document becomes an `ApiError` with a stable
 *     `code`, so screens show their own copy instead of the server's prose.
 */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...options.headers };

  // A FormData body sets its own multipart boundary; JSON is the default for everything
  // else. Never set Content-Type for FormData — the browser would drop the boundary and
  // the API would reject a valid image.
  const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body !== undefined && !isForm) headers['Content-Type'] = 'application/json';
  if (options.sessionToken) headers['X-Table-Session'] = options.sessionToken;

  const staffToken = options.accessToken ?? getStaffAccessToken();
  if (staffToken) headers.Authorization = `Bearer ${staffToken}`;

  if (!SAFE_METHODS.has(method)) {
    const csrf = readCsrfCookie();
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      body:
        options.body === undefined
          ? undefined
          : isForm
            ? (options.body as FormData)
            : JSON.stringify(options.body),
      signal: options.signal,
      keepalive: options.keepalive,
      cache: 'no-store',
    });
  } catch {
    // Network failure is a first-class state for a phone on restaurant Wi-Fi.
    throw new ApiError(
      {
        type: 'https://errors.bhojondine.com/offline',
        title: 'You are offline',
        status: 0,
        code: 'NETWORK_UNAVAILABLE',
      },
      0,
    );
  }

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get('content-type') ?? '';
  const payload: unknown = contentType.includes('json')
    ? await response.json().catch(() => null)
    : null;

  if (!response.ok) {
    const problem: Problem =
      payload && typeof payload === 'object' && 'code' in payload
        ? (payload as Problem)
        : {
            type: 'about:blank',
            title: response.statusText || 'Request failed',
            status: response.status,
            code: 'INTERNAL_ERROR',
          };
    throw new ApiError(problem, response.status);
  }

  return payload as T;
}

/** Human copy for a failure, without ever echoing server prose into the DOM as HTML. */
export function describeError(error: unknown): { code: string; message: string } {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK_UNAVAILABLE') {
      return { code: error.code, message: 'offline' };
    }
    return { code: error.code, message: error.problem.detail ?? error.problem.title };
  }
  return { code: 'UNKNOWN', message: 'Something went wrong.' };
}
