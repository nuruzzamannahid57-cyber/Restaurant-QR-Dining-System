import { StaffRole } from '@qrdining/shared';
import {
  AuditAppendData,
  AuditActorType,
  AuditLogRow,
  MfaRecoveryCodeRow,
  RefreshTokenCreateData,
  RefreshTokenRow,
  SettingsRow,
  UserCreateData,
  UserRow,
  UserUpdateData,
} from './db.types';
import {
  BillEmailCreateData,
  BillEmailRow,
  ReconciliationCreateData,
  ReconciliationRow,
  RefundCreateData,
  RefundRow,
  RefundUpdateData,
  ReviewCreateData,
  ReviewRow,
} from './billing.types';
import {
  CouponCreateData,
  CouponRow,
  GameCreateData,
  GameMoveCreateData,
  GameMoveRow,
  GamePlayerCreateData,
  GamePlayerRow,
  GameRoomCreateData,
  GameRoomRow,
  GameRow,
} from './games.types';
import type { CouponRedeemOutcome, PrizeIssueInput, PrizeIssueOutcome } from './prize.types';

export interface UserListQuery {
  role?: StaffRole;
  search?: string;
  cursorId?: string | null;
  limit: number;
}

export interface AuditListQuery {
  action?: string;
  entity?: string;
  entityId?: string;
  actorId?: string;
  actorType?: AuditActorType;
  from?: Date;
  to?: Date;
  cursorSeq?: bigint | null;
  limit: number;
}

/**
 * The persistence port.
 *
 * Services depend on this interface, never on a concrete client. Two adapters
 * implement it: `PrismaDb` (the production driver — the generated Prisma client
 * is created at image build) and `MemoryDb` (an in-process driver used by the
 * test suite and by `PERSISTENCE=memory`, which is refused in production).
 *
 * Why a port instead of injecting the Prisma client directly: the generated
 * client is a build artifact of a specific schema. Keeping it behind an
 * interface means the API typechecks, boots and is testable without generated
 * code, and the SQL surface stays deliberately small — there is nowhere to slip
 * a raw query into (ADR D-18).
 */
import type {
  BillStatus,
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  SplitType,
} from '@qrdining/shared';
import {
  AddOnRow,
  CategoryRow,
  MenuItemRow,
  OrderStatusEventRow,
  OrderItemRow,
  OrderRow,
  OrderWithItems,
  SeatingRequestRow,
  SessionRow,
  SpicyOptionRow,
  TableRow,
  UploadRow,
  WaiterCallRow,
} from './step4.types';
import type { BillRow, PaymentRow, ProcessedWebhookRow } from './billing.types';
export type BillCreateData = Omit<BillRow, 'id' | 'createdAt' | 'updatedAt'>;
export type BillUpdateData = Partial<
  Pick<
    BillRow,
    | 'status'
    | 'subtotal'
    | 'vatPercent'
    | 'vatAmount'
    | 'serviceChargePercent'
    | 'serviceChargeAmount'
    | 'discountAmount'
    | 'discountNote'
    | 'discountApprovedById'
    | 'discountSecondApproverId'
    | 'total'
    | 'amountPaid'
    | 'requestedAt'
    | 'paidAt'
    | 'closedAt'
  >
>;

export interface PaymentCreateData {
  billId: string;
  sessionId: string;
  method: PaymentMethod;
  gateway: PaymentRow['gateway'];
  status: PaymentStatus;
  amount: string;
  currency: string;
  idempotencyKey: string;
  gatewayTransactionId: string | null;
  gatewayReference: string | null;
  gatewayPayload: unknown;
  failureReason: string | null;
  splitType: SplitType;
  splitShareIndex: number | null;
  splitShareCount: number | null;
  confirmedById: string | null;
  confirmedAt: Date | null;
  paidAt: Date | null;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  stepUpVerified: boolean;
  attemptNumber: number;
  gatewayAmount: string | null;
  gatewayCurrency: string | null;
  amountMatches: boolean | null;
}

export type PaymentUpdateData = Partial<
  Omit<PaymentCreateData, 'billId' | 'sessionId' | 'idempotencyKey'>
>;

export type TableCreateData = Omit<TableRow, 'id' | 'createdAt' | 'updatedAt' | 'tokenIssuedAt'> & {
  tokenIssuedAt?: Date;
};
export type TableUpdateData = Partial<
  Pick<
    TableRow,
    | 'label'
    | 'token'
    | 'tokenIssuedAt'
    | 'tokenRevokedAt'
    | 'status'
    | 'isActive'
    | 'activationFailCount'
    | 'activationLockedUntil'
  >
