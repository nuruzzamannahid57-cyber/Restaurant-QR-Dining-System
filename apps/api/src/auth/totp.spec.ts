import { base32Decode, base32Encode, generateTotp, verifyTotp, buildOtpauthUri } from './totp';

/** RFC 6238 appendix B uses the ASCII seed "12345678901234567890". */
const RFC_SECRET = Buffer.from('12345678901234567890', 'utf8');

describe('TOTP (D-09)', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ])('matches RFC 6238 for T=%i', (epochSeconds, expected) => {
    const step = Math.floor(epochSeconds / 30);
    expect(generateTotp(RFC_SECRET, step, 8)).toBe(expected);
  });

  it('generates six digits by default', () => {
    expect(generateTotp(RFC_SECRET, 1)).toMatch(/^\d{6}$/);
  });

  it('accepts the current code and one step of drift either way', () => {
    const now = 1_700_000_000_000;
    const current = Math.floor(now / 1000 / 30);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, current), { now }).ok).toBe(true);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, current - 1), { now }).ok).toBe(true);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, current + 1), { now }).ok).toBe(true);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, current + 2), { now }).ok).toBe(false);
    expect(verifyTotp(RFC_SECRET, generateTotp(RFC_SECRET, current - 2), { now }).ok).toBe(false);
  });

  it('rejects the code of an already-used step (replay)', () => {
    const now = 1_700_000_000_000;
    const current = Math.floor(now / 1000 / 30);
    const code = generateTotp(RFC_SECRET, current);
    const first = verifyTotp(RFC_SECRET, code, { now });
    expect(first.ok).toBe(true);
    const replay = verifyTotp(RFC_SECRET, code, { now, lastUsedStep: first.step });
    expect(replay.ok).toBe(false);
  });

  it('rejects non-numeric and empty codes', () => {
    const now = 1_700_000_000_000;
    expect(verifyTotp(RFC_SECRET, 'abcdef', { now }).ok).toBe(false);
    expect(verifyTotp(RFC_SECRET, '', { now }).ok).toBe(false);
  });

  it('encodes and decodes base32 symmetrically', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 255, 128]);
    expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
    expect(base32Encode(Buffer.from('hello'))).toBe('NBSWY3DP');
    expect(() => base32Decode('not-base32!')).toThrow();
  });

  it('builds an otpauth URI with the issuer and account', () => {
    const uri = buildOtpauthUri({
      secret: 'JBSWY3DPEHPK3PXP',
      accountName: 'a@b.test',
      issuer: 'BhojonDine',
    });
    expect(uri.startsWith('otpauth://totp/')).toBe(true);
    expect(uri).toContain('secret=JBSWY3DPEHPK3PXP');
    expect(uri).toContain('issuer=BhojonDine');
    expect(uri).toContain('period=30');
  });
});
