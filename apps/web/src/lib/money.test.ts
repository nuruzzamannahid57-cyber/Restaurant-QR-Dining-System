import { describe, expect, it } from 'vitest';
import { formatPaisa, formatMoney, sumMoney, toPaisa, fromPaisa } from './money';

/**
 * The bill is the one screen where a rounding bug is a customer complaint, so the
 * money helpers are tested in paisa and never in floats.
 */
describe('money', () => {
  it('parses decimal strings into integer paisa without float drift', () => {
    expect(toPaisa('0.10')).toBe(10);
    expect(toPaisa('0.20')).toBe(20);
    expect(toPaisa('1250.00')).toBe(125_000);
    // The shared parser rejects sub-paisa precision outright rather than rounding
    // a value the API would never send.
    expect(() => toPaisa('0.005')).toThrow();
    expect(fromPaisa(125_000)).toBe('1250.00');
  });

  it('sums in paisa, so 0.10 + 0.20 is exactly 0.30', () => {
    expect(sumMoney(['0.10', '0.20'])).toBe(30);
    expect(fromPaisa(sumMoney(['0.10', '0.20']))).toBe('0.30');
    expect(sumMoney(['1250.00', '99.50', '0.50'])).toBe(135_000);
  });

  it('formats in English and Bangla from the same integer', () => {
    expect(formatPaisa(125_000, 'en')).toContain('1,250');
    expect(formatPaisa(125_000, 'bn')).toContain('১');
    expect(formatMoney('1250.00', 'en')).toBe(formatPaisa(125_000, 'en'));
  });
});
