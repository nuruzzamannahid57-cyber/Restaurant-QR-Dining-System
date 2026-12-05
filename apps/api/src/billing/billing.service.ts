import { Inject, Injectable } from '@nestjs/common';
import { fromPaisa, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { BillRow, PaymentRow } from '../database/billing.types';
import { AdminActor } from '../floor/tables.service';
import { RealtimeBus, STAFF_ROOM, tableRoom } from '../realtime/realtime.bus';
import { computeBill, splitEqually, sumMoney } from './bill.math';

export interface BillLineView {
  readonly orderId: string;
  readonly orderNumber: number;
  readonly orderItemId: string;
  readonly nameEn: string;
  readonly quantity: number;
  readonly unitPrice: string;
  readonly lineTotal: string;
  readonly status: string;
}

export interface BillView {
  readonly id: string;
  readonly sessionId: string;
  readonly tableId: string;
  readonly status: BillRow['status'];
  readonly currency: 'BDT';
  readonly subtotal: string;
  readonly vatPercent: string;
  readonly vatAmount: string;
  readonly serviceChargePercent: string;
  readonly serviceChargeAmount: string;
  readonly discountAmount: string;
  readonly discountNote: string | null;
  readonly total: string;
  readonly amountPaid: string;
  readonly balanceDue: string;
  readonly lines: BillLineView[];
  /** Present when the caller asked for a split preview. */
  readonly equalShares?: { count: number; shares: string[] };
}

/**
 * Bills.
 *
 * A bill is a *projection* of the session's orders, recomputed from the order
 * lines every time it is read, and persisted when it is requested or paid. That
 * keeps the arithmetic honest: a waiter adding a round after the bill was printed
 * changes the total, and the printed copy is provably stale rather than quietly
 * wrong.
 */
@Injectable()
export class BillingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  async forSession(sessionId: string, tableId: string): Promise<BillView> {
    const lines = await this.lines(sessionId);
    if (lines.length === 0) throw new ApiError('BILL_EMPTY', 'There is nothing to bill yet.');

    const settings = await this.db.settings.get();
    const subtotal = sumMoney(lines.map((line) => line.lineTotal));
    const existing = await this.db.bills.bySession(sessionId);

    const totals = computeBill({
      subtotal,
      vatPercent: settings.vatPercent ?? '0.00',
      serviceChargePercent: settings.serviceChargePercent ?? '0.00',
      discountAmount: existing?.discountAmount ?? '0.00',
    });

    const bill = existing
      ? await this.db.bills.update(existing.id, {
          subtotal: totals.subtotal,
          vatPercent: totals.vatPercent,
          vatAmount: totals.vatAmount,
          serviceChargePercent: totals.serviceChargePercent,
          serviceChargeAmount: totals.serviceChargeAmount,
          total: totals.total,
        })
      : await this.db.bills.create({
          sessionId,
          tableId,
          status: 'OPEN',
          ...totals,
          discountNote: null,
          discountApprovedById: null,
          discountSecondApproverId: null,
          couponId: null,
          amountPaid: '0.00',
          requestedAt: null,
          paidAt: null,
          closedAt: null,
        });

    return this.toView(bill, lines);
  }

  async request(sessionId: string, tableId: string): Promise<BillView> {
    const view = await this.forSession(sessionId, tableId);
    const bill = await this.db.bills.byId(view.id);
    const requested =
      bill?.status === 'OPEN' || bill?.status === 'REQUESTED'
        ? await this.db.bills.update(view.id, { status: 'REQUESTED', requestedAt: new Date() })
        : (bill as BillRow);

    this.bus.publish({
      room: STAFF_ROOM,
      event: 'bill.requested',
      payload: { billId: view.id, tableId },
    });
    this.bus.publish({
      room: tableRoom(tableId),
      event: 'bill.state',
      payload: { billId: view.id, status: requested.status },
    });

    await this.audit.record({
      action: 'bill.requested',
      entity: 'Bill',
      entityId: view.id,
      metadata: { tableId, total: view.total },
    });

    return view;
  }

  /**
   * The open bill of a table's current visit, plus its payments.
   *
   * The cashier console works table-first ("table 4 has asked for the bill"), not
   * bill-first, so it needs this one lookup. It is read-only and exposes nothing
   * the cashier cannot already see from the floor view and a printed bill.
   */
  async forTable(tableId: string): Promise<{ bill: BillView; payments: PaymentRow[] }> {
    const session = await this.db.tableSessions.activeByTable(tableId);
    if (!session) throw new ApiError('SESSION_INVALID', 'This table has no open visit.');
    const bill = await this.forSession(session.id, tableId);
    return { bill, payments: await this.db.payments.listByBill(bill.id) };
  }

  async forStaff(billId: string, shareCount?: number): Promise<BillView> {
    const bill = await this.db.bills.byId(billId);
    if (!bill) throw new ApiError('BILL_NOT_FOUND', 'No such bill.');
    const view = this.toView(bill, await this.lines(bill.sessionId));
    return shareCount && shareCount > 1
      ? {
          ...view,
          equalShares: { count: shareCount, shares: splitEqually(view.total, shareCount) },
        }
      : view;
  }

  /**
   * Applies a discount. Above the configured threshold two distinct approvers are
   * required (dual control, B5) — the caller plus a second, different staff member.
   */
  async applyDiscount(
    billId: string,
    body: { amount: string; note?: string | null; secondApproverId?: string | null },
    actor: AdminActor,
  ): Promise<BillView> {
    const bill = await this.db.bills.byId(billId);
    if (!bill) throw new ApiError('BILL_NOT_FOUND', 'No such bill.');
    if (bill.status === 'PAID' || bill.status === 'VOID') {
      throw new ApiError('BILL_NOT_OPEN', 'This bill is already settled.');
    }

    const settings = await this.db.settings.get();
    const threshold = toPaisa(settings.dualControlRefundThreshold ?? '0.00');
    const amount = toPaisa(body.amount);

    if (amount > 0 && threshold > 0 && amount >= threshold) {
      if (!body.secondApproverId || body.secondApproverId === actor.id) {
        throw new ApiError(
          'DUAL_CONTROL_REQUIRED',
          'A discount this size needs a second approver.',
        );
      }
      const second = await this.db.users.byId(body.secondApproverId);
      if (!second || !second.isActive) {
        throw new ApiError(
          'DUAL_CONTROL_REQUIRED',
          'The second approver is not an active staff member.',
        );
      }
    }

    const lines = await this.lines(bill.sessionId);
    const subtotal = sumMoney(lines.map((line) => line.lineTotal));
    const totals = computeBill({
      subtotal,
      vatPercent: bill.vatPercent,
      serviceChargePercent: bill.serviceChargePercent,
      discountAmount: body.amount,
    });

    const updated = await this.db.bills.update(billId, {
      ...totals,
      discountNote: body.note ?? null,
      discountApprovedById: actor.id,
      discountSecondApproverId: body.secondApproverId ?? null,
    });

    await this.audit.record({
      action: 'bill.discount',
      entity: 'Bill',
      entityId: billId,
      before: { discountAmount: bill.discountAmount, total: bill.total },
      after: { discountAmount: updated.discountAmount, total: updated.total },
      metadata: {
        secondApproverId: body.secondApproverId ?? null,
        note: body.note ?? null,
      },
      actorId: actor.id,
    });

    return this.toView(updated, lines);
  }

  /** Closes a settled bill and releases the table. Unpaid bills are refused. */
  async close(billId: string, actor: AdminActor): Promise<BillView> {
    const bill = await this.db.bills.byId(billId);
    if (!bill) throw new ApiError('BILL_NOT_FOUND', 'No such bill.');
    if (bill.status === 'PAID') {
      // already settled: closing is idempotent
    } else if (toPaisa(bill.amountPaid) < toPaisa(bill.total)) {
      throw new ApiError('BILL_NOT_PAID', 'This bill is not fully paid.');
    }

    const closed = await this.db.bills.update(billId, {
      status: 'PAID',
      closedAt: bill.closedAt ?? new Date(),
      paidAt: bill.paidAt ?? new Date(),
    });
    await this.db.tables.update(bill.tableId, { status: 'FREE' });

    await this.audit.record({
      action: 'bill.closed',
      entity: 'Bill',
      entityId: billId,
      after: { status: closed.status, total: closed.total, amountPaid: closed.amountPaid },
      actorId: actor.id,
    });

    return this.toView(closed, await this.lines(bill.sessionId));
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private async lines(sessionId: string): Promise<BillLineView[]> {
    const orders = await this.db.orders.bySession(sessionId);
    const lines: BillLineView[] = [];

    for (const order of orders) {
      if (order.status === 'CANCELLED') continue;
      for (const item of order.items) {
        if (item.status === 'CANCELLED') continue;
        const addOnPaisa = item.addOns.reduce(
          (total, addOn) => total + toPaisa(addOn.unitPrice) * addOn.quantity,
          0,
        );
        const unitPaisa = toPaisa(item.unitPrice) + addOnPaisa;
        lines.push({
          orderId: order.id,
          orderNumber: order.orderNumber,
          orderItemId: item.id,
          nameEn: item.nameEnSnapshot,
          quantity: item.quantity,
          unitPrice: fromPaisa(unitPaisa),
          lineTotal: fromPaisa(unitPaisa * item.quantity),
          status: item.status,
        });
      }
    }

    return lines;
  }

  toView(bill: BillRow, lines: BillLineView[]): BillView {
    return {
      id: bill.id,
      sessionId: bill.sessionId,
      tableId: bill.tableId,
      status: bill.status,
      currency: 'BDT',
      subtotal: bill.subtotal,
      vatPercent: bill.vatPercent,
      vatAmount: bill.vatAmount,
      serviceChargePercent: bill.serviceChargePercent,
      serviceChargeAmount: bill.serviceChargeAmount,
      discountAmount: bill.discountAmount,
      discountNote: bill.discountNote,
      total: bill.total,
      amountPaid: bill.amountPaid,
      balanceDue: fromPaisa(Math.max(0, toPaisa(bill.total) - toPaisa(bill.amountPaid))),
      lines,
    };
  }
}
