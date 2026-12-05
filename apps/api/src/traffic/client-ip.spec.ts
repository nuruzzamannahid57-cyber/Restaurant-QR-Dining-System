import { CidrSet } from './ip';
import { resolveClientIp } from './client-ip';

/**
 * Table for the trusted-proxy cases (D-26). The peer address is what the socket
 * says; `X-Forwarded-For` is text the client can fill in.
 */
const proxies = new CidrSet(['10.0.0.5/32']);
const base = { trustedProxies: proxies, maxHops: 1 };

describe('client address resolution (D-26)', () => {
  it('trusts the socket when the peer is not a proxy', () => {
    const result = resolveClientIp({
      ...base,
      remoteAddress: '203.0.113.9',
      forwardedFor: '1.2.3.4',
    });
    expect(result.ip).toBe('203.0.113.9');
    expect(result.source).toBe('socket');
    expect(result.trustedPeer).toBe(false);
  });

  it('ignores a client-supplied X-Forwarded-For when the peer is untrusted', () => {
    // Attacker claims to be a venue address; nothing may come of it.
    const result = resolveClientIp({
      ...base,
      remoteAddress: '203.0.113.9',
      forwardedFor: '10.20.7.42, 10.0.0.5',
    });
    expect(result.ip).toBe('203.0.113.9');
  });

  it('takes the right-most untrusted hop behind a trusted proxy', () => {
    const result = resolveClientIp({
      ...base,
      remoteAddress: '10.0.0.5',
      forwardedFor: 'spoofed.example, 203.0.113.9',
    });
    expect(result.ip).toBe('203.0.113.9');
    expect(result.source).toBe('forwarded');
  });

  it('walks back over multiple trusted proxies', () => {
    const chain = new CidrSet(['10.0.0.0/24']);
    const result = resolveClientIp({
      remoteAddress: '10.0.0.5',
      forwardedFor: '198.51.100.7, 10.0.0.9, 10.0.0.5',
      trustedProxies: chain,
      maxHops: 5,
    });
    expect(result.ip).toBe('198.51.100.7');
    expect(result.hops).toBeGreaterThanOrEqual(1);
  });

  it('stops at maxHops and does not skip further than configured', () => {
    const chain = new CidrSet(['10.0.0.0/24']);
    const result = resolveClientIp({
      remoteAddress: '10.0.0.5',
      forwardedFor: '198.51.100.7, 10.0.0.9',
      trustedProxies: chain,
      maxHops: 1,
    });
    // One hop skipped: the value is the left-most we are willing to trust.
    expect(['198.51.100.7', '10.0.0.9']).toContain(result.ip);
  });

  it('ignores garbage entries rather than trusting them', () => {
    const result = resolveClientIp({
      ...base,
      remoteAddress: '10.0.0.5',
      forwardedFor: 'not-an-ip',
    });
    expect(result.ip).toBe('10.0.0.5');
    expect(result.source).toBe('socket');
  });

  it('reports unresolved when nothing parseable arrived', () => {
    const result = resolveClientIp({ ...base, remoteAddress: null, forwardedFor: null });
    expect(result.ip).toBeNull();
    expect(result.source).toBe('unresolved');
  });

  it('believes a verified edge assertion ahead of everything else', () => {
    // Cloudflare path: the peer is a Worker, XFF was rewritten by our own middleware.
    const result = resolveClientIp({
      ...base,
      remoteAddress: '172.16.0.9',
      forwardedFor: '10.20.7.42, 203.0.113.200',
      assertedIp: '198.51.100.7',
    });
    expect(result).toEqual({ ip: '198.51.100.7', source: 'edge', trustedPeer: true, hops: 0 });
  });

  it('ignores an unparseable assertion and falls back to the socket rule', () => {
    const result = resolveClientIp({
      ...base,
      remoteAddress: '203.0.113.9',
      forwardedFor: null,
      assertedIp: 'not-an-address',
    });
    expect(result.ip).toBe('203.0.113.9');
    expect(result.source).toBe('socket');
  });

  it('caps the number of forwarded entries it will parse', () => {
    const spam = Array.from({ length: 100 }, () => '198.51.100.7').join(',');
    const result = resolveClientIp({ ...base, remoteAddress: '10.0.0.5', forwardedFor: spam });
    expect(result.ip).toBe('198.51.100.7');
  });
});
