import { createHmac } from 'node:crypto';

/**
 * RFC 6238 TOTP / RFC 4648 base32, in about a hundred lines.
 *
 * Hand-rolled on purpose: the dependency we would otherwise use (otplib) has no
 * API surface we need beyond these functions, and the algorithm is small enough
 * to test against the RFC's own vectors. Fewer moving parts in the second factor
 * is worth more than a convenience wrapper.
 */

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of cleaned) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function totpStep(epochMs: number, periodSeconds = TOTP_PERIOD_SECONDS): number {
  return Math.floor(epochMs / 1000 / periodSeconds);
}

function hotp(secret: Buffer, counter: number, digits: number): string {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', secret).update(counterBuffer).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function generateTotp(secret: Buffer, step: number, digits = TOTP_DIGITS): string {
  return hotp(secret, step, digits);
}

export interface TotpVerification {
  readonly ok: boolean;
  /** The time-step the code belonged to; used to reject replays. */
  readonly step: number | null;
  /** Which offset matched (-1, 0, +1), for diagnostics only. */
  readonly drift: number | null;
}

/**
 * Verify a code, accepting ±1 step (30 s either way) so a phone clock that is
 * half a minute out does not become a support call. Steps at or below
 * `lastUsedStep` are refused — a code is single-use per account (D-09).
 */
export function verifyTotp(
  secret: Buffer,
  code: string,
  options: { now?: number; lastUsedStep?: number | null; window?: number } = {},
): TotpVerification {
  const normalised = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(normalised)) return { ok: false, step: null, drift: null };
  const now = options.now ?? Date.now();
  const current = totpStep(now);
  const window = options.window ?? 1;
  const lastUsed = options.lastUsedStep ?? null;

  for (let drift = -window; drift <= window; drift += 1) {
    const step = current + drift;
    if (step < 0) continue;
    if (lastUsed !== null && step <= lastUsed) continue;
    if (hotp(secret, step, TOTP_DIGITS) === normalised) {
      return { ok: true, step, drift };
    }
  }
  return { ok: false, step: null, drift: null };
}

export function buildOtpauthUri(input: {
  secret: string;
  accountName: string;
  issuer: string;
  digits?: number;
  period?: number;
}): string {
  const label = encodeURIComponent(input.issuer) + ':' + encodeURIComponent(input.accountName);
  const params = new URLSearchParams({
    secret: input.secret,
    issuer: input.issuer,
    algorithm: 'SHA1',
    digits: String(input.digits ?? TOTP_DIGITS),
    period: String(input.period ?? TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
