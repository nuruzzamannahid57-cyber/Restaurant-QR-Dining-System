import { Inject, Injectable, Logger } from '@nestjs/common';
import { PaymentMethod, fromPaisa, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { BillingService } from '../billing/billing.service';
import { AppConfigService } from '../config/config.module';
import { splitEqually } from '../billing/bill.math';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { BillRow, PaymentRow } from '../database/billing.types';
import { AdminActor } from '../floor/tables.service';
import { RealtimeBus, STAFF_ROOM, tableRoom } from '../realtime/realtime.bus';
import { TrafficService } from '../traffic/traffic.service';
import { PaymentVelocityService } from './velocity.service';
import { createHash, randomBytes } from 'node:crypto';
import {
  GatewayLookupError,
  PAYMENT_GATEWAY,
  PaymentGatewayPort,
  WebhookRequest,
} from './gateway.port';

const PAYMENT_WINDOW_MINUTES = 15;
const FRAUD_WINDOW_MINUTES = 10;
const FRAUD_MAX_ATTEMPTS = 8;
/*
 * Velocity limits are split by traffic class in `PaymentVelocityService` (D-38):
 * the venue is counted per device and per table, and only ever alerts at the room
 * level; the outside world keeps the strict per-address cap. The numbers live in
 * the validated environment so an operator can tighten them without a deploy.
 */

export interface PaymentView {
  readonly id: string;
  readonly billId: string;
  readonly method: PaymentMethod;
  readonly status: PaymentRow['status'];
  readonly amount: string;
  readonly currency: string;
  readonly redirectUrl: string | null;
  readonly expiresAt: string | null;
  readonly splitType: PaymentRow['splitType'];
  readonly splitShareIndex: number | null;
  readonly splitShareCount: number | null;
}

/**
 * Payments.
 *
 * The rules that make this safe, and where they live:
 *  * **Amounts are computed server-side** from the bill (`BillingService`), never
 *    taken from the client; a client that asks to pay ৳1 for a ৳900 bill gets a
 *    payment for ৳900.
 *  * **Idempotency** — a repeated `Idempotency-Key` returns the original payment;
 *    a *different* body under the same key is refused.
 *  * **Webhooks are hints** — the signature authenticates the delivery, the replay
 *    store stops redelivery loops, and the settlement decision comes from
 *    `fetchTransaction`, so a forged amount cannot settle anything.
 *  * **Cash is manual** — a cashier confirms with a step-up token, the payment has
 *    a 15-minute window, and the confirmation is audited and broadcast.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGatewayPort,
    private readonly billing: BillingService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
    private readonly traffic: TrafficService,
    private readonly velocity: PaymentVelocityService,
  ) {}

  async start(
    sessionId: string,
    tableId: string,
    body: {
      method: PaymentMethod;
      idempotencyKey: string;
      splitType?: 'NONE' | 'ITEMS' | 'EQUAL';
      splitShareIndex?: number | null;
      splitShareCount?: number | null;
    },
    options: {
      returnUrl?: string;
      failUrl?: string;
      cancelUrl?: string;
      ip?: string | null;
      deviceId?: string | null;
    } = {},
  ): Promise<PaymentView> {
    const billView = await this.billing.forSession(sessionId, tableId);
    const bill = (await this.db.bills.byId(billView.id)) as BillRow;

    const shares =
      body.splitType === 'EQUAL' && body.splitShareCount && body.splitShareCount > 1
        ? splitEqually(billView.balanceDue, body.splitShareCount)
        : null;
    const amount = shares
      ? (shares[(body.splitShareIndex ?? 1) - 1] as string)
      : billView.balanceDue;
    if (toPaisa(amount) <= 0)
      throw new ApiError('BILL_ALREADY_PAID', 'There is nothing left to pay.');

    const existing = await this.db.payments.byIdempotencyKey(body.idempotencyKey);
    if (existing) {
      // Same key, same intent: return the original. A different amount or bill
      // under the same key means a client bug or a replay attempt — refuse it.
      if (existing.billId !== bill.id || existing.amount !== amount) {
        throw new ApiError(
          'IDEMPOTENCY_KEY_REUSED',
          'That idempotency key was used for a different payment.',
        );
      }
      return this.toView(existing, null);
    }

    // Admitted *after* the idempotency check: a client that retries a request has not
    // made a second attempt, and should not spend its budget as if it had.
    const identity = {
      sessionId,
      tableId,
      deviceKey: PaymentVelocityService.deviceKeyOf(options.deviceId, sessionId),
      ip: options.ip ?? null,
      venue: this.traffic.classify(options.ip ?? null) === 'VENUE',
    };
    await this.velocity.admit(identity);
    await this.enforceFraudLimits(sessionId);

    const cash = body.method === 'CASH';
    const now = new Date();
    const expiresAt = new Date(now.getTime() + PAYMENT_WINDOW_MINUTES * 60_000);
    // Unguessable: a reference is visible to the guest in the redirect URL and to
    // anyone who reads a gateway dashboard, so it must not be predictable.
    const providerReference = `qrd_${bill.id.slice(0, 8)}_${Date.now().toString(36)}_${randomBytes(9).toString('hex')}`;

    const payment = await this.db.payments.create({
      billId: bill.id,
      sessionId,
      method: body.method,
      gateway: cash ? 'NONE' : this.gateway.provider,
      status: cash ? 'PENDING' : 'INITIATED',
      amount,
      currency: 'BDT',
      idempotencyKey: body.idempotencyKey,
      gatewayTransactionId: null,
      gatewayReference: cash ? null : providerReference,
      gatewayPayload: null,
      failureReason: null,
      splitType: body.splitType ?? 'NONE',
      splitShareIndex: body.splitType === 'EQUAL' ? (body.splitShareIndex ?? null) : null,
      splitShareCount: body.splitType === 'EQUAL' ? (body.splitShareCount ?? null) : null,
      confirmedById: null,
      confirmedAt: null,
      paidAt: null,
      expiresAt,
      cancelledAt: null,
      cancelReason: null,
      stepUpVerified: false,
      attemptNumber: 1,
      gatewayAmount: null,
      gatewayCurrency: null,
      amountMatches: null,
    });
    this.velocity.remember(payment.id, identity);

    let redirectUrl: string | null = null;
    if (!cash) {
      const checkout = await this.gateway.createCheckout({
        paymentId: payment.id,
        providerReference,
        amount,
        currency: 'BDT',
        description: `Table ${tableId.slice(0, 8)} bill`,
        // The provider's redirect comes back to our own return route, which
        // re-confirms the transaction by tran_id before anything is settled.
        returnUrl:
          options.returnUrl ??
          `${this.config.all.payments.returnBaseUrl}/payments/returns/${this.gateway.provider.toLowerCase()}`,
        failUrl:
          options.failUrl ?? `${this.config.all.payments.returnBaseUrl}/payments/returns/failed`,
        cancelUrl:
          options.cancelUrl ??
          `${this.config.all.payments.returnBaseUrl}/payments/returns/cancelled`,
      });
      redirectUrl = checkout.redirectUrl;
    } else {
      // A cash payment is a request for a waiter/cashier to come over.
      this.bus.publish({
        room: STAFF_ROOM,
        event: 'payment.cash_requested',
        payload: { paymentId: payment.id, tableId, amount },
      });
    }

    await this.audit.record({
      action: 'payment.initiated',
      entity: 'Payment',
      entityId: payment.id,
      metadata: { billId: bill.id, method: body.method, amount, gateway: payment.gateway },
    });

    return this.toView(payment, redirectUrl);
  }

  async get(id: string, sessionId?: string): Promise<PaymentView> {
    const payment = await this.db.payments.byId(id);
    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No such payment.');
    if (sessionId && payment.sessionId !== sessionId) {
      throw new ApiError('PAYMENT_NOT_FOUND', 'No such payment.');
    }
    return this.toView(payment, null);
  }

  /** Cashier confirms cash in hand. Step-up is enforced by the controller guard. */
  async confirmCash(paymentId: string, actor: AdminActor): Promise<PaymentView> {
    const payment = await this.db.payments.byId(paymentId);
    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No such payment.');
    if (payment.method !== 'CASH') {
      throw new ApiError('PAYMENT_NOT_PENDING', 'Only cash payments are confirmed by hand.');
    }
    if (payment.status === 'SUCCESS') return this.toView(payment, null);
    if (payment.status !== 'PENDING' && payment.status !== 'INITIATED') {
      throw new ApiError('PAYMENT_NOT_PENDING', 'This payment can no longer be confirmed.');
    }
    if (payment.expiresAt && payment.expiresAt <= new Date()) {
      throw new ApiError('PAYMENT_EXPIRED', 'This cash request has expired.');
    }

    this.velocity.recordSuccess(paymentId);
    const confirmed = await this.db.payments.update(paymentId, {
      status: 'SUCCESS',
      confirmedById: actor.id,
      confirmedAt: new Date(),
      paidAt: new Date(),
      stepUpVerified: true,
    });
    await this.settleBill(confirmed);
    await this.audit.record({
      action: 'payment.cash_confirmed',
      entity: 'Payment',
      entityId: paymentId,
      after: { status: 'SUCCESS', amount: confirmed.amount },
      actorId: actor.id,
    });
    this.bus.publish({
      room: tableRoom(confirmed.billId),
      event: 'payment.state',
      payload: { paymentId, status: 'SUCCESS' },
    });
    return this.toView(confirmed, null);
  }

  /**
   * Gateway webhook. Authenticates the delivery, records it in the replay store,
   * re-queries the gateway, and only then settles — all idempotently.
   */
  async handleWebhook(
    request: WebhookRequest,
  ): Promise<{ ok: true; replayed: boolean; settled: boolean }> {
    if (!this.gateway.verifySignature(request)) {
      throw new ApiError('WEBHOOK_SIGNATURE_INVALID', 'Webhook signature did not verify.');
    }

    const externalEventId = this.gateway.externalEventId(request.fields);
    const reference = this.gateway.providerReference(request.fields);
    if (!externalEventId || !reference) {
      throw new ApiError('WEBHOOK_SIGNATURE_INVALID', 'Webhook is missing its identifiers.');
    }

    const payloadHash = createHash('sha256').update(request.rawBody).digest('hex');
    const payment = await this.findByReference(reference);

    const firstDelivery = await this.db.webhookEvents.record({
      provider: this.gateway.provider,
      externalEventId,
      paymentId: payment?.id ?? null,
      payloadHash,
      receivedAt: new Date(),
    });
    if (!firstDelivery) {
      // A redelivery: acknowledged so the gateway stops retrying, but nothing is
      // applied twice.
      return { ok: true, replayed: true, settled: false };
    }

    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No payment matches that reference.');
    if (payment.status === 'SUCCESS') return { ok: true, replayed: false, settled: false };

    const transaction = await this.confirmWithGateway({
      reference,
      valId: request.fields.val_id ?? null,
    });

    const amountMatches = toPaisa(transaction.amount) === toPaisa(payment.amount);
    const currencyMatches = transaction.currency === payment.currency;

    if (!amountMatches || !currencyMatches) {
      const failed = await this.db.payments.update(payment.id, {
        status: 'FAILED',
        failureReason: amountMatches ? 'currency mismatch' : 'amount mismatch',
        gatewayAmount: transaction.amount,
        gatewayCurrency: transaction.currency,
        amountMatches,
        gatewayTransactionId: transaction.transactionId,
        gatewayPayload: transaction.raw,
      });
      await this.audit.record({
        action: 'payment.mismatch',
        entity: 'Payment',
        entityId: failed.id,
        before: { amount: payment.amount, currency: payment.currency },
        after: { amount: transaction.amount, currency: transaction.currency },
        metadata: { reference },
      });
      this.logger.warn(`payment ${payment.id} rejected: gateway reported a different amount`);
      throw new ApiError(
        amountMatches ? 'PAYMENT_CURRENCY_MISMATCH' : 'PAYMENT_AMOUNT_MISMATCH',
        'The gateway reported a different amount than the bill.',
      );
    }

    const settled = await this.applyTransaction(payment, transaction);

    const event = await this.db.webhookEvents.byEvent(this.gateway.provider, externalEventId);
    if (event) await this.db.webhookEvents.markProcessed(event.id, new Date());

    if (settled) {
      const refreshed = (await this.db.payments.byId(payment.id)) as PaymentRow;
      this.bus.publish({
        room: STAFF_ROOM,
        event: 'payment.settled',
        payload: { paymentId: payment.id, billId: payment.billId, amount: refreshed.amount },
      });
    }

    return { ok: true, replayed: false, settled };
  }

  /**
   * The redirect-return path: the guest's browser comes back from the hosted
   * checkout without an IPN having arrived yet. There is no `val_id` here, so the
   * gateway is queried by `tran_id`; settlement still depends on the gateway's own
   * answer, never on the query string.
   */
  async settleFromReturn(tranId: string): Promise<{ ok: true; settled: boolean; status: string }> {
    const payment = await this.findByReference(tranId);
    if (!payment) throw new ApiError('PAYMENT_NOT_FOUND', 'No payment matches that reference.');
    if (payment.status === 'SUCCESS') return { ok: true, settled: false, status: payment.status };

    const transaction = await this.confirmWithGateway({ reference: tranId, valId: null });
    const settled = await this.applyTransaction(payment, transaction);
    const refreshed = (await this.db.payments.byId(payment.id)) as PaymentRow;
    return { ok: true, settled, status: refreshed.status };
  }

  // ── helpers ───────────────────────────────────────────────────────────

  /** A gateway answer, or a typed refusal — never a silent "assume paid". */
  private async confirmWithGateway(lookup: { reference: string; valId: string | null }) {
    try {
      return await this.gateway.fetchTransaction(lookup);
    } catch (error) {
      if (error instanceof GatewayLookupError) {
        this.logger.warn(`gateway lookup refused: ${error.code}`);
        throw new ApiError(
          error.code === 'REFERENCE_MISMATCH' ? 'PAYMENT_REFERENCE_MISMATCH' : 'PAYMENT_NOT_FOUND',
          'The gateway could not confirm this transaction.',
        );
      }
      throw new ApiError('PAYMENT_GATEWAY_UNAVAILABLE', 'The payment gateway did not respond.');
    }
  }

  /**
   * Applies a confirmed transaction to the payment and the bill. Idempotent by
   * construction: a payment already SUCCESS is left alone, so a replay, a raced
   * webhook and a redirect-return can all arrive in any order.
   */
  private async applyTransaction(
    payment: PaymentRow,
    transaction: {
      transactionId: string;
      amount: string;
      currency: string;
      status: 'SUCCESS' | 'FAILED' | 'PENDING';
      raw: unknown;
    },
  ): Promise<boolean> {
    const current = (await this.db.payments.byId(payment.id)) as PaymentRow;
    if (current.status === 'SUCCESS') return false;

    const amountMatches = toPaisa(transaction.amount) === toPaisa(current.amount);
    const currencyMatches = transaction.currency === current.currency;

    if (!amountMatches || !currencyMatches) {
      await this.db.payments.update(current.id, {
        status: 'FAILED',
        failureReason: amountMatches ? 'currency mismatch' : 'amount mismatch',
        gatewayAmount: transaction.amount,
        gatewayCurrency: transaction.currency,
        amountMatches,
        gatewayTransactionId: transaction.transactionId,
        gatewayPayload: transaction.raw,
      });
      await this.velocity.recordFailure(current.id);
      await this.audit.record({
        action: 'payment.mismatch',
        entity: 'Payment',
        entityId: current.id,
        before: { amount: current.amount, currency: current.currency },
        after: { amount: transaction.amount, currency: transaction.currency },
      });
      this.logger.warn(`payment ${current.id} rejected: gateway reported a different amount`);
      throw new ApiError(
        amountMatches ? 'PAYMENT_CURRENCY_MISMATCH' : 'PAYMENT_AMOUNT_MISMATCH',
        'The gateway reported a different amount than the bill.',
      );
    }

    if (transaction.status !== 'SUCCESS') {
      await this.db.payments.update(current.id, {
        status: transaction.status === 'PENDING' ? 'PENDING' : 'FAILED',
        gatewayTransactionId: transaction.transactionId,
        gatewayAmount: transaction.amount,
        gatewayCurrency: transaction.currency,
        amountMatches,
        gatewayPayload: transaction.raw,
        failureReason: transaction.status === 'FAILED' ? 'gateway reported failure' : null,
      });
      if (transaction.status === 'FAILED') await this.velocity.recordFailure(current.id);
      return false;
    }

    this.velocity.recordSuccess(current.id);
    const settled = await this.db.payments.update(current.id, {
      status: 'SUCCESS',
      gatewayTransactionId: transaction.transactionId,
      gatewayAmount: transaction.amount,
      gatewayCurrency: transaction.currency,
      amountMatches,
      gatewayPayload: transaction.raw,
      paidAt: new Date(),
    });
    await this.settleBill(settled);

    await this.audit.record({
      action: 'payment.settled',
      entity: 'Payment',
      entityId: settled.id,
      after: { status: 'SUCCESS', amount: settled.amount },
      metadata: { gateway: this.gateway.provider },
    });
    return true;
  }

  private async findByReference(reference: string): Promise<PaymentRow | null> {
    return this.db.payments.byGatewayReference(reference);
  }

  /** Settlement is additive: a partial payment leaves the bill open. */
  private async settleBill(payment: PaymentRow): Promise<void> {
    const bill = await this.db.bills.byId(payment.billId);
    if (!bill) return;
    const paid = toPaisa(bill.amountPaid) + toPaisa(payment.amount);
    const fullyPaid = paid >= toPaisa(bill.total);
    await this.db.bills.update(bill.id, {
      amountPaid: fromPaisa(paid),
      status: fullyPaid ? 'PAID' : 'PARTIALLY_PAID',
      paidAt: fullyPaid ? new Date() : bill.paidAt,
    });
  }

  private async enforceFraudLimits(sessionId: string): Promise<void> {
    const since = new Date(Date.now() - FRAUD_WINDOW_MINUTES * 60_000);
    const recent = await this.db.payments.listBySession(sessionId);
    const attempts = recent.filter((row) => row.createdAt >= since).length;
    if (attempts >= FRAUD_MAX_ATTEMPTS) {
      throw new ApiError(
        'PAYMENT_LIMIT_EXCEEDED',
        'Too many payment attempts on this table. Ask a waiter for help.',
      );
    }
  }

  toView(payment: PaymentRow, redirectUrl: string | null): PaymentView {
    return {
      id: payment.id,
      billId: payment.billId,
      method: payment.method,
      status: payment.status,
      amount: payment.amount,
      currency: payment.currency,
      redirectUrl,
      expiresAt: payment.expiresAt?.toISOString() ?? null,
      splitType: payment.splitType,
      splitShareIndex: payment.splitShareIndex,
      splitShareCount: payment.splitShareCount,
    };
  }
}
