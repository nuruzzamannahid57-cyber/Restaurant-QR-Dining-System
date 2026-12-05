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

/** The business-local `YYYY-MM-DD` a UTC instant falls in. */
export function businessDayLabel(instant: Date): string {
  return businessDayRange(instant).label;
}

/** Local weekday (0 = Sunday) and hour for peak-hour bucketing. */
export function businessWeekdayHour(instant: Date): { weekday: number; hour: number } {
  const shifted = new Date(instant.getTime() + BUSINESS_TIMEZONE_OFFSET_MINUTES * 60_000);
  return { weekday: shifted.getUTCDay(), hour: shifted.getUTCHours() };
}
