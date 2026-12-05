import { businessDayLabel, businessDayRange, businessDayStart } from './business-time';

/**
 * The business day is UTC+6, and the boundary is where money goes missing: an order
 * placed at 00:30 in Dhaka is 18:30 UTC the day before. Parsing a date query as UTC
 * midnight drops every order in that window from "today" — which is exactly what the
 * analytics range used to do.
 */
describe('business time', () => {
  it('puts local midnight six hours before UTC midnight', () => {
    expect(businessDayStart('2026-12-06').toISOString()).toBe('2026-12-05T18:00:00.000Z');
  });

  it('labels an instant that is already tomorrow in UTC as today', () => {
    // 18:30 UTC on the 5th is 00:30 on the 6th in Dhaka.
    expect(businessDayLabel(new Date('2026-12-05T18:30:00.000Z'))).toBe('2026-12-06');
    expect(
      businessDayStart(businessDayLabel(new Date('2026-12-05T18:30:00.000Z'))).toISOString(),
    ).toBe('2026-12-05T18:00:00.000Z');
  });

  it('is the inverse of the label at both ends of the day', () => {
    const label = '2026-03-10';
    const { from, to } = businessDayRange(new Date('2026-03-10T09:00:00.000Z'));
    expect(from.toISOString()).toBe(businessDayStart(label).toISOString());
    expect(businessDayLabel(from)).toBe(label);
    // Half-open: the last millisecond of the day still belongs to it.
    expect(businessDayLabel(new Date(to.getTime() - 1))).toBe(label);
    expect(businessDayLabel(to)).toBe('2026-03-11');
  });

  it('refuses a label that is not a date', () => {
    expect(() => businessDayStart('2026-3-1')).toThrow(RangeError);
  });
});
