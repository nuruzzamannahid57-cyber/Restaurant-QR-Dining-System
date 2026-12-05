import { signEdgeAssertion, verifyEdgeAssertion } from './edge-assertion';

const SECRET = 'edge-secret-edge-secret-edge-secret-32';
const NOW = 1_800_000_000;

describe('edge assertion', () => {
  it('round-trips a signed client address', () => {
    const header = signEdgeAssertion({ clientIp: '203.0.113.9', secret: SECRET, nowSeconds: NOW });
    const result = verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW });
    expect(result).toEqual({ ok: true, assertion: { ip: '203.0.113.9', issuedAt: NOW } });
  });

  it('verifies the vector the web tier signs (apps/web/src/lib/edge-assertion.test.ts)', () => {
    // Pinned in both test suites: if either side changes the payload it signs, one of
    // the two fails, rather than the mismatch being discovered in production.
    const header =
      'v1.1800000000.203.0.113.9.8f203132fddd35a88dd102a9b928c978e1ac2b3382f784930338351bf898c491';
    expect(verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW })).toEqual({
      ok: true,
      assertion: { ip: '203.0.113.9', issuedAt: NOW },
    });
  });

  it('keeps IPv6 addresses intact', () => {
    const header = signEdgeAssertion({ clientIp: '2001:db8::1', secret: SECRET, nowSeconds: NOW });
    const result = verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW });
    expect(result.ok && result.assertion.ip).toBe('2001:db8::1');
  });

  it('rejects a forged address — the spoofing case this exists for', () => {
    const genuine = signEdgeAssertion({
      clientIp: '198.51.100.7',
      secret: SECRET,
      nowSeconds: NOW,
    });
    const parts = genuine.split('.');
    const forged = [parts[0], parts[1], '203.0.113.9', parts[parts.length - 1]].join('.');
    expect(verifyEdgeAssertion(forged, { secret: SECRET, nowSeconds: NOW })).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
  });

  it('rejects a signature made with another secret', () => {
    const header = signEdgeAssertion({
      clientIp: '198.51.100.7',
      secret: 'another-secret-another-secret-32',
      nowSeconds: NOW,
    });
    expect(verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW }).ok).toBe(false);
  });

  it('expires a replayed header once the window has passed', () => {
    const header = signEdgeAssertion({ clientIp: '198.51.100.7', secret: SECRET, nowSeconds: NOW });
    expect(verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW + 30 }).ok).toBe(true);
    expect(verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW + 91 })).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('rejects a header minted in the future', () => {
    const header = signEdgeAssertion({
      clientIp: '198.51.100.7',
      secret: SECRET,
      nowSeconds: NOW + 600,
    });
    expect(verifyEdgeAssertion(header, { secret: SECRET, nowSeconds: NOW })).toEqual({
      ok: false,
      reason: 'future',
    });
  });

  it('refuses to verify at all when no secret is configured', () => {
    expect(verifyEdgeAssertion('v1.1.1.1.00', { secret: null })).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('rejects malformed values without throwing', () => {
    for (const value of ['', 'v1', 'v2.1.1.1.00', 'v1.x.1.1.00', 'v1.1.not-an-ip.00']) {
      expect(verifyEdgeAssertion(value, { secret: SECRET, nowSeconds: NOW }).ok).toBe(false);
    }
  });
});
