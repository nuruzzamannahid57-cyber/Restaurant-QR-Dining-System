/**
 * Menu availability.
 *
 * A venue serves breakfast until 11:00 and biryani from 12:00, in *its* local time,
 * not the server's. Rather than pulling in a timezone database we use the fixed
 * Asia/Dhaka offset (UTC+6, no DST since 2009) and compare minutes since local
 * midnight — a pure function that can be tested at the boundaries.
 */
export const VENUE_UTC_OFFSET_MINUTES = 360;

export function minutesSinceLocalMidnight(
  now: Date,
  offsetMinutes = VENUE_UTC_OFFSET_MINUTES,
): number {
  const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes();
}

/** "HH:mm" → minutes. Returns null for anything that is not a valid clock time. */
export function parseClock(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * True when the item may be ordered now.
 *
 * A window may wrap midnight (22:00 → 02:00, the late-night menu), which is why
 * this is not a simple `from <= now <= to`.
 */
export function isWithinSchedule(
  from: string | null,
  to: string | null,
  now: Date = new Date(),
  offsetMinutes = VENUE_UTC_OFFSET_MINUTES,
): boolean {
  const start = parseClock(from);
  const end = parseClock(to);
  if (start === null && end === null) return true;
  const current = minutesSinceLocalMidnight(now, offsetMinutes);
  if (start === null) return current <= (end as number);
  if (end === null) return current >= start;
  if (start === end) return true;
  return start < end ? current >= start && current <= end : current >= start || current <= end;
}

/** An item is orderable when it is active, flagged available and inside its window. */
export function isOrderableNow(
  item: {
    isActive: boolean;
    isAvailable: boolean;
    availableFrom: string | null;
    availableTo: string | null;
  },
  now: Date = new Date(),
): boolean {
  return (
    item.isActive && item.isAvailable && isWithinSchedule(item.availableFrom, item.availableTo, now)
  );
}
