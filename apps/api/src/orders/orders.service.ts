import { Inject, Injectable } from '@nestjs/common';
import { OrderStatus, canTransition, estimateMinutes, fromPaisa, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { MenuItemRow, OrderWithItems } from '../database/step4.types';
import { AdminActor } from '../floor/tables.service';
import { isOrderableNow, VENUE_UTC_OFFSET_MINUTES } from '../menu/availability';
import { KITCHEN_ROOM, RealtimeBus, STAFF_ROOM, tableRoom } from '../realtime/realtime.bus';
import { AdjustEtaBody, CreateOrderBody, OrderItemStatusBody, OrderStatusBody } from './orders.dto';

/** Statuses a kitchen may set; serving and cancelling belong to the floor. */
const KITCHEN_STATUSES: readonly OrderStatus[] = ['ACCEPTED', 'COOKING', 'READY'];

export interface GuestOrderView {
  readonly id: string;
  readonly orderNumber: number;
  readonly roundNumber: number;
  readonly status: OrderStatus;
  readonly placedAt: string;
  readonly estimatedMinutes: number | null;
  readonly estimatedReadyAt: string | null;
  readonly notes: string | null;
  readonly total: string;
  readonly items: {
    readonly id: string;
    readonly menuItemId: string;
    readonly nameEn: string;
    readonly nameBn: string | null;
    readonly quantity: number;
    readonly unitPrice: string;
    readonly status: OrderStatus;
    readonly spicyLabel: string | null;
    readonly specialNote: string | null;
    readonly addOns: { nameEn: string; quantity: number; unitPrice: string }[];
  }[];
}

/**
 * Orders: multi-round table ordering with a server-computed bill and a kitchen
 * queue.
 *
 * Invariants that matter:
 *  * prices, names and add-ons are snapshotted from the database at placement, so
 *    a later menu edit cannot rewrite what a guest agreed to;
 *  * availability and serving windows are re-checked here, not trusted from the
 *    phone (a cart can sit open for an hour);
 *  * the guest can only ever see orders that belong to their own session;
 *  * status changes follow one transition table and every change is an event plus
 *    an audit row, with the role that may perform it encoded in the controller.
 */
@Injectable()
export class OrdersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  // ── placement ─────────────────────────────────────────────────────────

  async place(sessionId: string, tableId: string, body: CreateOrderBody): Promise<GuestOrderView> {
    const now = new Date();
    const previous = await this.db.orders.bySession(sessionId);

    const items = [];
    for (const requested of body.items) {
      const item = await this.db.menuItems.byId(requested.menuItemId);
      if (!item || !isOrderableNow(item, now)) {
        throw new ApiError('MENU_ITEM_UNAVAILABLE', 'One of the dishes is no longer available.');
      }

      const spicy = await this.resolveSpicy(item, requested.spicyOptionId ?? null);
      const addOns = await this.resolveAddOns(item, requested.addOnIds ?? []);

      items.push({
        menuItem: item,
        quantity: requested.quantity,
        spicyOptionId: spicy?.id ?? null,
        spicyLabelSnapshot: spicy ? spicy.nameEn : null,
        specialNote: requested.specialNote ?? null,
        addOns,
      });
    }

    const queued = await this.stationBacklog();
    const prepItems = items.map((line) => ({
      prepTimeMinutes: line.menuItem.prepTimeMinutes,
      station: line.menuItem.station,
    }));
    const estimatedMinutes = estimateMinutes(prepItems, queued);
    const estimatedReadyAt = new Date(now.getTime() + estimatedMinutes * 60_000);

    const businessDate = businessDateFor(now);
    const orderNumber = await this.db.orders.nextOrderNumber(businessDate);
    const roundNumber = previous.length + 1;

    const order = await this.db.orders.create({
      orderNumber,
      businessDate,
      tableId,
      sessionId,
      roundNumber,
      notes: body.notes ?? null,
      estimatedMinutes,
      estimatedReadyAt,
      items: items.map((line) => ({
        menuItemId: line.menuItem.id,
        nameEnSnapshot: line.menuItem.nameEn,
        nameBnSnapshot: line.menuItem.nameBn,
        unitPrice: line.menuItem.price,
        quantity: line.quantity,
        spicyOptionId: line.spicyOptionId,
        spicyLabelSnapshot: line.spicyLabelSnapshot,
        specialNote: line.specialNote,
        estimatedMinutes: line.menuItem.prepTimeMinutes,
        estimatedReadyAt: new Date(now.getTime() + line.menuItem.prepTimeMinutes * 60_000),
        addOns: line.addOns.map((addOn) => ({
          addOnId: addOn.id,
          nameEnSnapshot: addOn.nameEn,
          nameBnSnapshot: addOn.nameBn,
          unitPrice: addOn.price,
          quantity: 1,
        })),
      })),
    });

    await this.db.orders.addStatusEvent({
      orderId: order.id,
      orderItemId: null,
      fromStatus: null,
      toStatus: 'PLACED',
      changedById: null,
      note: `Round ${roundNumber} placed by the guest`,
    });

    const view = this.toGuestView(order);
    this.bus.publish({ room: tableRoom(tableId), event: 'order.placed', payload: { order: view } });
    this.bus.publish({ room: KITCHEN_ROOM, event: 'order.placed', payload: { orderId: order.id } });
    this.bus.publish({ room: STAFF_ROOM, event: 'floor.updated', payload: { tableId } });

    return view;
  }

  // ── reads ─────────────────────────────────────────────────────────────

  async listForSession(sessionId: string): Promise<GuestOrderView[]> {
    const orders = await this.db.orders.bySession(sessionId);
    return orders.map((order) => this.toGuestView(order));
  }

  /** Guest lookup is scoped by session: another session's order is a 404, not a 403. */
  async getForSession(sessionId: string, orderId: string): Promise<GuestOrderView> {
    const order = await this.db.orders.byId(orderId);
    if (!order || order.sessionId !== sessionId) throw new ApiError('NOT_FOUND', 'No such order.');
    return this.toGuestView(order);
  }

  async getForStaff(orderId: string): Promise<GuestOrderView> {
    const order = await this.db.orders.byId(orderId);
    if (!order) throw new ApiError('NOT_FOUND', 'No such order.');
    return this.toGuestView(order);
  }

  async kitchenQueue(): Promise<GuestOrderView[]> {
    const orders = await this.db.orders.listKitchen(new Date());
    return orders.map((order) => this.toGuestView(order));
  }

  // ── status changes ────────────────────────────────────────────────────

  async changeStatus(
    orderId: string,
    body: OrderStatusBody,
    actor: AdminActor,
  ): Promise<GuestOrderView> {
    const order = await this.db.orders.byId(orderId);
    if (!order) throw new ApiError('NOT_FOUND', 'No such order.');

    this.assertTransitionAllowed(order.status, body.status, actor);
    if (body.status === 'CANCELLED' && !body.reason) {
      throw new ApiError('VALIDATION_FAILED', 'A cancellation needs a reason.');
    }

    const now = new Date();
    const timestamps =
      body.status === 'ACCEPTED'
        ? { acceptedAt: now }
        : body.status === 'COOKING'
          ? { cookingAt: now }
          : body.status === 'READY'
            ? { readyAt: now }
            : body.status === 'SERVED'
              ? { servedAt: now }
              : { cancelledAt: now, cancelReason: body.reason ?? null };

    await this.db.orders.update(orderId, { status: body.status, ...timestamps });
    for (const item of order.items) {
      await this.db.orders.updateItem(item.id, { status: body.status });
    }

    await this.db.orders.addStatusEvent({
      orderId,
      orderItemId: null,
      fromStatus: order.status,
      toStatus: body.status,
      changedById: actor.id,
      note: body.reason ?? null,
    });

    await this.audit.record({
      action: 'order.status_change',
      entity: 'Order',
      entityId: orderId,
      before: { status: order.status },
      after: { status: body.status },
      metadata: body.reason ? { reason: body.reason } : undefined,
      actorId: actor.id,
    });

    const updated = await this.db.orders.byId(orderId);
    const view = this.toGuestView(updated as OrderWithItems);
    this.emitStatus(order.tableId, orderId, body.status);

    return view;
  }

  async changeItemStatus(
    orderId: string,
    itemId: string,
    body: OrderItemStatusBody,
    actor: AdminActor,
  ): Promise<{ id: string; status: OrderStatus }> {
    const order = await this.db.orders.byId(orderId);
    if (!order) throw new ApiError('NOT_FOUND', 'No such order.');
    const item = order.items.find((candidate) => candidate.id === itemId);
    if (!item) throw new ApiError('NOT_FOUND', 'No such item on this order.');

    this.assertTransitionAllowed(item.status, body.status, actor);

    await this.db.orders.updateItem(itemId, { status: body.status });
    await this.db.orders.addStatusEvent({
      orderId,
      orderItemId: itemId,
      fromStatus: item.status,
      toStatus: body.status,
      changedById: actor.id,
      note: body.reason ?? null,
    });
    await this.audit.record({
      action: 'order.item_status_change',
      entity: 'OrderItem',
      entityId: itemId,
      before: { status: item.status },
      after: { status: body.status },
      actorId: actor.id,
    });

    this.emitStatus(order.tableId, orderId, body.status);
    return { id: itemId, status: body.status };
  }

  /** The kitchen may re-estimate; the guest sees the new number immediately. */
  async adjustEta(
    orderId: string,
    body: AdjustEtaBody,
    actor: AdminActor,
  ): Promise<GuestOrderView> {
    const order = await this.db.orders.byId(orderId);
    if (!order) throw new ApiError('NOT_FOUND', 'No such order.');
    if (order.status === 'SERVED' || order.status === 'CANCELLED') {
      throw new ApiError('ORDER_NOT_EDITABLE', 'This order is finished.');
    }

    const now = new Date();
    const estimatedReadyAt = new Date(now.getTime() + body.estimatedMinutes * 60_000);
    await this.db.orders.update(orderId, {
      estimatedMinutes: body.estimatedMinutes,
      estimatedReadyAt,
    });
    for (const item of order.items) {
      if (item.status === 'READY' || item.status === 'SERVED' || item.status === 'CANCELLED')
        continue;
      await this.db.orders.updateItem(item.id, {
        estimatedMinutes: body.estimatedMinutes,
        estimatedReadyAt,
      });
    }
    await this.db.orders.addStatusEvent({
      orderId,
      orderItemId: null,
      fromStatus: order.status,
      toStatus: order.status,
      changedById: actor.id,
      note: `ETA adjusted to ${body.estimatedMinutes} min${body.note ? `: ${body.note}` : ''}`,
    });
    await this.audit.record({
      action: 'order.eta_adjust',
      entity: 'Order',
      entityId: orderId,
      before: { estimatedMinutes: order.estimatedMinutes },
      after: { estimatedMinutes: body.estimatedMinutes },
      actorId: actor.id,
    });

    const updated = await this.db.orders.byId(orderId);
    const view = this.toGuestView(updated as OrderWithItems);
    this.emitStatus(order.tableId, orderId, order.status);
    return view;
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private assertTransitionAllowed(from: OrderStatus, to: OrderStatus, actor: AdminActor): void {
    if (from === to) return;
    // Role first: "the kitchen may not serve" is the more useful answer than
    // "that transition is wrong", and it does not depend on the current state.
    if (actor.role === 'KITCHEN' && !KITCHEN_STATUSES.includes(to)) {
      throw new ApiError('FORBIDDEN', 'The kitchen may only accept, cook and mark ready.');
    }
    if (!canTransition(from, to)) {
      throw new ApiError('ORDER_INVALID_TRANSITION', `An order cannot go from ${from} to ${to}.`);
    }
  }

  /** Minutes of work already queued, per station, used by the ETA estimator. */
  private async stationBacklog(): Promise<Record<string, number>> {
    const queued = await this.db.orders.listKitchen(new Date());
    const backlog: Record<string, number> = {};
    for (const order of queued) {
      for (const item of order.items) {
        if (item.status === 'READY' || item.status === 'CANCELLED') continue;
        const menuItem = await this.db.menuItems.byId(item.menuItemId);
        const station = menuItem?.station ?? 'MAIN';
        backlog[station] = (backlog[station] ?? 0) + (item.estimatedMinutes ?? 0) * item.quantity;
      }
    }
    return backlog;
  }

  private async resolveSpicy(item: MenuItemRow, spicyOptionId: string | null) {
    if (!spicyOptionId) {
      const options = await this.db.spicyOptions.byItem(item.id);
      return options.find((option) => option.isDefault) ?? null;
    }
    const options = await this.db.spicyOptions.byItem(item.id);
    const chosen = options.find((option) => option.id === spicyOptionId);
    // A spicy option from another dish is a client bug, not a permission error.
    if (!chosen)
      throw new ApiError('VALIDATION_FAILED', 'That spice level is not offered for this dish.');
    return chosen;
  }

  private async resolveAddOns(item: MenuItemRow, addOnIds: readonly string[]) {
    const allowed = await this.db.addOns.listForItem(item.id);
    const resolved = [];
    for (const id of addOnIds) {
      const addOn = allowed.find((candidate) => candidate.id === id);
      if (!addOn || !addOn.isAvailable || !addOn.isActive) {
        throw new ApiError('ADD_ON_UNAVAILABLE', 'One of the add-ons is no longer available.');
      }
      resolved.push(addOn);
    }
    return resolved;
  }

  private emitStatus(tableId: string, orderId: string, status: OrderStatus): void {
    this.bus.publish({
      room: tableRoom(tableId),
      event: 'order.status',
      payload: { orderId, status },
    });
    this.bus.publish({ room: KITCHEN_ROOM, event: 'order.status', payload: { orderId, status } });
    this.bus.publish({
      room: STAFF_ROOM,
      event: 'order.status',
      payload: { orderId, status, tableId },
    });
  }

  toGuestView(order: OrderWithItems): GuestOrderView {
    // Integer paisa throughout: 0.10 + 0.20 is 30 paisa here, and never 0.30000000000000004.
    const totalPaisa = order.items.reduce((sum, item) => {
      const addOnPaisa = item.addOns.reduce(
        (addOnSum, addOn) => addOnSum + toPaisa(addOn.unitPrice) * addOn.quantity,
        0,
      );
      return sum + (toPaisa(item.unitPrice) + addOnPaisa) * item.quantity;
    }, 0);

    return {
      id: order.id,
      orderNumber: order.orderNumber,
      roundNumber: order.roundNumber,
      status: order.status,
      placedAt: order.placedAt.toISOString(),
      estimatedMinutes: order.estimatedMinutes,
      estimatedReadyAt: order.estimatedReadyAt?.toISOString() ?? null,
      notes: order.notes,
      total: fromPaisa(totalPaisa),
      items: order.items.map((item) => ({
        id: item.id,
        menuItemId: item.menuItemId,
        nameEn: item.nameEnSnapshot,
        nameBn: item.nameBnSnapshot,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        status: item.status,
        spicyLabel: item.spicyLabelSnapshot,
        specialNote: item.specialNote,
        addOns: item.addOns.map((addOn) => ({
          nameEn: addOn.nameEnSnapshot,
          quantity: addOn.quantity,
          unitPrice: addOn.unitPrice,
        })),
      })),
    };
  }
}

/** Venue-local business date (Asia/Dhaka), stored as UTC midnight. */
export function businessDateFor(now: Date, offsetMinutes = VENUE_UTC_OFFSET_MINUTES): Date {
  const shifted = new Date(now.getTime() + offsetMinutes * 60_000);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}
