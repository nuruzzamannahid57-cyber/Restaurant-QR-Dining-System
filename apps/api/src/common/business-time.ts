/**
 * Business-day arithmetic for a Dhaka restaurant: UTC+6, no DST, so "today" is
 * a fixed shift away from UTC. Every daily figure in the system (order numbers,
 * leaderboards, analytics buckets) uses this one definition.
 */
export const BUSINESS_TIMEZONE_OFFSET_MINUTES = 360;

export interface BusinessDay {
  /** Inclusive UTC instant of local midnight. */
  readonly from: Date;
  /** Exclusive UTC instant of the next local midnight. */
  readonly to: Date;
  /** `YYYY-MM-DD` in business-local time. */
  readonly label: string;
}

export function businessDayRange(instant: Date): BusinessDay {
  const shifted = new Date(instant.getTime() + BUSINESS_TIMEZONE_OFFSET_MINUTES * 60_000);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const startUtc = Date.UTC(year, month, day) - BUSINESS_TIMEZONE_OFFSET_MINUTES * 60_000;
  return {
    from: new Date(startUtc),
    to: new Date(startUtc + 24 * 60 * 60 * 1000),
    label: `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/**
 * The UTC instant of local midnight for a `YYYY-MM-DD` label.
 *
 * The inverse of {@link businessDayLabel}, and the reason a date query is not
 * `new Date(`${label}T00:00:00Z`)`: the business day starts six hours before UTC
 * midnight, so parsing a label as UTC midnight loses every order placed between
 * 00:00 and 06:00 in Dhaka (18:00–24:00 UTC the day before).
 */
export function businessDayStart(label: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
  if (!match) throw new RangeError(`not a business day label: ${label}`);
  const [, year, month, day] = match as unknown as [string, string, string, string];
  const utcMidnight = Date.UTC(Number(year), Number(month) - 1, Number(day));
  return new Date(utcMidnight - BUSINESS_TIMEZONE_OFFSET_MINUTES * 60_000);
}

/** The business-local `YYYY-MM-DD` a UTC instant falls in. */
export function businessDayLabel(instant: Date): string {
  return businessDayRange(instant).label;
}

/** Local weekday (0 = Sunday) and hour for peak-hour bucketing. */
export function businessWeekdayHour(instant: Date): { weekday: number; hour: number } {
  const shifted = new Date(instant.getTime() + BUSINESS_TIMEZONE_OFFSET_MINUTES * 60_000);
  return { weekday: shifted.getUTCDay(), hour: shifted.getUTCHours() };
}
