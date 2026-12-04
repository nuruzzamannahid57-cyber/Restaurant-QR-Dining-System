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
import type { OrderStatus } from '@qrdining/shared';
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
    update(id: string, patch: Partial<Omit<UploadRow, 'id' | 'createdAt'>>): Promise<UploadRow>;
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
