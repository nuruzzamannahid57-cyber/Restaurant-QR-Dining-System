import { toPaisa } from '@qrdining/shared';
import { roundHalfUp } from '../billing/bill.math';

/**
 * Coupon arithmetic, in integer paisa (D-44).
 *
 * A prize coupon carries a snapshot of the policy that was in force when it was
 * issued: its own value, its own minimum bill and its own hard cap. That means a
 * later settings change can never inflate a coupon that is already in a guest's
 * hand, and the redemption path has nothing to look up but the coupon itself.
 */
export interface CouponPolicy {
  readonly discountType: 'PERCENT' | 'FLAT';
  /** Decimal string. `PERCENT` means percent (15.00 = 15 %), `FLAT` means taka. */
  readonly discountValue: string;
  readonly minBillAmount: string;
  readonly maxDiscountAmount: string;
}

/**
 * What the coupon takes off a bill with this subtotal.
 *
 *  * percent coupons round half-up, once, on the subtotal;
 *  * the result can never exceed the coupon's cap, and never exceed the subtotal;
 *  * a cap of `0.00` is treated as "no cap" so a hand-issued coupon without a
 *    policy cannot be silently worthless.
 */
export function couponDiscountPaisa(coupon: CouponPolicy, subtotalPaisa: number): number {
  if (subtotalPaisa <= 0) return 0;

  const raw =
    coupon.discountType === 'PERCENT'
      ? roundHalfUp(subtotalPaisa * toPaisa(coupon.discountValue), 10_000)
      : toPaisa(coupon.discountValue);

  const cap = toPaisa(coupon.maxDiscountAmount);
  const capped = cap > 0 ? Math.min(raw, cap) : raw;
  return Math.max(0, Math.min(capped, subtotalPaisa));
}

/** True when the bill is big enough for the coupon to be usable at all. */
export function meetsMinimumBill(coupon: CouponPolicy, subtotalPaisa: number): boolean {
  return subtotalPaisa >= toPaisa(coupon.minBillAmount);
}

/** Has the coupon run out of time? Both bounds are inclusive. */
export function isCouponValidAt(
  coupon: {
    validFrom: Date | null;
    validTo: Date | null;
    isActive: boolean;
    reversedAt: Date | null;
  },
  now: Date,
): boolean {
  if (!coupon.isActive || coupon.reversedAt) return false;
  if (coupon.validFrom && coupon.validFrom > now) return false;
  if (coupon.validTo && coupon.validTo < now) return false;
  return true;
}

/** True once either budget arm (count or value) has reached `percent`. */
export function budgetAlertDue(
  used: { count: number; paisa: number },
  budget: { maxCount: number; maxPaisa: number },
  percent: number,
): boolean {
  const share = (value: number, max: number) => (max <= 0 ? 0 : Math.floor((value * 100) / max));
  const threshold = Math.min(100, Math.max(1, percent));
  return (
    share(used.count, budget.maxCount) >= threshold ||
    share(used.paisa, budget.maxPaisa) >= threshold
  );
}