>;

export type SessionCreateData = Omit<SessionRow, 'id'>;
export type SessionUpdateData = Partial<Omit<SessionRow, 'id' | 'tableId' | 'startedAt'>>;

export type SeatingRequestCreateData = Omit<SeatingRequestRow, 'id' | 'createdAt'> & {
  createdAt?: Date;
};
export type SeatingRequestUpdateData = Partial<
  Pick<SeatingRequestRow, 'status' | 'resolvedById' | 'resolvedAt' | 'sessionId' | 'expiresAt'>
>;

export type CategoryCreateData = Omit<CategoryRow, 'id' | 'sortOrder' | 'isActive'> & {
  sortOrder?: number;
  isActive?: boolean;
};
export type CategoryUpdateData = Partial<Omit<CategoryRow, 'id'>>;

export type MenuItemCreateData = Omit<
  MenuItemRow,
  'id' | 'isAvailable' | 'isActive' | 'sortOrder' | 'avgRating' | 'reviewCount'
> & {
  isAvailable?: boolean;
  isActive?: boolean;
  sortOrder?: number;
  spicyOptions?: { nameEn: string; nameBn: string; sortOrder?: number; isDefault?: boolean }[];
};
export type MenuItemUpdateData = Partial<Omit<MenuItemRow, 'id' | 'categoryId'>>;

export type AddOnCreateData = Omit<AddOnRow, 'id' | 'isAvailable' | 'isActive'> & {
  isAvailable?: boolean;
  isActive?: boolean;
};
export type AddOnUpdateData = Partial<Omit<AddOnRow, 'id'>>;

export interface OrderItemCreateData {
  menuItemId: string;
  nameEnSnapshot: string;
  nameBnSnapshot: string | null;
  unitPrice: string;
  quantity: number;
  spicyOptionId: string | null;
  spicyLabelSnapshot: string | null;
  specialNote: string | null;
  estimatedMinutes: number | null;
  estimatedReadyAt: Date | null;
  addOns: {
    addOnId: string | null;
    nameEnSnapshot: string;
    nameBnSnapshot: string | null;
    unitPrice: string;
    quantity: number;
  }[];
}

export interface OrderCreateData {
  orderNumber: number;
  businessDate: Date;
  tableId: string;
  sessionId: string;
  roundNumber: number;
  notes: string | null;
  estimatedMinutes: number | null;
  estimatedReadyAt: Date | null;
  status?: OrderStatus;
  items: OrderItemCreateData[];
}

export interface WaiterCallCreateData {
  tableId: string;
  sessionId: string;
  reason: string;
  note: string | null;
  status?: WaiterCallRow['status'];
  createdAt?: Date;
}

export interface UploadCreateData {
  purpose: UploadRow['purpose'];
  status: UploadRow['status'];
  originalName: string;
  mimeType: string;
  byteSize: number;
  storageKey: string | null;
  publicUrl: string | null;
  uploadedById: string | null;
  rejectionReason: string | null;
  scannedAt: Date | null;
}

export interface Db {
  readonly driver: 'prisma' | 'memory';

  users: {
    byId(id: string): Promise<UserRow | null>;
    byEmail(email: string): Promise<UserRow | null>;
    create(data: UserCreateData): Promise<UserRow>;
    update(id: string, data: UserUpdateData): Promise<UserRow>;
    list(query: UserListQuery): Promise<UserRow[]>;
    countActiveByRole(role: StaffRole): Promise<number>;
    count(): Promise<number>;
  };

  refreshTokens: {
    create(data: RefreshTokenCreateData): Promise<RefreshTokenRow>;
    byHash(tokenHash: string): Promise<RefreshTokenRow | null>;
    listActiveByUser(userId: string): Promise<RefreshTokenRow[]>;
    update(
      id: string,
      patch: Partial<
        Pick<RefreshTokenRow, 'revokedAt' | 'revokedReason' | 'lastUsedAt' | 'deviceLabel'>
      >,
    ): Promise<void>;
    revokeFamily(familyId: string, reason: string): Promise<number>;
    revokeAllForUser(userId: string, reason: string): Promise<number>;
    deleteExpired(before: Date): Promise<number>;
  };

  recoveryCodes: {
    listUnusedByUser(userId: string): Promise<MfaRecoveryCodeRow[]>;
    replaceAll(userId: string, codeHashes: readonly string[]): Promise<void>;
    markUsed(id: string, at: Date): Promise<void>;
    deleteAll(userId: string): Promise<void>;
  };

  settings: {
    get(): Promise<SettingsRow>;
    update(patch: Partial<Omit<SettingsRow, 'id' | 'updatedAt'>>): Promise<SettingsRow>;
  };

