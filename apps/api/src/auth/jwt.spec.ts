import { createHmac } from 'node:crypto';
import jsonwebtoken from 'jsonwebtoken';
import { signJwt, verifyJwt, JwtError, decodeJwtPayload } from './jwt';

const SECRET = 'a-test-secret-that-is-long-enough-for-hs256';

function forge(header: object, payload: object, secret = SECRET): string {
  const encode = (value: object): string =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const input = `${encode(header)}.${encode(payload)}`;
  const signature = createHmac('sha256', secret).update(input).digest('base64url');
  return `${input}.${signature}`;
}

const basePayload = (overrides: object = {}) => ({
  sub: 'user-1',
  typ: 'access',
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 600,
  ...overrides,
});

describe('HS256 JWT (D-10 pinned algorithm)', () => {
  it('round-trips a signed token', () => {
    const token = signJwt(
      { sub: 'u1', typ: 'access', role: 'ADMIN' },
      { secret: SECRET, ttlSeconds: 600 },
    );
    const claims = verifyJwt(token, { secret: SECRET, expectedType: 'access' });
    expect(claims.sub).toBe('u1');
    expect(claims.role).toBe('ADMIN');
  });

  it('refuses alg:none even with a valid-looking structure', () => {
    const token = forge({ alg: 'none', typ: 'JWT' }, basePayload());
    expect(() => verifyJwt(token, { secret: SECRET, expectedType: 'access' })).toThrow(
      expect.objectContaining({ reason: 'UNSUPPORTED_ALGORITHM' }),
    );
  });

  it('refuses HS512 signed with the same secret (algorithm confusion)', () => {
    const header = { alg: 'HS512', typ: 'JWT' };
    const encode = (value: object): string =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode(header)}.${encode(basePayload())}`;
    const signature = createHmac('sha512', SECRET).update(input).digest('base64url');
    expect(() =>
      verifyJwt(`${input}.${signature}`, { secret: SECRET, expectedType: 'access' }),
    ).toThrow(expect.objectContaining({ reason: 'UNSUPPORTED_ALGORITHM' }));
  });

  it('refuses a token whose payload was edited after signing', () => {
    const token = signJwt({ sub: 'u1', typ: 'access' }, { secret: SECRET, ttlSeconds: 600 });
    const [header, , signature] = token.split('.');
    const tampered = `${header}.${Buffer.from(JSON.stringify({ ...basePayload(), sub: 'admin' })).toString('base64url')}.${signature}`;
    expect(() => verifyJwt(tampered, { secret: SECRET, expectedType: 'access' })).toThrow(
      expect.objectContaining({ reason: 'BAD_SIGNATURE' }),
    );
  });

  it('refuses a token signed with a different secret', () => {
    const token = forge(
      { alg: 'HS256', typ: 'JWT' },
      basePayload(),
      'another-secret-entirely-1234567890',
    );
    expect(() => verifyJwt(token, { secret: SECRET, expectedType: 'access' })).toThrow(JwtError);
  });

  it('rejects an expired token', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signJwt(
      { sub: 'u1', typ: 'access' },
      { secret: SECRET, ttlSeconds: 60, now: now - 600 },
    );
    expect(() => verifyJwt(token, { secret: SECRET, expectedType: 'access', now })).toThrow(
      expect.objectContaining({ reason: 'EXPIRED' }),
    );
  });

  it('rejects a token issued in the future beyond tolerance', () => {
    const now = Math.floor(Date.now() / 1000);
    const token = signJwt(
      { sub: 'u1', typ: 'access' },
      { secret: SECRET, ttlSeconds: 600, now: now + 120 },
    );
    expect(() => verifyJwt(token, { secret: SECRET, expectedType: 'access', now })).toThrow(
      expect.objectContaining({ reason: 'NOT_YET_VALID' }),
    );
  });

  it('will not accept a step-up token as a session (typ mismatch)', () => {
    const token = signJwt(
      { sub: 'u1', typ: 'step_up', purpose: 'REFUND' },
      { secret: SECRET, ttlSeconds: 300 },
    );
    expect(() => verifyJwt(token, { secret: SECRET, expectedType: 'access' })).toThrow(
      expect.objectContaining({ reason: 'WRONG_TYPE' }),
    );
  });

  it('enforces issuer and audience when configured', () => {
    const token = signJwt(
      { sub: 'u1', typ: 'access' },
      { secret: SECRET, ttlSeconds: 600, issuer: 'qrdining', audience: 'qrdining-api' },
    );
    expect(() =>
      verifyJwt(token, {
        secret: SECRET,
        expectedType: 'access',
        issuer: 'qrdining',
        audience: 'qrdining-api',
      }),
    ).not.toThrow();
    expect(() =>
      verifyJwt(token, { secret: SECRET, expectedType: 'access', issuer: 'someone-else' }),
    ).toThrow(expect.objectContaining({ reason: 'WRONG_ISSUER' }));
    expect(() =>
      verifyJwt(token, { secret: SECRET, expectedType: 'access', audience: 'other-api' }),
    ).toThrow(expect.objectContaining({ reason: 'WRONG_AUDIENCE' }));
  });

  it('rejects malformed input', () => {
    expect(() => verifyJwt('not-a-token', { secret: SECRET, expectedType: 'access' })).toThrow(
      expect.objectContaining({ reason: 'MALFORMED' }),
    );
    expect(() => verifyJwt('a.b', { secret: SECRET, expectedType: 'access' })).toThrow(JwtError);
  });

  it('decodes for telemetry without verifying', () => {
    const token = signJwt({ sub: 'u1', typ: 'access' }, { secret: SECRET, ttlSeconds: 600 });
    expect(decodeJwtPayload(token)?.sub).toBe('u1');
    expect(decodeJwtPayload('garbage')).toBeNull();
  });

  // Cross-check against an independent implementation: if our encoder and
  // verifier shared a bug, this test would still catch it.
  it('interoperates with the reference HS256 implementation', () => {
    const token = signJwt(
      { sub: 'u1', typ: 'access', role: 'WAITER' },
      { secret: SECRET, ttlSeconds: 600 },
    );
    const decoded = jsonwebtoken.verify(token, SECRET, { algorithms: ['HS256'] });
    expect(decoded).toMatchObject({ sub: 'u1', typ: 'access', role: 'WAITER' });

    const foreign = jsonwebtoken.sign(
      { sub: 'u2', typ: 'access', iat: Math.floor(Date.now() / 1000) },
      SECRET,
      {
        algorithm: 'HS256',
        expiresIn: 600,
      },
    );
    expect(verifyJwt(foreign, { secret: SECRET, expectedType: 'access' }).sub).toBe('u2');
  });

  it('rejects a reference-signed token whose type is wrong', () => {
    const foreign = jsonwebtoken.sign({ sub: 'u2', typ: 'step_up' }, SECRET, {
      algorithm: 'HS256',
      expiresIn: 60,
    });
    expect(() => verifyJwt(foreign, { secret: SECRET, expectedType: 'access' })).toThrow(
      expect.objectContaining({ reason: 'WRONG_TYPE' }),
    );
  });
});
