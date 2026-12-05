'use client';

import { fromPaisa, toPaisa } from '@qrdining/shared';

/**
 * Money in the browser, without floating point.
 *
 * Every figure the API sends is a decimal string. It is parsed once into integer
 * paisa, summed as integers, and formatted from integers — `0.1 + 0.2` never gets
 * a chance to become `0.30000000000000004` on a bill. The API is still the
 * authority: these helpers display and pre-total a cart, and the server
 * recomputes the real bill from its own data.
 */
export { toPaisa, fromPaisa };

export type Locale = 'en' | 'bn';

const BDT_EN = new Intl.NumberFormat('en-BD', {
  style: 'currency',
  currency: 'BDT',
  currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

const BDT_BN = new Intl.NumberFormat('bn-BD', {
  style: 'currency',
  currency: 'BDT',
  currencyDisplay: 'narrowSymbol',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Formats integer paisa as ৳1,250 / ৳১,২৫০ — never via a float. */
export function formatPaisa(paisa: number, locale: Locale = 'en'): string {
  const amount = Number(fromPaisa(Math.trunc(paisa)));
  return (locale === 'bn' ? BDT_BN : BDT_EN).format(amount);
}

/** Formats a decimal money string ("1250.00") from the API. */
export function formatMoney(value: string, locale: Locale = 'en'): string {
  return formatPaisa(toPaisa(value), locale);
}

/** Sums decimal money strings in paisa. */
export function sumMoney(values: readonly string[]): number {
  return values.reduce((total, value) => total + toPaisa(value), 0);
}