  // ── billing and payments (step 5) ───────────────────────────────────
  bills: {
    create(data: BillCreateData): Promise<BillRow>;
    byId(id: string): Promise<BillRow | null>;
    bySession(sessionId: string): Promise<BillRow | null>;
    listByStatus(status: BillStatus, limit: number): Promise<BillRow[]>;
    update(id: string, patch: BillUpdateData): Promise<BillRow>;
  };

  payments: {
    create(data: PaymentCreateData): Promise<PaymentRow>;
    byId(id: string): Promise<PaymentRow | null>;
    byIdempotencyKey(key: string): Promise<PaymentRow | null>;
    /** The gateway reference a payment was created with (webhook lookup). */
    byGatewayReference(reference: string): Promise<PaymentRow | null>;
    listByBill(billId: string): Promise<PaymentRow[]>;
    listBySession(sessionId: string): Promise<PaymentRow[]>;
    /** Payments that reached SUCCESS inside a window — the reconciliation input. */
    listSettledBetween(from: Date, to: Date, gateway: PaymentRow['gateway']): Promise<PaymentRow[]>;
    /** Pending payments whose window has closed, for the expiry sweeper. */
    listExpired(now: Date, limit: number): Promise<PaymentRow[]>;
    update(id: string, patch: PaymentUpdateData): Promise<PaymentRow>;
  };

  refunds: {
    create(data: RefundCreateData): Promise<RefundRow>;
    byId(id: string): Promise<RefundRow | null>;
    listByPayment(paymentId: string): Promise<RefundRow[]>;
    update(id: string, patch: RefundUpdateData): Promise<RefundRow>;
  };

  billEmails: {
    create(data: BillEmailCreateData): Promise<BillEmailRow>;
    byId(id: string): Promise<BillEmailRow | null>;
    listByBill(billId: string): Promise<BillEmailRow[]>;
    /** Sends recorded for one session since a moment; the hourly budget is counted here. */
    countBySessionSince(sessionId: string, since: Date): Promise<number>;
    countByDeviceSince(deviceKey: string, since: Date): Promise<number>;
    countSince(since: Date): Promise<number>;
    /**
     * Rows the dispatcher may send now. Claiming is what makes multi-instance safe:
     * each row is leased by a conditional update, and a row two workers race for is
     * given to exactly one of them.
     */
    claimDue(now: Date, leaseUntil: Date, limit: number): Promise<BillEmailRow[]>;
    listByStatus(status: BillEmailRow['status'], limit: number): Promise<BillEmailRow[]>;
    update(
      id: string,
      patch: Partial<Omit<BillEmailRow, 'id' | 'createdAt'>>,
    ): Promise<BillEmailRow>;
  };

  reviews: {
    create(data: ReviewCreateData): Promise<ReviewRow>;
    byId(id: string): Promise<ReviewRow | null>;
    /** Reviews written from one table session — the IDOR check. */
    bySession(sessionId: string): Promise<ReviewRow[]>;
    listByStatus(status: ReviewRow['status'], limit: number): Promise<ReviewRow[]>;
    listPublishedForMenuItem(menuItemId: string, limit: number): Promise<ReviewRow[]>;
    update(id: string, patch: Partial<Omit<ReviewRow, 'id' | 'createdAt'>>): Promise<ReviewRow>;
  };

  reconciliation: {
    forDate(
      businessDate: Date,
      provider: ReconciliationRow['provider'],
    ): Promise<ReconciliationRow | null>;
    create(data: ReconciliationCreateData): Promise<ReconciliationRow>;
    update(id: string, patch: Partial<Omit<ReconciliationRow, 'id'>>): Promise<ReconciliationRow>;
    listRecent(limit: number): Promise<ReconciliationRow[]>;
  };

  webhookEvents: {
    /** False when this (provider, event id) pair was already recorded — a replay. */
    record(data: {
      provider: PaymentRow['gateway'];
      externalEventId: string;
      paymentId: string | null;
      payloadHash: string;
      receivedAt: Date;
    }): Promise<boolean>;
    byEvent(
      provider: PaymentRow['gateway'],
      externalEventId: string,
    ): Promise<ProcessedWebhookRow | null>;
    markProcessed(id: string, at: Date): Promise<void>;
  };

  // ── floor (step 4) ──────────────────────────────────────────────────
  tables: {
    create(data: TableCreateData): Promise<TableRow>;
    byId(id: string): Promise<TableRow | null>;
    byNumber(number: number): Promise<TableRow | null>;
    byToken(token: string): Promise<TableRow | null>;
    list(): Promise<TableRow[]>;
    update(id: string, patch: TableUpdateData): Promise<TableRow>;
  };

