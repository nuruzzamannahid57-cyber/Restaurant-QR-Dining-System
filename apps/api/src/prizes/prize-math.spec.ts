import {
  budgetAlertDue,
  couponDiscountPaisa,
  isCouponValidAt,
  meetsMinimumBill,
} from './prize-math';

/**
 * Prize arithmetic (D-44). The cap is the whole point: a "50 % off" coupon must
 * never take more than its own hard maximum off a bill, whatever the bill is.
 */
describe('couponDiscountPaisa', () => {
  const percent = {
    discountType: 'PERCENT' as const,
    discountValue: '50.00',
    minBillAmount: '500.00',
    maxDiscountAmount: '200.00',
  };

  it('applies the percentage and then the cap, in integer paisa', () => {
    expect(couponDiscountPaisa(percent, 100_000)).toBe(20_000); // ৳500 → capped at ৳200
    expect(couponDiscountPaisa(percent, 60_000)).toBe(20_000); // ৳300 → exactly the cap
    expect(couponDiscountPaisa(percent, 20_000)).toBe(10_000); // ৳100 → ৳50, under the cap
  });

  it('rounds half-up once, and never exceeds the bill', () => {
    // 33.33 % of ৳0.03 = ৳0.009999 → half-up to 1 paisa.
    expect(
      couponDiscountPaisa({ ...percent, discountValue: '33.33', maxDiscountAmount: '0.00' }, 3),
    ).toBe(1);
    expect(
      couponDiscountPaisa({ ...percent, discountType: 'FLAT', discountValue: '999.00' }, 500),
    ).toBe(500);
  });

  it('treats a zero cap as "no cap" and an empty bill as zero', () => {
    expect(
      couponDiscountPaisa({ ...percent, discountValue: '10.00', maxDiscountAmount: '0.00' }, 1_000),
    ).toBe(100);
    expect(couponDiscountPaisa(percent, 0)).toBe(0);
  });
});

describe('minimum bill, validity and budget alerts', () => {
  const coupon = {
    discountType: 'FLAT' as const,
    discountValue: '100.00',
    minBillAmount: '500.00',
    maxDiscountAmount: '200.00',
  };

  it('needs the subtotal to reach the minimum, inclusive', () => {
    expect(meetsMinimumBill(coupon, 49_999)).toBe(false);
    expect(meetsMinimumBill(coupon, 50_000)).toBe(true);
  });

  it('is valid only inside its window, while active and not reversed', () => {
    const now = new Date('2026-05-01T12:00:00Z');
    const base = {
      validFrom: new Date('2026-05-01T00:00:00Z'),
      validTo: new Date('2026-05-02T00:00:00Z'),
      isActive: true,
      reversedAt: null,
    };
    expect(isCouponValidAt(base, now)).toBe(true);
    expect(isCouponValidAt({ ...base, validTo: new Date('2026-04-30T00:00:00Z') }, now)).toBe(
      false,
    );
    expect(isCouponValidAt({ ...base, isActive: false }, now)).toBe(false);
    expect(isCouponValidAt({ ...base, reversedAt: now }, now)).toBe(false);
  });

  it('raises the alert on whichever arm of the budget fills first', () => {
    const budget = { maxCount: 20, maxPaisa: 200_000 };
    expect(budgetAlertDue({ count: 16, paisa: 0 }, budget, 80)).toBe(true);
    expect(budgetAlertDue({ count: 15, paisa: 159_000 }, budget, 80)).toBe(false);
    expect(budgetAlertDue({ count: 15, paisa: 160_000 }, budget, 80)).toBe(true);
    // Never divide by zero when a budget arm is switched off.
    expect(budgetAlertDue({ count: 3, paisa: 3 }, { maxCount: 0, maxPaisa: 0 }, 80)).toBe(false);
  });
});
