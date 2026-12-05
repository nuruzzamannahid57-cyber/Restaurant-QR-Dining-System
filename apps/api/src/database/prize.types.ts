import type { BillRow } from './billing.types';
import type { CouponRow } from './games.types';

/** Restaurant-wide daily prize budget (count and value, in paisa). */
export interface PrizeBudget {
  readonly maxCount: number;
  readonly maxPaisa: number;
}

export interface PrizeIssueInput {
  readonly roomId: string;
  readonly tableId: string;
  readonly sessionId: string;
  readonly titleEn: string;
  readonly titleBn: string | null;
  readonly descriptionEn: string | null;
  readonly descriptionBn: string | null;
  readonly discountType: 'PERCENT' | 'FLAT';
  readonly discountValue: string;
  readonly minBillAmount: string;
  readonly maxDiscountAmount: string;
  readonly validFrom: Date;
  readonly validTo: Date;
  readonly now: Date;
  readonly budget: PrizeBudget;
}

export type PrizeIssueOutcome = {
  readonly coupon: CouponRow | null;
  /** `ISSUED`, `DUPLICATE` (this room already paid out) or `BUDGET`. */
  readonly reason: 'ISSUED' | 'DUPLICATE' | 'BUDGET';
  readonly usedCount: number;
  readonly usedPaisa: number;
};

export type CouponRejectReason =
  'NOT_FOUND' | 'NOT_YOURS' | 'ALREADY_USED' | 'EXPIRED' | 'BILL_NOT_OPEN' | 'BELOW_MINIMUM';

export type CouponRedeemOutcome =
  | {
      readonly ok: true;
      readonly coupon: CouponRow;
      readonly bill: BillRow;
      readonly discountPaisa: number;
    }
  | { readonly ok: false; readonly reason: CouponRejectReason };
