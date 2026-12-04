import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Minimal HS256 JWT implementation (RFC 7519).
 *
 * We do not use a general-purpose JWT library because the one thing that matters
 * here is the algorithm decision, and it belongs in exactly one place: this file
 * refuses anything that is not `alg: HS256` before it looks at a signature. There
 * is no `alg` negotiation, no key-id lookup, no `none`, no "infer the algorithm
 * from the header" — the classic JWT confusion bug is unrepresentable.
 *
 * Tokens we mint also carry `typ` (`access`, `mfa_challenge`, `step_up`), which
 * the verifier must match, so a step-up token can never be replayed as a session.
 */

export type JwtErrorReason =
  | 'MALFORMED'
  | 'UNSUPPORTED_ALGORITHM'
  | 'BAD_SIGNATURE'
  | 'MALFORMED_PAYLOAD'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'WRONG_TYPE'
  | 'WRONG_ISSUER'
  | 'WRONG_AUDIENCE';

export class JwtError extends Error {
  constructor(
    readonly reason: JwtErrorReason,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'JwtError';
  }
}

export interface JwtPayload {
  readonly [claim: string]: unknown;
}

export interface SignOptions {
  readonly secret: string;
  readonly ttlSeconds: number;
  readonly now?: number;
  readonly issuer?: string;
  readonly audience?: string;
}

export interface VerifyOptions {
  readonly secret: string;
  readonly expectedType: string;
  readonly issuer?: string;
  readonly audience?: string;
  readonly now?: number;
  /** Allowed clock skew for `iat`/`nbf`, in seconds. */
  readonly clockToleranceSeconds?: number;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

function encodeSegment(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function decodeJsonSegment(segment: string): unknown {
  if (!BASE64URL.test(segment)) throw new JwtError('MALFORMED');
  const text = Buffer.from(segment, 'base64url').toString('utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new JwtError('MALFORMED');
  }
}

function sign(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

export function signJwt(claims: JwtPayload, options: SignOptions): string {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload: JwtPayload = {
    ...claims,
    iat: now,
    exp: now + options.ttlSeconds,
    ...(options.issuer ? { iss: options.issuer } : {}),
    ...(options.audience ? { aud: options.audience } : {}),
  };
  const signingInput = `${encodeSegment(JSON.stringify(header))}.${encodeSegment(JSON.stringify(payload))}`;
  const signature = sign(signingInput, options.secret).toString('base64url');
  return `${signingInput}.${signature}`;
}

export function verifyJwt(token: string, options: VerifyOptions): JwtPayload {
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('MALFORMED');
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];

  const header = decodeJsonSegment(encodedHeader);
  if (typeof header !== 'object' || header === null) throw new JwtError('MALFORMED');
  const alg = (header as { alg?: unknown }).alg;
  // Pinned algorithm: anything else — including `none` and HS512 signed with the
  // same secret — is refused before the signature is even considered.
  if (alg !== 'HS256') throw new JwtError('UNSUPPORTED_ALGORITHM');

  const expected = sign(`${encodedHeader}.${encodedPayload}`, options.secret);
  if (!BASE64URL.test(encodedSignature)) throw new JwtError('BAD_SIGNATURE');
  const provided = Buffer.from(encodedSignature, 'base64url');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw new JwtError('BAD_SIGNATURE');
  }

  const payload = decodeJsonSegment(encodedPayload);
  if (typeof payload !== 'object' || payload === null) throw new JwtError('MALFORMED_PAYLOAD');
  const claims = payload as JwtPayload;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const tolerance = options.clockToleranceSeconds ?? 5;

  const exp = claims.exp;
  if (typeof exp !== 'number') throw new JwtError('MALFORMED_PAYLOAD');
  if (now >= exp + tolerance) throw new JwtError('EXPIRED');

  const iat = claims.iat;
  if (typeof iat !== 'number') throw new JwtError('MALFORMED_PAYLOAD');
  if (iat > now + tolerance) throw new JwtError('NOT_YET_VALID');

  const nbf = claims.nbf;
  if (nbf !== undefined) {
    if (typeof nbf !== 'number') throw new JwtError('MALFORMED_PAYLOAD');
    if (now + tolerance < nbf) throw new JwtError('NOT_YET_VALID');
  }

  if (claims.typ !== options.expectedType) throw new JwtError('WRONG_TYPE');
  if (options.issuer !== undefined && claims.iss !== options.issuer)
    throw new JwtError('WRONG_ISSUER');
  if (options.audience !== undefined && claims.aud !== options.audience)
    throw new JwtError('WRONG_AUDIENCE');

  return claims;
}

/** Decode without verifying — for telemetry only, never for a decision. */
export function decodeJwtPayload(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = decodeJsonSegment(parts[1] as string);
    return typeof payload === 'object' && payload !== null ? (payload as JwtPayload) : null;
  } catch {
    return null;
  }
}
