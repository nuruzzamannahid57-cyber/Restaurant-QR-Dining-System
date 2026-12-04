import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Table QR tokens and guest session tokens.
 *
 * A QR token is a 24-byte random value (192 bits) in base32-ish hex; it is printed
 * on the table card and is *not* secret from the people sitting at that table, but
 * it is unguessable — which is exactly the property the requirement asks for, and
 * the reason it is never derived from the table number. Rotating it is how a lost
 * or photographed QR is revoked.
 *
 * A guest session token is the credential that binds a phone to a session. It is
 * shown once at activation and only its SHA-256 is stored, so a database dump does
 * not let anyone replay a guest session.
 */

const TOKEN_BYTES = 24;

export function generateTableToken(): string {
  return randomBytes(TOKEN_BYTES).toString('hex');
}

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Six digits, rejection-sampled so every PIN is equally likely. */
export function generateActivationPin(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/** Constant-time compare for values we have not hashed (table tokens). */
export function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Non-reversible stand-in for an address in rows staff can see (seating budget). */
export function hashAddress(ip: string | null, salt: string): string | null {
  if (!ip) return null;
  return createHash('sha256').update(`${salt}:${ip}`, 'utf8').digest('hex');
}
