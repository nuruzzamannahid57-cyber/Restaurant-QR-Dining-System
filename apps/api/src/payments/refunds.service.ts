import { Inject, Injectable } from '@nestjs/common';
import { fromPaisa, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { hasControlCharacter } from '../common/text';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { PaymentRow, RefundRow } from '../database/billing.types';
import { AdminActor } from '../floor/tables.service';
import { RealtimeBus, STAFF_ROOM } from '../realtime/realtime.bus';

export interface RefundView {
  readonly id: string;
  readonly paymentId: string;
  readonly billId: string;
  readonly amount: string;
  readonly reason: string;
  readonly status: RefundRow['status'];
  readonly requestedById: string;
  readonly secondApproverId: string | null;
  readonly mfaVerified: boolean;
  readonly processedAt: LastRefundDate;
}

type LastRefundDate = Date | null;

/**
 * Refunds and voids (B5).
 *
 * Money only moves back through three gates, in this order:
 *
 *   1. a **step-up token** scoped to `REFUND` — enforced by the guard, so a stolen
 *      session cannot refund without the operator's TOTP;
 *   2. **dual control** above `dualControlRefundThreshold` — a second, different,
 *      active staff member must approve, and the requester cannot approve their own;
 *   3. a **non-empty, control-character-free reason**, recorded in the audit entry
 *      along with both approvers, because a refund without a reason is not auditable.
 *
 * The refund is written as a row rather than as a mutated field so the full history
 * survives, and the bill's paid total is decremented in paisa — a partial refund
 * leaves the bill PARTIALLY_PAID, never silently "paid".
 */
@Injectable()
export class RefundsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  async refund(
    paymentId: string,
    body: { amount: string; reason: string; secondApproverId?: string | null },
    actor: AdminActor,
  ): Promise<RefundView> {
    const payment = await this.db.payments.byId(paymentId);
    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No such payment.');
    if (payment.status !== 'SUCCESS') {
      throw new ApiError('REFUND_NOT_ALLOWED', 'Only a settled payment can be refunded.');
    }

    const reason = body.reason.trim();
    if (reason.length < 3) throw new ApiError('VALIDATION_FAILED', 'A refund needs a reason.');
    // Control characters would forge log lines and PDF text; refuse them outright.
    if (hasControlCharacter(reason)) {
      throw new ApiError('VALIDATION_FAILED', 'The reason contains control characters.');
    }

    const amount = toPaisa(body.amount);
    const alreadyRefunded = (await this.db.refunds.listByPayment(paymentId))
      .filter((refund) => refund.status === 'PROCESSED')
      .reduce((total, refund) => total + toPaisa(refund.amount), 0);
    const refundable = toPaisa(payment.amount) - alreadyRefunded;

    if (amount <= 0) throw new ApiError('VALIDATION_FAILED', 'A refund must be greater than zero.');
    if (amount > refundable) {
      throw new ApiError(
        'REFUND_NOT_ALLOWED',
        'That is more than remains refundable on this payment.',
      );
    }

    await this.requireDualControlIfLarge(amount, body.secondApproverId ?? null, actor);

    const refund = await this.db.refunds.create({
      paymentId,
      billId: payment.billId,
      amount: fromPaisa(amount),
      reason,
      status: 'PROCESSED',
      requestedById: actor.id,
      approvedById: actor.id,
      secondApproverId: body.secondApproverId ?? null,
      mfaVerified: true,
      providerReference: payment.gatewayReference,
      processedAt: new Date(),
    });

    const fullyRefunded = amount === refundable;
    const updated = await this.db.payments.update(paymentId, {
      status: fullyRefunded ? 'REFUNDED' : payment.status,
    });

    await this.adjustBill(payment, amount);

    // A refunded visit must not keep a prize discount it did not end up paying for.
    // The coupon is voided here and never becomes reusable, so the same code can't
    // be presented again after the refund.
    const reversedCoupon = await this.db.coupons.reverseForBill(payment.billId, new Date());
    if (reversedCoupon) {
      await this.audit.record({
        action: 'bill.coupon.reversed',
        entity: 'Coupon',
        entityId: reversedCoupon.id,
        before: { redeemedAt: reversedCoupon.redeemedAt, redeemedOnBillId: payment.billId },
        after: { reversedAt: reversedCoupon.reversedAt },
        metadata: {
          billId: payment.billId,
          paymentId,
          refundId: refund.id,
          couponCode: reversedCoupon.code,
          reason,
        },
        actorId: actor.id,
      });
      this.bus.publish({
        room: STAFF_ROOM,
        event: 'bill.coupon_reversed',
        payload: { billId: payment.billId, couponId: reversedCoupon.id },
      });
    }

    await this.audit.record({
      action: 'refund.processed',
      entity: 'Payment',
      entityId: paymentId,
      before: { status: payment.status, amount: payment.amount },
      after: {
        status: updated.status,
        refunded: refund.amount,
        billPaid: (await this.billTotal(payment)).toString(),
      },
      metadata: {
        refundId: refund.id,
        reason,
        secondApproverId: refund.secondApproverId,
        mfaVerified: true,
        remainingRefundable: fromPaisa(refundable - amount),
      },
      actorId: actor.id,
    });

    this.bus.publish({
      room: STAFF_ROOM,
      event: 'payment.refunded',
      payload: { paymentId, billId: payment.billId, amount: refund.amount },
    });

    return this.toView(refund);
  }

  /** Voids an unsettled attempt (the guest cancelled, or the window closed). */
  async void(
    paymentId: string,
    body: { reason: string },
    actor: AdminActor,
  ): Promise<RefundView | PaymentRow> {
    const payment = await this.db.payments.byId(paymentId);
    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No such payment.');
    if (payment.status !== 'INITIATED' && payment.status !== 'PENDING') {
      throw new ApiError('REFUND_NOT_ALLOWED', 'Only an unsettled payment can be voided.');
    }
    const reason = body.reason.trim();
    if (reason.length < 3 || hasControlCharacter(reason)) {
      throw new ApiError('VALIDATION_FAILED', 'A void needs a reason without control characters.');
    }

    const voided = await this.db.payments.update(paymentId, {
      status: 'CANCELLED',
      cancelledAt: new Date(),
      cancelReason: `voided: ${reason}`.slice(0, 200),
    });

    await this.audit.record({
      action: 'payment.voided',
      entity: 'Payment',
      entityId: paymentId,
      before: { status: payment.status },
      after: { status: voided.status },
      metadata: { reason },
      actorId: actor.id,
    });

    return voided;
  }

  async list(paymentId: string): Promise<RefundView[]> {
    return (await this.db.refunds.listByPayment(paymentId)).map((refund) => this.toView(refund));
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private async requireDualControlIfLarge(
    amount: number,
    secondApproverId: string | null,
    actor: AdminActor,
  ): Promise<void> {
    const settings = await this.db.settings.get();
    const threshold = toPaisa(settings.dualControlRefundThreshold ?? '0.00');
    if (threshold <= 0 || amount < threshold) return;

    if (!secondApproverId) {
      throw new ApiError('DUAL_CONTROL_REQUIRED', 'A refund this size needs a second approver.');
    }
    if (secondApproverId === actor.id) {
      throw new ApiError('DUAL_CONTROL_REQUIRED', 'You cannot approve your own refund.');
    }
    const second = await this.db.users.byId(secondApproverId);
    if (!second || !second.isActive) {
      throw new ApiError(
        'DUAL_CONTROL_REQUIRED',
        'The second approver is not an active staff member.',
      );
    }
  }

  private async adjustBill(payment: PaymentRow, amount: number): Promise<void> {
    const bill = await this.db.bills.byId(payment.billId);
    if (!bill) return;
    const paid = Math.max(0, toPaisa(bill.amountPaid) - amount);
    const fullyPaid = paid >= toPaisa(bill.total);
    await this.db.bills.update(bill.id, {
      amountPaid: fromPaisa(paid),
      status: fullyPaid ? 'PAID' : 'PARTIALLY_PAID',
      paidAt: fullyPaid ? bill.paidAt : null,
    });
  }

  private async billTotal(payment: PaymentRow): Promise<number> {
    const bill = await this.db.bills.byId(payment.billId);
    return bill ? toPaisa(bill.amountPaid) : 0;
  }

  toView(refund: RefundRow): RefundView {
    return {
      id: refund.id,
      paymentId: refund.paymentId,
      billId: refund.billId,
      amount: refund.amount,
      reason: refund.reason,
      status: refund.status,
      requestedById: refund.requestedById,
      secondApproverId: refund.secondApproverId,
      mfaVerified: refund.mfaVerified,
      processedAt: refund.processedAt,
    };
  }
}
