import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, fromPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { BillingService } from '../billing/billing.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { businessDayRange } from '../common/business-time';
import { AdminActor } from '../floor/tables.service';
import { RealtimeBus, STAFF_ROOM, tableRoom } from '../realtime/realtime.bus';
import type { CouponRejectReason } from '../database/prize.types';
import type { BillView } from '../billing/billing.service';

export interface CouponRedeemView {
  readonly bill: BillView;
  readonly coupon: {
    readonly id: string;
    readonly code: string;
    readonly titleEn: string;
    readonly titleBn: string | null;
    readonly discountAmount: string;
  };
}

export interface PrizeBudgetView {
  readonly budget: { readonly maxCount: number; readonly maxValue: string };
  readonly used: { readonly count: number; readonly value: string };
  readonly alertPercent: number;
}

const REJECTIONS: Record<CouponRejectReason, { code: ErrorCode; message: string }> = {
  NOT_FOUND: { code: 'COUPON_NOT_FOUND', message: 'That prize code does not exist.' },
  NOT_YOURS: { code: 'COUPON_NOT_YOURS', message: 'That prize belongs to another table.' },
  ALREADY_USED: { code: 'COUPON_ALREADY_USED', message: 'That prize has already been used.' },
  EXPIRED: { code: 'COUPON_EXPIRED', message: 'That prize has expired.' },
  BILL_NOT_OPEN: { code: 'BILL_NOT_OPEN', message: 'The bill is no longer open.' },
  BELOW_MINIMUM: {
    code: 'COUPON_MIN_BILL_NOT_MET',
    message: 'The bill has not reached the prize minimum yet.',
  },
};

/**
 * Prize redemption (D-44).
 *
 * The coupon itself never decides its own value at redemption time: the snapshot
 * stored when it was issued does, and the arithmetic runs here in integer paisa on
 * the server. The client's only job is to send the code.
 *
 * Redemption and reversal both run inside the database's serialised prize
 * section, so a double tap on two tabs, two tills racing on the same code, or a
 * refund landing mid-redeem cannot produce a second discount. Every path writes an
 * audit row — a discount is money, and money leaves a trail.
 */
@Injectable()
export class PrizesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly billing: BillingService,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  /** Applies a prize code to the open bill of the guest's own visit. */
  async redeemForSession(
    sessionId: string,
    tableId: string,
    rawCode: string,
  ): Promise<CouponRedeemView> {
    // Recompute the bill from its lines first: a coupon must never be applied to a
    // subtotal that went stale while the code was being typed.
    const bill = await this.billing.forSession(sessionId, tableId);
    return this.redeem(bill.id, sessionId, rawCode, null);
  }

  /** Applies a prize code at the till, on behalf of the table. */
  async redeemForStaff(
    billId: string,
    rawCode: string,
    actor: AdminActor,
  ): Promise<CouponRedeemView> {
    const existing = await this.db.bills.byId(billId);
    if (!existing) throw new ApiError('BILL_NOT_FOUND', 'No such bill.');
    const bill = await this.billing.forSession(existing.sessionId, existing.tableId);
    return this.redeem(bill.id, existing.sessionId, rawCode, actor);
  }

  /** Today's budget meter, for the admin dashboard. */
  async budget(): Promise<PrizeBudgetView> {
    const settings = await this.db.settings.get();
    const day = businessDayRange(new Date());
    const used = await this.db.coupons.issuedBetween(day.from, day.to);
    return {
      budget: {
        maxCount: settings.gamePrizeDailyBudgetCount,
        maxValue: settings.gamePrizeDailyBudgetAmount,
      },
      used: { count: used.count, value: fromPaisa(used.paisa) },
      alertPercent: settings.gamePrizeBudgetAlertPercent,
    };
  }

  private async redeem(
    billId: string,
    sessionId: string,
    rawCode: string,
    actor: AdminActor | null,
  ): Promise<CouponRedeemView> {
    const code = rawCode.trim().toUpperCase();
    const outcome = await this.db.coupons.redeemOnBill({
      code,
      billId,
      sessionId,
      now: new Date(),
    });
    if (!outcome.ok) {
      const rejection = REJECTIONS[outcome.reason];
      throw new ApiError(rejection.code, rejection.message);
    }

    await this.audit.record({
      action: 'bill.coupon.redeemed',
      entity: 'Bill',
      entityId: billId,
      before: { discountAmount: '0.00' },
      after: { discountAmount: fromPaisa(outcome.discountPaisa), total: outcome.bill.total },
      metadata: {
        couponId: outcome.coupon.id,
        couponCode: outcome.coupon.code,
        sessionId,
        discountType: outcome.coupon.discountType,
        discountValue: outcome.coupon.discountValue,
        maxDiscountAmount: outcome.coupon.maxDiscountAmount,
        minBillAmount: outcome.coupon.minBillAmount,
        subtotal: outcome.bill.subtotal,
      },
      actorType: actor ? 'STAFF' : 'GUEST',
      actorId: actor?.id ?? null,
    });

    this.bus.publish({
      room: STAFF_ROOM,
      event: 'bill.coupon_redeemed',
      payload: {
        billId,
        tableId: outcome.bill.tableId,
        discountAmount: fromPaisa(outcome.discountPaisa),
      },
    });
    this.bus.publish({
      room: tableRoom(outcome.bill.tableId),
      event: 'bill.updated',
      payload: { billId, total: outcome.bill.total, discountAmount: outcome.bill.discountAmount },
    });

    const view = await this.billing.forStaff(billId);
    return {
      bill: view,
      coupon: {
        id: outcome.coupon.id,
        code: outcome.coupon.code,
        titleEn: outcome.coupon.titleEn,
        titleBn: outcome.coupon.titleBn,
        discountAmount: fromPaisa(outcome.discountPaisa),
      },
    };
  }
}
