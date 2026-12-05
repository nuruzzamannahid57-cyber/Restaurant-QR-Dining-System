import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApiRequest, isApiRequest, proxyApiRequest, toApiPath } from './edge-proxy';
import { EDGE_ASSERTION_HEADER } from './edge-assertion';

const SECRET = 'edge-secret-edge-secret-edge-secret-32';
const NOW = 1_800_000_000;
const VECTOR_MAC = '8f203132fddd35a88dd102a9b928c978e1ac2b3382f784930338351bf898c491';

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://menu.example${path}`, init);
}

describe('the /api hop', () => {
  it('claims /api and /api/…, and nothing that merely starts with those letters', () => {
    expect(isApiRequest(new URL('https://menu.example/api'))).toBe(true);
    expect(isApiRequest(new URL('https://menu.example/api/orders'))).toBe(true);
    expect(isApiRequest(new URL('https://menu.example/apix'))).toBe(false);
    expect(isApiRequest(new URL('https://menu.example/menu'))).toBe(false);
  });

  it('shows the API the same path the rewrite did', () => {
    expect(toApiPath(new URL('https://menu.example/api/orders/current?x=1'))).toBe(
      '/orders/current?x=1',
    );
    expect(toApiPath(new URL('https://menu.example/api'))).toBe('/');
  });

  it('signs the address Cloudflare reported', async () => {
    const outbound = await buildApiRequest(
      request('/api/orders', { headers: { 'cf-connecting-ip': '203.0.113.9' } }),
      { secret: SECRET, nowSeconds: NOW },
    );
    const header = outbound.headers.get(EDGE_ASSERTION_HEADER) ?? '';
    const parts = header.split('.');
    expect(parts.slice(2, -1).join('.')).toBe('203.0.113.9');
    expect(parts[parts.length - 1]).toBe(VECTOR_MAC);
    // The API is told the address once, through the header it verifies.
    expect(outbound.headers.get('cf-connecting-ip')).toBeNull();
    expect(outbound.headers.get('x-real-ip')).toBeNull();
  });

  it('drops an assertion the client wrote itself', async () => {
    const outbound = await buildApiRequest(
      request('/api/orders', { headers: { [EDGE_ASSERTION_HEADER]: 'v1.1.203.0.113.9.deadbeef' } }),
      { secret: SECRET },
    );
    expect(outbound.headers.get(EDGE_ASSERTION_HEADER)).toBeNull();
  });

  it('replaces a client assertion with the signed one rather than forwarding both', async () => {
    const outbound = await buildApiRequest(
      request('/api/orders', {
        headers: {
          [EDGE_ASSERTION_HEADER]: 'v1.1.203.0.113.9.deadbeef',
          'cf-connecting-ip': '10.20.7.42',
        },
      }),
      { secret: SECRET, nowSeconds: NOW },
    );
    const header = outbound.headers.get(EDGE_ASSERTION_HEADER) ?? '';
    expect(header.split('.').slice(2, -1).join('.')).toBe('10.20.7.42');
    expect(createHmac('sha256', SECRET).update(`v1.${NOW}.10.20.7.42`).digest('hex')).toBe(
      header.split('.').pop(),
    );
  });

  it('keeps websocket upgrades intact', async () => {
    const upgrade = request('/api/socket.io/?EIO=4&transport=websocket', {
      headers: { upgrade: 'websocket', connection: 'Upgrade' },
    });
    const outbound = await buildApiRequest(upgrade, { secret: SECRET });
    expect(outbound.headers.get('upgrade')).toBe('websocket');
  });

  it('answers a binding failure with problem+json, not an HTML page', async () => {
    const response = await proxyApiRequest(
      request('/api/orders'),
      () => Promise.reject(new Error('binding down')),
      { secret: SECRET },
    );
    expect(response.status).toBe(502);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(((await response.json()) as { status: number }).status).toBe(502);
  });
});
