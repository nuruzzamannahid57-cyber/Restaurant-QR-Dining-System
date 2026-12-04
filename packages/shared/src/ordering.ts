/**
 * Order lifecycle (step 4).
 *
 * The happy path is linear and every transition is recorded as an
 * `OrderStatusEvent`, so the kitchen display, the guest tracker and the audit
 * trail read the same history. Cancellation is allowed from any non-terminal
 * state; nothing leaves SERVED or CANCELLED.
 */
export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'COOKING',
  'READY',
  'SERVED',
  'CANCELLED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['COOKING', 'CANCELLED'],
  COOKING: ['READY', 'CANCELLED'],
  READY: ['SERVED', 'CANCELLED'],
  SERVED: [],
  CANCELLED: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/** Statuses the kitchen display shows. */
export const KITCHEN_STATUSES: readonly OrderStatus[] = ['PLACED', 'ACCEPTED', 'COOKING', 'READY'];

export const TABLE_STATUSES = ['FREE', 'OCCUPIED', 'BOOKED', 'BILL_REQUESTED', 'PAYING'] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const SESSION_STATUSES = ['ACTIVE', 'CLOSED', 'EXPIRED'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const SESSION_ORIGINS = ['GUEST_PIN', 'STAFF_OPEN'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

export const TRAFFIC_SOURCES = ['VENUE', 'OFF_SITE'] as const;
export type TrafficSource = (typeof TRAFFIC_SOURCES)[number];

export const WAITER_CALL_REASONS = ['ASSISTANCE', 'WATER', 'CUTLERY', 'BILL', 'OTHER'] as const;
export type WaiterCallReason = (typeof WAITER_CALL_REASONS)[number];

export const WAITER_CALL_STATUSES = ['PENDING', 'ACKED', 'DONE', 'CANCELLED'] as const;
export type WaiterCallStatus = (typeof WAITER_CALL_STATUSES)[number];

/**
 * Estimated minutes for a new order: the longest prep time in the round plus the
 * backlog already queued at that item's station, capped by `maxExtra`. Kept pure
 * so the ETA can be unit-tested and recomputed as the kitchen works through the
 * queue.
 */
export function estimateMinutes(
  items: readonly { prepTimeMinutes: number; station: string }[],
  queuedByStation: Readonly<Record<string, number>>,
  options: { maxExtra?: number; minimum?: number } = {},
): number {
  const maximum = options.maxExtra ?? 60;
  const minimum = options.minimum ?? 1;
  const longest = items.reduce((max, item) => Math.max(max, item.prepTimeMinutes), 0);
  const backlog = items.reduce((max, item) => Math.max(max, queuedByStation[item.station] ?? 0), 0);
  return Math.max(minimum, Math.min(maximum, longest + backlog));
}

export { canTransition as canTransitionOrderStatus };

export const BILL_STATUSES = ['OPEN', 'REQUESTED', 'PARTIALLY_PAID', 'PAID', 'VOID'] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const PAYMENT_METHODS = ['BKASH', 'NAGAD', 'ROCKET', 'BANK', 'CARD', 'CASH'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = [
  'INITIATED',
  'PENDING',
  'SUCCESS',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const SPLIT_TYPES = ['NONE', 'ITEMS', 'EQUAL'] as const;
export type SplitType = (typeof SPLIT_TYPES)[number];
