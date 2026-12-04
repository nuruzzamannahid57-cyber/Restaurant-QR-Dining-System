/**
 * Money helpers. The API stores and transmits money as decimal strings
 * (`"1250.00"`, at most 9 integer digits, always two decimals) and never as a
 * JavaScript number — binary floats cannot represent ৳0.10 exactly and a
 * restaurant takes thousands of those a day.
 */

/** Wire format for every money field: DECIMAL(12,2) rendered as a string. */
export const MONEY_PATTERN = /^\d{1,9}\.\d{2}$/;

export function isMoneyString(value: unknown): value is string {
  return typeof value === 'string' && MONEY_PATTERN.test(value);
}

/**
 * Normalise a non-negative amount into the wire format, in integer paisa, so no
 * intermediate step ever touches a float. Throws on malformed input rather than
 * silently rounding — money bugs should be loud.
 */
export function toMoneyString(amount: string | number): string {
  const source = typeof amount === 'number' ? amount.toFixed(2) : amount.trim();
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(source);
  if (!match) {
    throw new Error(`Not a non-negative decimal amount: ${JSON.stringify(amount)}`);
  }
  const whole = match[1] as string;
  const fraction = (match[2] ?? '').padEnd(2, '0');
  return `${whole}.${fraction}`;
}

/** Integer paisa — for exact arithmetic (splits, VAT, change). */
export function toPaisa(amount: string): number {
  const normalised = toMoneyString(amount);
  const [whole, fraction] = normalised.split('.') as [string, string];
  return Number(whole) * 100 + Number(fraction);
}

export function fromPaisa(paisa: number): string {
  if (!Number.isInteger(paisa) || paisa < 0) {
    throw new Error(`Not a non-negative integer paisa amount: ${paisa}`);
  }
  return `${Math.floor(paisa / 100)}.${String(paisa % 100).padStart(2, '0')}`;
}

const BDT_GROUPING = /\B(?=(\d{3})+(?!\d))/g;

/** Display form used by the UI and printed bills: ৳1,250.00 */
export function formatBdt(amount: string, options: { withSymbol?: boolean } = {}): string {
  const [whole, fraction] = toMoneyString(amount).split('.') as [string, string];
  const grouped = whole.replace(BDT_GROUPING, ',');
  return `${options.withSymbol === false ? '' : '৳'}${grouped}.${fraction}`;
}
