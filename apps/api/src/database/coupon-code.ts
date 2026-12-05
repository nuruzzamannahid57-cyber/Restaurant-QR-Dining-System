import { randomInt } from 'node:crypto';

/** Room codes and coupon codes draw from the same look-alike-free alphabet. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * A coupon code a guest can read off a screen and type at the till:
 * `GIFT-XXXX-XXXX`, 32 symbols per slot, so 32⁸ ≈ 1.1 × 10¹² possibilities.
 * The `GIFT-` prefix stops a prize code from ever looking like a table token.
 */
export function newCouponCode(): string {
  let body = '';
  for (let index = 0; index < 8; index += 1) {
    body += ALPHABET[randomInt(ALPHABET.length)];
  }
  return `GIFT-${body.slice(0, 4)}-${body.slice(4)}`;
}
