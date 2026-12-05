import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  clientIpSource,
  CLOUDFLARE_CLIENT_IP_HEADER,
  edgeAssertionForRequest,
  edgeAssertionPayload,
  EDGE_ASSERTION_HEADER,
  platformClientIp,
  signEdgeAssertion,
  VERCEL_CLIENT_IP_HEADER,
} from './edge-assertion';

const SECRET = 'edge-secret-edge-secret-edge-secret-32';
const NOW = 1_800_000_000;
/** Pinned cross-tier vector: apps/api/src/traffic/edge-assertion.spec.ts asserts the same string. */
const VECTOR_MAC = '8f203132fddd35a88dd102a9b928c978e1ac2b3382f784930338351bf898c491';

/** Headers as the middleware sees them: a case-insensitive `get`. */
function headers(values: Record<string, string>): { get(name: string): string | null } {
  const lower = new Map(Object.entries(values).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name) => lower.get(name.toLowerCase()) ?? null };
}

describe('edge assertion', () => {
  it('is the contract the API verifies, byte for byte', async () => {
    const value = await signEdgeAssertion({
      clientIp: '203.0.113.9',
      secret: SECRET,
      nowSeconds: NOW,
    });
    const parts = value.split('.');
    const [version, issuedAt] = parts;
    const ip = parts.slice(2, -1).join('.');
    const mac = parts[parts.length - 1];
    expect(version).toBe('v1');
    expect(issuedAt).toBe(String(NOW));
    expect(ip).toBe('203.0.113.9');
    // Same construction as apps/api/src/traffic/edge-assertion.ts.
    expect(mac).toBe(
      createHmac('sha256', SECRET).update(edgeAssertionPayload(NOW, '203.0.113.9')).digest('hex'),
    );
    expect(mac).toBe(VECTOR_MAC);
  });

  it('signs IPv6 addresses without confusing the separator', async () => {
    const value = await signEdgeAssertion({
      clientIp: '2001:db8::1',
      secret: SECRET,
      nowSeconds: NOW,
    });
    expect(value.split('.').slice(2, -1).join('.')).toBe('2001:db8::1');
  });

  it('produces a different signature for a different address', async () => {
    const one = await signEdgeAssertion({
      clientIp: '203.0.113.9',
      secret: SECRET,
      nowSeconds: NOW,
    });
    const two = await signEdgeAssertion({
      clientIp: '203.0.113.10',
      secret: SECRET,
      nowSeconds: NOW,
    });
    expect(one.split('.').pop()).not.toBe(two.split('.').pop());
  });

  it('signs the address Cloudflare reported, and only that one', async () => {
    const value = await edgeAssertionForRequest(
      headers({ [CLOUDFLARE_CLIENT_IP_HEADER]: '198.51.100.7', 'x-forwarded-for': '10.0.0.1' }),
      SECRET,
    );
    expect(value?.split('.').slice(2, -1).join('.')).toBe('198.51.100.7');
  });

  it('adds nothing when there is no secret — the compose path', async () => {
    expect(
      await edgeAssertionForRequest(
        headers({ [CLOUDFLARE_CLIENT_IP_HEADER]: '198.51.100.7' }),
        undefined,
      ),
    ).toBeNull();
  });

  it('adds nothing when the request did not come through Cloudflare', async () => {
    expect(
      await edgeAssertionForRequest(headers({ 'x-forwarded-for': '10.0.0.1' }), SECRET),
    ).toBeNull();
  });

  it('signs the left-most address Vercel reported when the deployment says it is Vercel', async () => {
    const value = await edgeAssertionForRequest(
      headers({ [VERCEL_CLIENT_IP_HEADER]: '198.51.100.7, 76.76.21.21' }),
      SECRET,
      undefined,
      'vercel',
    );
    expect(value?.split('.').slice(2, -1).join('.')).toBe('198.51.100.7');
  });

  it('does not read Vercel header on the Cloudflare path, so a client cannot pick its address', async () => {
    expect(
      await edgeAssertionForRequest(
        headers({ [VERCEL_CLIENT_IP_HEADER]: '198.51.100.7' }),
        SECRET,
        undefined,
        'cloudflare',
      ),
    ).toBeNull();
  });

  it('does not read Cloudflare header on the Vercel path, for the same reason', async () => {
    expect(
      await edgeAssertionForRequest(
        headers({ [CLOUDFLARE_CLIENT_IP_HEADER]: '198.51.100.7' }),
        SECRET,
        undefined,
        'vercel',
      ),
    ).toBeNull();
  });

  it('defaults to the Cloudflare source and refuses an unrecognised value', () => {
    expect(clientIpSource(undefined)).toBe('cloudflare');
    expect(clientIpSource('cloudflare')).toBe('cloudflare');
    expect(clientIpSource('vercel')).toBe('vercel');
    // A misspelling must not silently become "trust Vercel's header": it falls back to
    // the default, which reads a header Vercel never sets and therefore asserts nothing.
    expect(clientIpSource('Vercel')).toBe('cloudflare');
    expect(clientIpSource('')).toBe('cloudflare');
  });

  it('returns no address when the platform reported an empty value', () => {
    expect(platformClientIp(headers({ [VERCEL_CLIENT_IP_HEADER]: ' , 10.0.0.1' }), 'vercel')).toBe(
      null,
    );
  });

  it('names the header the API reads', () => {
    expect(EDGE_ASSERTION_HEADER).toBe('x-qrdining-edge');
  });
});
