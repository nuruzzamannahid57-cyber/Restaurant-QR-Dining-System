import { CidrSet, invalidVenueRanges, ipInCidr, normaliseIp, parseCidr, parseIp } from './ip';

describe('IP parsing and CIDR matching (D-25)', () => {
  it('normalises IPv4, brackets and zone ids', () => {
    expect(normaliseIp(' 10.0.0.1 ')).toBe('10.0.0.1');
    expect(normaliseIp('::ffff:192.168.1.5')).toBe('192.168.1.5');
    expect(normaliseIp('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normaliseIp('fe80::1%eth0')).toBe('fe80::1');
    expect(normaliseIp('not-an-ip')).toBeNull();
    expect(normaliseIp('')).toBeNull();
  });

  it('maps an IPv4-mapped address to the same CIDR decision as IPv4', () => {
    const range = parseCidr('10.20.7.0/24');
    expect(range).not.toBeNull();
    expect(ipInCidr(parseIp(normaliseIp('::ffff:10.20.7.42'))!, range!)).toBe(true);
  });

  it('rejects malformed octets and prefixes', () => {
    expect(parseIp('10.0.0.256')).toBeNull();
    expect(parseIp('10.0.0')).toBeNull();
    expect(parseCidr('10.0.0.0/33')).toBeNull();
    expect(parseCidr('10.0.0.0/-1')).toBeNull();
    expect(parseCidr('nonsense/24')).toBeNull();
  });

  it('matches CIDR boundaries exactly', () => {
    const set = new CidrSet(['10.20.7.0/24', '2001:db8:abcd::/48']);
    expect(set.contains('10.20.7.1')).toBe(true);
    expect(set.contains('10.20.7.255')).toBe(true);
    expect(set.contains('10.20.8.0')).toBe(false);
    expect(set.contains('2001:db8:abcd::1')).toBe(true);
    expect(set.contains('2001:db8:abce::1')).toBe(false);
    expect(set.contains(null)).toBe(false);
  });

  it('treats a bare address as a /32', () => {
    const set = new CidrSet(['203.0.113.9']);
    expect(set.contains('203.0.113.9')).toBe(true);
    expect(set.contains('203.0.113.10')).toBe(false);
  });

  it('refuses venue ranges that would cover the internet', () => {
    expect(invalidVenueRanges(['0.0.0.0/0'])).toHaveLength(1);
    expect(invalidVenueRanges(['10.0.0.0/2']).length).toBeGreaterThan(0);
    expect(invalidVenueRanges(['10.20.7.0/24'])).toHaveLength(0);
    expect(invalidVenueRanges(['not-a-range'])).toHaveLength(1);
  });
});