  tableSessions: {
    create(data: SessionCreateData): Promise<SessionRow>;
    byId(id: string): Promise<SessionRow | null>;
    /** The single ACTIVE session of a table, if any. */
    activeByTable(tableId: string): Promise<SessionRow | null>;
    byClientTokenHash(hash: string): Promise<SessionRow | null>;
    update(id: string, patch: SessionUpdateData): Promise<SessionRow>;
    listActive(now: Date): Promise<SessionRow[]>;
  };

  seatingRequests: {
    create(data: SeatingRequestCreateData): Promise<SeatingRequestRow>;
    byId(id: string): Promise<SeatingRequestRow | null>;
    listPending(now: Date, limit: number): Promise<SeatingRequestRow[]>;
    listByTable(tableId: string): Promise<SeatingRequestRow[]>;
    update(id: string, patch: SeatingRequestUpdateData): Promise<SeatingRequestRow>;
  };

  // ── menu (step 4) ───────────────────────────────────────────────────
  categories: {
    create(data: CategoryCreateData): Promise<CategoryRow>;
    byId(id: string): Promise<CategoryRow | null>;
    list(): Promise<CategoryRow[]>;
    update(id: string, patch: CategoryUpdateData): Promise<CategoryRow>;
  };

  menuItems: {
    create(data: MenuItemCreateData): Promise<MenuItemRow>;
    byId(id: string): Promise<MenuItemRow | null>;
    list(query?: { categoryId?: string; activeOnly?: boolean }): Promise<MenuItemRow[]>;
    update(id: string, patch: MenuItemUpdateData): Promise<MenuItemRow>;
  };

  spicyOptions: {
    create(data: Omit<SpicyOptionRow, 'id'>): Promise<SpicyOptionRow>;
    byItem(menuItemId: string): Promise<SpicyOptionRow[]>;
  };

  addOns: {
    create(data: AddOnCreateData): Promise<AddOnRow>;
    byId(id: string): Promise<AddOnRow | null>;
    list(): Promise<AddOnRow[]>;
    update(id: string, patch: AddOnUpdateData): Promise<AddOnRow>;
    linkToItem(menuItemId: string, addOnId: string): Promise<void>;
    listForItem(menuItemId: string): Promise<AddOnRow[]>;
  };

  // ── ordering (step 4) ───────────────────────────────────────────────
  orders: {
    create(data: OrderCreateData): Promise<OrderWithItems>;
    byId(id: string): Promise<OrderWithItems | null>;
    bySession(sessionId: string): Promise<OrderWithItems[]>;
    nextOrderNumber(businessDate: Date): Promise<number>;
    update(
      id: string,
      patch: Partial<
        Pick<
          OrderRow,
          | 'status'
          | 'acceptedAt'
          | 'cookingAt'
          | 'readyAt'
          | 'servedAt'
          | 'cancelledAt'
          | 'cancelReason'
          | 'estimatedMinutes'
          | 'estimatedReadyAt'
        >
      >,
    ): Promise<OrderRow>;
    updateItem(
      id: string,
      patch: Partial<Pick<OrderItemRow, 'status' | 'estimatedMinutes' | 'estimatedReadyAt'>>,
    ): Promise<OrderItemRow>;
    addStatusEvent(
      data: Omit<OrderStatusEventRow, 'id' | 'createdAt'> & { createdAt?: Date },
    ): Promise<OrderStatusEventRow>;
    listStatusEvents(orderId: string): Promise<OrderStatusEventRow[]>;
    listKitchen(now: Date): Promise<OrderWithItems[]>;
  };

  waiterCalls: {
    create(data: WaiterCallCreateData): Promise<WaiterCallRow>;
    byId(id: string): Promise<WaiterCallRow | null>;
    list(
      filter: { status?: WaiterCallRow['status']; sessionId?: string },
      limit: number,
    ): Promise<WaiterCallRow[]>;
    recentCountForSession(sessionId: string, since: Date): Promise<number>;
    update(
      id: string,
      patch: Partial<
        Pick<WaiterCallRow, 'status' | 'ackedById' | 'ackedAt' | 'doneById' | 'doneAt'>
      >,
    ): Promise<WaiterCallRow>;
  };

  uploads: {
    create(data: UploadCreateData): Promise<UploadRow>;
    byId(id: string): Promise<UploadRow | null>;
    /** Delivery looks the file up by its storage key, which is what the URL carries. */
    byStorageKey(storageKey: string): Promise<UploadRow | null>;
    update(id: string, patch: Partial<Omit<UploadRow, 'id' | 'createdAt'>>): Promise<UploadRow>;
  };

