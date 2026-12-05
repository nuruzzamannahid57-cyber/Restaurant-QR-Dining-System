/**
 * Query-cost guard for analytics (step 6).
 *
 * Analytics reads whole windows of orders, payments, sessions and reviews, so it
 * is the one place in the API where a single request can become an expensive
 * table scan. Three caps, all of them enforced before the database is touched:
 *
 *  * **Range cap** — at most 366 days, matching the OpenAPI contract.
 *  * **Row cap** — an export may carry at most `MAX_EXPORT_ROWS` rows; past that
 *    the admin is told to narrow the range instead of the API building a
 *    hundred-megabyte file.
 *  * **Concurrency cap** — at most `MAX_CONCURRENT` analytics queries in flight
 *    per process. Extra requests get a 429 with `Retry-After` semantics rather
 *    than queuing behind each other and holding connections open.
 */
import { Injectable } from '@nestjs/common';
import { businessDayLabel, businessDayStart } from '../common/business-time';
import { ApiError } from '../common/problem';

export const MAX_RANGE_DAYS = 366;
export const MAX_EXPORT_ROWS = 20_000;
export const MAX_CONCURRENT_QUERIES = 2;

export interface AnalyticsRange {
  readonly from: Date;
  readonly to: Date;
  /** Whole days covered, inclusive of both ends. */
  readonly days: number;
  readonly fromLabel: string;
  readonly toLabel: string;
}

@Injectable()
export class QueryBudget {
  private active = 0;

  parse(fromRaw: string | undefined, toRaw: string | undefined): AnalyticsRange {
    const from = parseDate(fromRaw, 'from');
    const to = parseDate(toRaw, 'to');
    if (to < from) {
      throw new ApiError('VALIDATION_FAILED', '`to` must not be before `from`.', {
        errors: [{ path: 'to', message: 'Must be on or after `from`.' }],
      });
    }
    const days = Math.floor((to.getTime() - from.getTime()) / 86_400_000) + 1;
    if (days > MAX_RANGE_DAYS) {
      throw new ApiError(
        'ANALYTICS_RANGE_TOO_LARGE',
        `Pick a range of at most ${MAX_RANGE_DAYS} days (asked for ${days}).`,
      );
    }
    // Windows are half-open in spirit but closed in practice: `to` is the last
    // millisecond of the day, so every query can use `>= from && <= to` and two
    // adjacent windows never overlap by a millisecond.
    const endOfDay = new Date(to.getTime() + 86_400_000 - 1);
    return { from, to: endOfDay, days, fromLabel: isoDay(from), toLabel: isoDay(to) };
  }

  /** The equal-length window immediately before `range` (DoD comparison). */
  previousWindow(range: AnalyticsRange): AnalyticsRange {
    const span = range.to.getTime() - range.from.getTime() + 86_400_000;
    return {
      ...range,
      from: new Date(range.from.getTime() - span),
      to: new Date(range.from.getTime() - 1),
      fromLabel: isoDay(new Date(range.from.getTime() - span)),
      toLabel: isoDay(new Date(range.from.getTime() - 1)),
    };
  }

  shifted(range: AnalyticsRange, months: number): AnalyticsRange {
    const shift = (date: Date) => {
      const copy = new Date(date);
      copy.setUTCMonth(copy.getUTCMonth() + months);
      return copy;
    };
    return {
      ...range,
      from: shift(range.from),
      to: shift(range.to),
      fromLabel: isoDay(shift(range.from)),
      toLabel: isoDay(shift(range.to)),
    };
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= MAX_CONCURRENT_QUERIES) {
      throw new ApiError('ANALYTICS_BUSY', 'Another report is running. Try again shortly.', {
        headers: { 'Retry-After': '2' },
      });
    }
    this.active += 1;
    try {
      return await work();
    } finally {
      this.active -= 1;
    }
  }

  /** Test hook: how many queries are in flight. */
  get inFlight(): number {
    return this.active;
  }
}

function parseDate(raw: string | undefined, field: string): Date {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    throw new ApiError('VALIDATION_FAILED', `\`${field}\` must be YYYY-MM-DD.`, {
      errors: [{ path: field, message: 'Expected YYYY-MM-DD.' }],
    });
  }
  // Parsed as the start of the *business* day, not UTC midnight: the two differ by six
  // hours, and the difference is every order placed between midnight and 06:00 in Dhaka.
  const date = businessDayStart(raw);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError('VALIDATION_FAILED', `\`${field}\` is not a real date.`);
  }
  return date;
}

function isoDay(date: Date): string {
  // Not `toISOString().slice(0, 10)`: a window that starts at 18:00 UTC is the *next*
  // business day, and labelling it with the UTC date would shift every range by one.
  return businessDayLabel(date);
}
