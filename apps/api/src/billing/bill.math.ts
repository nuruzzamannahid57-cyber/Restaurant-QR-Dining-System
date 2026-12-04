import { fromPaisa, toPaisa } from '@qrdining/shared';

/**
 * Bill arithmetic (D-32).
 *
 * Every figure is integer paisa; the only rounding happens once per component and
 * is half-up, which is what a printed bill in Bangladesh shows. Order of
 * application:
 *
 *   service charge = round(subtotal × service%)
 *   VAT            = round((subtotal + service charge) × vat%)
 *   total          = subtotal + service charge + VAT − discount
 *
 * VAT on the service charge is how a restaurant's VAT invoice actually reads, and
 * computing it in that order means `subtotal + vat + service − discount` always
 * equals `total` exactly, with no reconciliation drift.
 */
export interface BillTotals {
  readonly subtotal: string;
  readonly vatPercent: string;
  readonly serviceChargePercent: string;
  readonly vatAmount: string;
  readonly serviceChargeAmount: string;
  readonly discountAmount: string;
  readonly total: string;
}

/** Half-up rounding of a rational, in integer arithmetic. */
export function roundHalfUp(numerator: number, denominator: number): number {
  if (denominator <= 0) throw new Error('denominator must be positive');
  return Math.floor((numerator * 2 + denominator) / (denominator * 2));
}

/** Applies a percentage (`"7.50"`) to a paisa amount. */
export function applyPercent(paisa: number, percent: string): number {
  // percent is "7.50" → 750 basis points of a percent, so divide by 10 000.
  return roundHalfUp(paisa * toPaisa(percent), 10_000);
}

export function computeBill(input: {
  subtotal: string;
  vatPercent: string;
  serviceChargePercent: string;
  discountAmount?: string;
}): BillTotals {
  const subtotal = toPaisa(input.subtotal);
  const service = applyPercent(subtotal, input.serviceChargePercent);
  const vat = applyPercent(subtotal + service, input.vatPercent);
  const discount = input.discountAmount ? toPaisa(input.discountAmount) : 0;

  if (discount > subtotal + service + vat) {
    throw new Error('discount exceeds the bill');
  }

  return {
    subtotal: fromPaisa(subtotal),
    vatPercent: input.vatPercent,
    serviceChargePercent: input.serviceChargePercent,
    vatAmount: fromPaisa(vat),
    serviceChargeAmount: fromPaisa(service),
    discountAmount: fromPaisa(discount),
    total: fromPaisa(subtotal + service + vat - discount),
  };
}

/**
 * Splits a bill into `parts` shares that sum to exactly the total.
 *
 * The naive `total / parts` leaves a paisa behind (or invents one); the first
 * `remainder` shares therefore carry one extra paisa, which is also what a venue
 * does when it rounds a split by hand.
 */
export function splitEqually(total: string, parts: number): string[] {
  if (!Number.isInteger(parts) || parts < 2 || parts > 50) {
    throw new Error('a split needs between 2 and 50 shares');
  }
  const paisa = toPaisa(total);
  const base = Math.floor(paisa / parts);
  const remainder = paisa - base * parts;
  return Array.from({ length: parts }, (_, index) => fromPaisa(base + (index < remainder ? 1 : 0)));
}

/** Sums money strings without ever touching a float. */
export function sumMoney(values: readonly string[]): string {
  return fromPaisa(values.reduce((total, value) => total + toPaisa(value), 0));
}