  // ── games (step 6) ──────────────────────────────────────────────────
  games: {
    list(): Promise<GameRow[]>;
    byCode(code: string): Promise<GameRow | null>;
    create(data: GameCreateData): Promise<GameRow>;
    update(id: string, patch: Partial<Omit<GameRow, 'id' | 'code'>>): Promise<GameRow>;
  };

  gameRooms: {
    create(data: GameRoomCreateData): Promise<GameRoomRow>;
    byCode(code: string): Promise<GameRoomRow | null>;
    byId(id: string): Promise<GameRoomRow | null>;
    /** OPEN + IN_PROGRESS rooms a table is hosting, for the per-table cap. */
    countActiveByTable(tableId: string): Promise<number>;
    listByTable(tableId: string, limit: number): Promise<GameRoomRow[]>;
    update(id: string, patch: Partial<Omit<GameRoomRow, 'id' | 'createdAt'>>): Promise<GameRoomRow>;
    /** Rooms nobody has touched since `before`, so they can be swept closed. */
    listStale(before: Date, limit: number): Promise<GameRoomRow[]>;
    listFinishedBetween(from: Date, to: Date): Promise<GameRoomRow[]>;
  };

  gamePlayers: {
    create(data: GamePlayerCreateData): Promise<GamePlayerRow>;
    byRoomAndTable(roomId: string, tableId: string): Promise<GamePlayerRow | null>;
    listByRoom(roomId: string): Promise<GamePlayerRow[]>;
    listByRooms(roomIds: readonly string[]): Promise<GamePlayerRow[]>;
    update(
      id: string,
      patch: Partial<Omit<GamePlayerRow, 'id' | 'roomId' | 'tableId'>>,
    ): Promise<GamePlayerRow>;
  };

  gameMoves: {
    create(data: GameMoveCreateData): Promise<GameMoveRow>;
    listByRoom(roomId: string): Promise<GameMoveRow[]>;
    countByRoom(roomId: string): Promise<number>;
  };

  coupons: {
    create(data: CouponCreateData): Promise<CouponRow>;
    byCode(code: string): Promise<CouponRow | null>;
    listByTable(tableId: string): Promise<CouponRow[]>;
    countIssuedToTableSince(tableId: string, since: Date): Promise<number>;
    /**
     * Issue a room's prize as one serialised unit of work.
     *
     * Every rule that must hold under concurrency lives here rather than in the
     * service: a second payout for the same room is a `DUPLICATE`, and the day's
     * budget is measured and consumed inside the same critical section, so two
     * finished rooms can never spend the last coupon twice (D-44).
     */
    issuePrize(input: PrizeIssueInput): Promise<PrizeIssueOutcome>;
    /** Redeem a coupon against an OPEN bill of its own session, exactly once. */
    redeemOnBill(input: {
      code: string;
      billId: string;
      sessionId: string;
      now: Date;
    }): Promise<CouponRedeemOutcome>;
    /** Void the coupon a refunded bill consumed; it is never reusable afterwards. */
    reverseForBill(billId: string, now: Date): Promise<CouponRow | null>;
    /** Prizes issued in a window — the admin budget meter. */
    issuedBetween(from: Date, to: Date): Promise<{ count: number; paisa: number }>;
  };

  // ── analytics (step 6) ──────────────────────────────────────────────
  analytics: {
    /** Orders created inside the window, with their items — the order/revenue source. */
    ordersBetween(from: Date, to: Date): Promise<OrderWithItems[]>;
    /** Payments that reached SUCCESS inside the window, any gateway. */
    paymentsSettledBetween(from: Date, to: Date): Promise<PaymentRow[]>;
    /** Refunds that finished processing inside the window, so revenue can be netted. */
    refundsProcessedBetween(from: Date, to: Date): Promise<RefundRow[]>;
    sessionsBetween(from: Date, to: Date): Promise<SessionRow[]>;
    reviewsBetween(from: Date, to: Date): Promise<ReviewRow[]>;
  };

  audit: {
    lastHash(): Promise<string | null>;
    append(data: AuditAppendData): Promise<AuditLogRow>;
    list(query: AuditListQuery): Promise<AuditLogRow[]>;
    /** Ascending page used by the chain verifier. */
    pageAscending(afterSeq: bigint | null, limit: number): Promise<AuditLogRow[]>;
    count(): Promise<number>;
  };

  lifecycle: {
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    ping(): Promise<boolean>;
  };
}
