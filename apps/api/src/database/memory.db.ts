import { randomUUID } from 'node:crypto';
import { StaffRole } from '@qrdining/shared';
import { defaultSettings } from '../settings/defaults';
import { DatabaseConflict, DatabaseNotFound } from './errors';
import {
  BillCreateData,
  BillUpdateData,
  PaymentCreateData,
  PaymentUpdateData,
  AddOnCreateData,
  AddOnUpdateData,
  AuditListQuery,
  CategoryCreateData,
  CategoryUpdateData,
  Db,
  MenuItemCreateData,
  MenuItemUpdateData,
  OrderCreateData,
  SeatingRequestCreateData,
  SeatingRequestUpdateData,
  SessionCreateData,
  SessionUpdateData,
  TableCreateData,
  TableUpdateData,
  UploadCreateData,
  UserListQuery,
  WaiterCallCreateData,
} from './db.port';
import type { BillRow, PaymentRow, ProcessedWebhookRow } from './billing.types';
import type { CouponRedeemOutcome, PrizeIssueInput, PrizeIssueOutcome } from './prize.types';
import { couponDiscountPaisa, isCouponValidAt, meetsMinimumBill } from '../prizes/prize-math';
import { computeBill } from '../billing/bill.math';
import { businessDayRange } from '../common/business-time';
import { fromPaisa, toPaisa } from '@qrdining/shared';
import { newCouponCode } from './coupon-code';
import {
  AddOnRow,
  CategoryRow,
  MenuItemRow,
  OrderItemAddOnRow,
  OrderItemRow,
  OrderRow,
  OrderStatusEventRow,
  OrderWithItems,
  SeatingRequestRow,
  SessionRow,
  SpicyOptionRow,
  TableRow,
  UploadRow,
  WaiterCallRow,
} from './step4.types';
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
import {
  AuditAppendData,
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

export interface MemoryDbSeed {
  users?: readonly UserRow[];
  settings?: Partial<SettingsRow>;
}

/**
 * In-process implementation of the `Db` port.
 *
 * This is a *test* driver: it exists so the auth, RBAC, audit and rate-limit
 * suites can run the real Nest application, real guards and real services with
 * no database. It is refused when `NODE_ENV=production` (see env.schema.ts) so it
 * can never quietly become the production store.
 *
 * It models the constraints that matter to the tests: unique email, cascade-free
 * deletes, and append-only audit rows.
 */
export class MemoryDb implements Db {
  readonly driver = 'memory' as const;

  private readonly userRows = new Map<string, UserRow>();
  private readonly refreshTokenRows = new Map<string, RefreshTokenRow>();
  private readonly recoveryCodeRows = new Map<string, MfaRecoveryCodeRow>();
  private readonly auditRows: AuditLogRow[] = [];
  private readonly tableRows = new Map<string, TableRow>();
  private readonly sessionRows = new Map<string, SessionRow>();
  private readonly seatingRequestRows = new Map<string, SeatingRequestRow>();
  private readonly categoryRows = new Map<string, CategoryRow>();
  private readonly menuItemRows = new Map<string, MenuItemRow>();
  private readonly spicyOptionRows = new Map<string, SpicyOptionRow>();
  private readonly addOnRows = new Map<string, AddOnRow>();
  private readonly menuItemAddOnLinks: { menuItemId: string; addOnId: string }[] = [];
  private readonly refundRows = new Map<string, RefundRow>();
  private readonly billEmailRows = new Map<string, BillEmailRow>();
  private readonly reviewRows = new Map<string, ReviewRow>();
  private readonly reconciliationRows = new Map<string, ReconciliationRow>();
  private readonly orderRows = new Map<string, OrderRow>();
  private readonly orderItemRows = new Map<string, OrderItemRow>();
  private readonly orderItemAddOnRows = new Map<string, OrderItemAddOnRow>();
  private readonly orderStatusEvents: OrderStatusEventRow[] = [];
  private readonly waiterCallRows = new Map<string, WaiterCallRow>();
  private readonly uploadRows = new Map<string, UploadRow>();
  private readonly billRows = new Map<string, BillRow>();
  private readonly paymentRows = new Map<string, PaymentRow>();
  private readonly gameRows = new Map<string, GameRow>();
  private readonly gameRoomRows = new Map<string, GameRoomRow>();
  private readonly gamePlayerRows = new Map<string, GamePlayerRow>();
  private readonly gameMoveRows = new Map<string, GameMoveRow>();
  private readonly couponRows = new Map<string, CouponRow>();
  /** Tail of the serialised prize queue (see `withPrizeLock`). */
  private prizeQueue: Promise<unknown> = Promise.resolve();
  private readonly webhookRows: ProcessedWebhookRow[] = [];
  private settingsRow: SettingsRow;
  private auditSeq = 0n;

  constructor(seed: MemoryDbSeed = {}) {
    for (const user of seed.users ?? []) {
      this.userRows.set(user.id, { ...user });
    }
    this.settingsRow = defaultSettings(seed.settings);
  }

  readonly usersApi = {
    byId: async (id: string): Promise<UserRow | null> => clone(this.userRows.get(id)),
    byEmail: async (email: string): Promise<UserRow | null> => {
      const wanted = email.trim().toLowerCase();
      for (const user of this.userRows.values()) {
        if (user.email.toLowerCase() === wanted) return clone(user);
      }
      return null;
    },
    create: async (data: UserCreateData): Promise<UserRow> => {
      const existing = await this.usersApi.byEmail(data.email);
      if (existing) throw new DatabaseConflict('email already exists');
      const now = new Date();
      const row: UserRow = { ...data, id: randomUUID(), createdAt: now, updatedAt: now };
      this.userRows.set(row.id, row);
      return clone(row);
    },
    update: async (id: string, data: UserUpdateData): Promise<UserRow> => {
      const current = this.userRows.get(id);
      if (!current) throw new DatabaseNotFound('user not found');
      if (data.email) {
        const other = await this.usersApi.byEmail(data.email);
        if (other && other.id !== id) throw new DatabaseConflict('email already exists');
      }
      const next: UserRow = { ...current, ...data, updatedAt: new Date() };
      this.userRows.set(id, next);
      return clone(next);
    },
    list: async (query: UserListQuery): Promise<UserRow[]> => {
      let rows = [...this.userRows.values()];
      if (query.role) rows = rows.filter((row) => row.role === query.role);
      if (query.search) {
        const needle = query.search.toLowerCase();
        rows = rows.filter(
          (row) =>
            row.email.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle),
        );
      }
      rows.sort(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
      if (query.cursorId) {
        const index = rows.findIndex((row) => row.id === query.cursorId);
        rows = index === -1 ? [] : rows.slice(index + 1);
      }
      return rows.slice(0, query.limit).map(clone);
    },
    countActiveByRole: async (role: StaffRole): Promise<number> =>
      [...this.userRows.values()].filter((row) => row.role === role && row.isActive).length,
    count: async (): Promise<number> => this.userRows.size,
  };

  readonly refreshTokensApi = {
    create: async (data: RefreshTokenCreateData): Promise<RefreshTokenRow> => {
      const row: RefreshTokenRow = { ...data, id: randomUUID(), createdAt: new Date() };
      this.refreshTokenRows.set(row.id, row);
      return clone(row);
    },
    byHash: async (tokenHash: string): Promise<RefreshTokenRow | null> => {
      for (const row of this.refreshTokenRows.values()) {
        if (row.tokenHash === tokenHash) return clone(row);
      }
      return null;
    },
    listActiveByUser: async (userId: string): Promise<RefreshTokenRow[]> =>
      [...this.refreshTokenRows.values()]
        .filter((row) => row.userId === userId && row.revokedAt === null)
        .map(clone),
    update: async (
      id: string,
      patch: Partial<
        Pick<RefreshTokenRow, 'revokedAt' | 'revokedReason' | 'lastUsedAt' | 'deviceLabel'>
      >,
    ): Promise<void> => {
      const row = this.refreshTokenRows.get(id);
      if (row) Object.assign(row, patch);
    },
    revokeFamily: async (familyId: string, reason: string): Promise<number> => {
      let count = 0;
      for (const row of this.refreshTokenRows.values()) {
        if (row.familyId === familyId && row.revokedAt === null) {
          row.revokedAt = new Date();
          row.revokedReason = reason;
          count += 1;
        }
      }
      return count;
    },
    revokeAllForUser: async (userId: string, reason: string): Promise<number> => {
      let count = 0;
      for (const row of this.refreshTokenRows.values()) {
        if (row.userId === userId && row.revokedAt === null) {
          row.revokedAt = new Date();
          row.revokedReason = reason;
          count += 1;
        }
      }
      return count;
    },
    deleteExpired: async (before: Date): Promise<number> => {
      let count = 0;
      for (const [id, row] of this.refreshTokenRows) {
        if (row.expiresAt < before) {
          this.refreshTokenRows.delete(id);
          count += 1;
        }
      }
      return count;
    },
  };

  readonly recoveryCodesApi = {
    listUnusedByUser: async (userId: string): Promise<MfaRecoveryCodeRow[]> =>
      [...this.recoveryCodeRows.values()]
        .filter((row) => row.userId === userId && row.usedAt === null)
        .map(clone),
    replaceAll: async (userId: string, codeHashes: readonly string[]): Promise<void> => {
      for (const [id, row] of this.recoveryCodeRows) {
        if (row.userId === userId) this.recoveryCodeRows.delete(id);
      }
      const now = new Date();
      for (const codeHash of codeHashes) {
        const row: MfaRecoveryCodeRow = {
          id: randomUUID(),
          userId,
          codeHash,
          usedAt: null,
          createdAt: now,
        };
        this.recoveryCodeRows.set(row.id, row);
      }
    },
    markUsed: async (id: string, at: Date): Promise<void> => {
      const row = this.recoveryCodeRows.get(id);
      if (row) row.usedAt = at;
    },
    deleteAll: async (userId: string): Promise<void> => {
      for (const [id, row] of this.recoveryCodeRows) {
        if (row.userId === userId) this.recoveryCodeRows.delete(id);
      }
    },
  };

  readonly settingsApi = {
    get: async (): Promise<SettingsRow> => ({ ...this.settingsRow }),
    update: async (patch: Partial<Omit<SettingsRow, 'id' | 'updatedAt'>>): Promise<SettingsRow> => {
      this.settingsRow = { ...this.settingsRow, ...patch, updatedAt: new Date() };
      return { ...this.settingsRow };
    },
  };

  readonly auditApi = {
    lastHash: async (): Promise<string | null> =>
      this.auditRows.length > 0
        ? (this.auditRows[this.auditRows.length - 1] as AuditLogRow).hash
        : null,
    append: async (data: AuditAppendData): Promise<AuditLogRow> => {
      this.auditSeq += 1n;
      const row: AuditLogRow = { ...data, id: randomUUID(), seq: this.auditSeq };
      this.auditRows.push(row);
      return clone(row);
    },
    list: async (query: AuditListQuery): Promise<AuditLogRow[]> => {
      let rows = [...this.auditRows].reverse();
      if (query.action) rows = rows.filter((row) => row.action === query.action);
      if (query.entity) rows = rows.filter((row) => row.entity === query.entity);
      if (query.entityId) rows = rows.filter((row) => row.entityId === query.entityId);
      if (query.actorId) rows = rows.filter((row) => row.userId === query.actorId);
      if (query.actorType) rows = rows.filter((row) => row.actorType === query.actorType);
      if (query.from) rows = rows.filter((row) => row.createdAt >= (query.from as Date));
      if (query.to) rows = rows.filter((row) => row.createdAt <= (query.to as Date));
      if (query.cursorSeq !== null && query.cursorSeq !== undefined) {
        rows = rows.filter((row) => row.seq < (query.cursorSeq as bigint));
      }
      return rows.slice(0, query.limit).map(clone);
    },
    pageAscending: async (afterSeq: bigint | null, limit: number): Promise<AuditLogRow[]> =>
      this.auditRows
        .filter((row) => afterSeq === null || row.seq > afterSeq)
        .slice(0, limit)
        .map(clone),
    count: async (): Promise<number> => this.auditRows.length,
  };

  // ── floor ───────────────────────────────────────────────────────────

  readonly tablesApi = {
    create: async (data: TableCreateData): Promise<TableRow> => {
      for (const row of this.tableRows.values()) {
        if (row.number === data.number) throw new DatabaseConflict('tables_number_key');
      }
      const now = new Date();
      const row: TableRow = {
        ...data,
        id: randomUUID(),
        tokenIssuedAt: data.tokenIssuedAt ?? now,
        createdAt: now,
        updatedAt: now,
      };
      this.tableRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<TableRow | null> => clone(this.tableRows.get(id)),
    byNumber: async (number: number): Promise<TableRow | null> => {
      for (const row of this.tableRows.values()) if (row.number === number) return clone(row);
      return null;
    },
    byToken: async (token: string): Promise<TableRow | null> => {
      for (const row of this.tableRows.values()) if (row.token === token) return clone(row);
      return null;
    },
    list: async (): Promise<TableRow[]> =>
      [...this.tableRows.values()].sort((a, b) => a.number - b.number).map(clone),
    update: async (id: string, patch: TableUpdateData): Promise<TableRow> => {
      const row = this.tableRows.get(id);
      if (!row) throw new DatabaseNotFound('Table');
      Object.assign(row, patch, { updatedAt: new Date() });
      return clone(row);
    },
  };

  readonly tableSessionsApi = {
    create: async (data: SessionCreateData): Promise<SessionRow> => {
      const row: SessionRow = { ...data, id: randomUUID() };
      this.sessionRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<SessionRow | null> => clone(this.sessionRows.get(id)),
    activeByTable: async (tableId: string): Promise<SessionRow | null> => {
      for (const row of this.sessionRows.values()) {
        if (row.tableId === tableId && row.status === 'ACTIVE') return clone(row);
      }
      return null;
    },
    byClientTokenHash: async (hash: string): Promise<SessionRow | null> => {
      for (const row of this.sessionRows.values()) {
        if (row.clientTokenHash === hash) return clone(row);
      }
      return null;
    },
    update: async (id: string, patch: SessionUpdateData): Promise<SessionRow> => {
      const row = this.sessionRows.get(id);
      if (!row) throw new DatabaseNotFound('Session');
      Object.assign(row, patch);
      return clone(row);
    },
    listActive: async (now: Date): Promise<SessionRow[]> =>
      [...this.sessionRows.values()]
        .filter((row) => row.status === 'ACTIVE' && row.expiresAt.getTime() > now.getTime())
        .map(clone),
  };

  readonly seatingRequestsApi = {
    create: async (data: SeatingRequestCreateData): Promise<SeatingRequestRow> => {
      const row: SeatingRequestRow = {
        ...data,
        id: randomUUID(),
        createdAt: data.createdAt ?? new Date(),
      };
      this.seatingRequestRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<SeatingRequestRow | null> =>
      clone(this.seatingRequestRows.get(id)),
    listPending: async (now: Date, limit: number): Promise<SeatingRequestRow[]> =>
      [...this.seatingRequestRows.values()]
        .filter((row) => row.status === 'PENDING' && row.expiresAt.getTime() > now.getTime())
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    listByTable: async (tableId: string): Promise<SeatingRequestRow[]> =>
      [...this.seatingRequestRows.values()]
        .filter((row) => row.tableId === tableId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map(clone),
    update: async (id: string, patch: SeatingRequestUpdateData): Promise<SeatingRequestRow> => {
      const row = this.seatingRequestRows.get(id);
      if (!row) throw new DatabaseNotFound('SeatingRequest');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  // ── menu ────────────────────────────────────────────────────────────

  readonly categoriesApi = {
    create: async (data: CategoryCreateData): Promise<CategoryRow> => {
      const row: CategoryRow = {
        id: randomUUID(),
        sortOrder: data.sortOrder ?? 0,
        isActive: data.isActive ?? true,
        ...data,
      };
      this.categoryRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<CategoryRow | null> => clone(this.categoryRows.get(id)),
    list: async (): Promise<CategoryRow[]> =>
      [...this.categoryRows.values()].sort((a, b) => a.sortOrder - b.sortOrder).map(clone),
    update: async (id: string, patch: CategoryUpdateData): Promise<CategoryRow> => {
      const row = this.categoryRows.get(id);
      if (!row) throw new DatabaseNotFound('Category');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly menuItemsApi = {
    create: async (data: MenuItemCreateData): Promise<MenuItemRow> => {
      const { spicyOptions, ...rest } = data;
      const row: MenuItemRow = {
        id: randomUUID(),
        isAvailable: true,
        isActive: true,
        sortOrder: 0,
        avgRating: '0.00',
        reviewCount: 0,
        ...rest,
      };
      this.menuItemRows.set(row.id, row);
      for (const option of spicyOptions ?? []) {
        this.spicyOptionRows.set(randomUUID(), {
          id: randomUUID(),
          menuItemId: row.id,
          nameEn: option.nameEn,
          nameBn: option.nameBn,
          sortOrder: option.sortOrder ?? 0,
          isDefault: option.isDefault ?? false,
        });
      }
      return clone(row);
    },
    byId: async (id: string): Promise<MenuItemRow | null> => clone(this.menuItemRows.get(id)),
    list: async (query?: { categoryId?: string; activeOnly?: boolean }): Promise<MenuItemRow[]> =>
      [...this.menuItemRows.values()]
        .filter((row) => (query?.categoryId ? row.categoryId === query.categoryId : true))
        .filter((row) => (query?.activeOnly ? row.isActive : true))
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(clone),
    update: async (id: string, patch: MenuItemUpdateData): Promise<MenuItemRow> => {
      const row = this.menuItemRows.get(id);
      if (!row) throw new DatabaseNotFound('MenuItem');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly spicyOptionsApi = {
    create: async (data: Omit<SpicyOptionRow, 'id'>): Promise<SpicyOptionRow> => {
      const row: SpicyOptionRow = { ...data, id: randomUUID() };
      this.spicyOptionRows.set(row.id, row);
      return clone(row);
    },
    byItem: async (menuItemId: string): Promise<SpicyOptionRow[]> =>
      [...this.spicyOptionRows.values()]
        .filter((row) => row.menuItemId === menuItemId)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map(clone),
  };

  readonly addOnsApi = {
    create: async (data: AddOnCreateData): Promise<AddOnRow> => {
      const row: AddOnRow = {
        id: randomUUID(),
        isAvailable: true,
        isActive: true,
        ...data,
      };
      this.addOnRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<AddOnRow | null> => clone(this.addOnRows.get(id)),
    list: async (): Promise<AddOnRow[]> => [...this.addOnRows.values()].map(clone),
    update: async (id: string, patch: AddOnUpdateData): Promise<AddOnRow> => {
      const row = this.addOnRows.get(id);
      if (!row) throw new DatabaseNotFound('AddOn');
      Object.assign(row, patch);
      return clone(row);
    },
    linkToItem: async (menuItemId: string, addOnId: string): Promise<void> => {
      const exists = this.menuItemAddOnLinks.some(
        (link) => link.menuItemId === menuItemId && link.addOnId === addOnId,
      );
      if (!exists) this.menuItemAddOnLinks.push({ menuItemId, addOnId });
    },
    listForItem: async (menuItemId: string): Promise<AddOnRow[]> => {
      const ids = this.menuItemAddOnLinks
        .filter((link) => link.menuItemId === menuItemId)
        .map((link) => link.addOnId);
      return ids
        .map((id) => this.addOnRows.get(id))
        .filter((row): row is AddOnRow => row !== undefined)
        .map(clone);
    },
  };

  // ── ordering ────────────────────────────────────────────────────────

  readonly ordersApi = {
    create: async (data: OrderCreateData): Promise<OrderWithItems> => {
      const now = new Date();
      const order: OrderRow = {
        id: randomUUID(),
        orderNumber: data.orderNumber,
        businessDate: data.businessDate,
        tableId: data.tableId,
        sessionId: data.sessionId,
        roundNumber: data.roundNumber,
        status: data.status ?? 'PLACED',
        notes: data.notes,
        estimatedMinutes: data.estimatedMinutes,
        estimatedReadyAt: data.estimatedReadyAt,
        placedAt: now,
        acceptedAt: null,
        cookingAt: null,
        readyAt: null,
        servedAt: null,
        cancelledAt: null,
        cancelReason: null,
      };
      this.orderRows.set(order.id, order);

      const items = data.items.map((item) => {
        const row: OrderItemRow = {
          id: randomUUID(),
          orderId: order.id,
          menuItemId: item.menuItemId,
          nameEnSnapshot: item.nameEnSnapshot,
          nameBnSnapshot: item.nameBnSnapshot,
          unitPrice: item.unitPrice,
          quantity: item.quantity,
          spicyOptionId: item.spicyOptionId,
          spicyLabelSnapshot: item.spicyLabelSnapshot,
          specialNote: item.specialNote,
          status: 'PLACED',
          estimatedMinutes: item.estimatedMinutes,
          estimatedReadyAt: item.estimatedReadyAt,
        };
        this.orderItemRows.set(row.id, row);
        const addOns = item.addOns.map((addOn) => {
          const link: OrderItemAddOnRow = {
            id: randomUUID(),
            orderItemId: row.id,
            addOnId: addOn.addOnId,
            nameEnSnapshot: addOn.nameEnSnapshot,
            nameBnSnapshot: addOn.nameBnSnapshot,
            unitPrice: addOn.unitPrice,
            quantity: addOn.quantity,
          };
          this.orderItemAddOnRows.set(link.id, link);
          return link;
        });
        return { ...row, addOns };
      });

      return clone({ ...order, items });
    },

    byId: async (id: string): Promise<OrderWithItems | null> => {
      const order = this.orderRows.get(id);
      return order ? clone(this.withItems(order)) : null;
    },

    bySession: async (sessionId: string): Promise<OrderWithItems[]> =>
      [...this.orderRows.values()]
        .filter((order) => order.sessionId === sessionId)
        .sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime())
        .map((order) => clone(this.withItems(order))),

    nextOrderNumber: async (businessDate: Date): Promise<number> => {
      const sameDay = [...this.orderRows.values()].filter(
        (order) => order.businessDate.getTime() === businessDate.getTime(),
      );
      return sameDay.reduce((max, order) => Math.max(max, order.orderNumber), 0) + 1;
    },

    update: async (id: string, patch: Parameters<Db['orders']['update']>[1]): Promise<OrderRow> => {
      const order = this.orderRows.get(id);
      if (!order) throw new DatabaseNotFound('Order');
      Object.assign(order, patch);
      return clone(order);
    },

    updateItem: async (
      id: string,
      patch: Parameters<Db['orders']['updateItem']>[1],
    ): Promise<OrderItemRow> => {
      const item = this.orderItemRows.get(id);
      if (!item) throw new DatabaseNotFound('OrderItem');
      Object.assign(item, patch);
      return clone(item);
    },

    addStatusEvent: async (
      data: Parameters<Db['orders']['addStatusEvent']>[0],
    ): Promise<OrderStatusEventRow> => {
      const row: OrderStatusEventRow = {
        ...data,
        id: randomUUID(),
        createdAt: data.createdAt ?? new Date(),
      };
      this.orderStatusEvents.push(row);
      return clone(row);
    },

    listStatusEvents: async (orderId: string): Promise<OrderStatusEventRow[]> =>
      this.orderStatusEvents
        .filter((event) => event.orderId === orderId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone),

    listKitchen: async (now: Date): Promise<OrderWithItems[]> =>
      [...this.orderRows.values()]
        .filter((order) => ['PLACED', 'ACCEPTED', 'COOKING', 'READY'].includes(order.status))
        .filter((order) => order.placedAt.getTime() <= now.getTime())
        .sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime())
        .map((order) => clone(this.withItems(order))),
  };

  private withItems(order: OrderRow): OrderWithItems {
    // Insertion order, matching what PostgreSQL returns for the nested read: the
    // guest's own ordering must not change between placing and re-reading an order.
    const items = [...this.orderItemRows.values()]
      .filter((item) => item.orderId === order.id)
      .map((item) => ({
        ...item,
        addOns: [...this.orderItemAddOnRows.values()].filter(
          (addOn) => addOn.orderItemId === item.id,
        ),
      }));
    return { ...order, items };
  }

  readonly waiterCallsApi = {
    create: async (data: WaiterCallCreateData): Promise<WaiterCallRow> => {
      const row: WaiterCallRow = {
        id: randomUUID(),
        tableId: data.tableId,
        sessionId: data.sessionId,
        reason: data.reason,
        note: data.note,
        status: data.status ?? 'PENDING',
        ackedById: null,
        ackedAt: null,
        doneById: null,
        doneAt: null,
        createdAt: data.createdAt ?? new Date(),
      };
      this.waiterCallRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<WaiterCallRow | null> => clone(this.waiterCallRows.get(id)),
    list: async (
      filter: { status?: WaiterCallRow['status']; sessionId?: string },
      limit: number,
    ): Promise<WaiterCallRow[]> =>
      [...this.waiterCallRows.values()]
        .filter((row) => (filter.status ? row.status === filter.status : true))
        .filter((row) => (filter.sessionId ? row.sessionId === filter.sessionId : true))
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    recentCountForSession: async (sessionId: string, since: Date): Promise<number> =>
      [...this.waiterCallRows.values()].filter(
        (row) => row.sessionId === sessionId && row.createdAt.getTime() >= since.getTime(),
      ).length,
    update: async (
      id: string,
      patch: Parameters<Db['waiterCalls']['update']>[1],
    ): Promise<WaiterCallRow> => {
      const row = this.waiterCallRows.get(id);
      if (!row) throw new DatabaseNotFound('WaiterCall');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly uploadsApi = {
    create: async (data: UploadCreateData): Promise<UploadRow> => {
      const row: UploadRow = { ...data, id: randomUUID(), createdAt: new Date() };
      this.uploadRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<UploadRow | null> => clone(this.uploadRows.get(id)),
    byStorageKey: async (storageKey: string): Promise<UploadRow | null> => {
      for (const row of this.uploadRows.values()) {
        if (row.storageKey === storageKey) return clone(row);
      }
      return null;
    },
    update: async (
      id: string,
      patch: Partial<Omit<UploadRow, 'id' | 'createdAt'>>,
    ): Promise<UploadRow> => {
      const row = this.uploadRows.get(id);
      if (!row) throw new DatabaseNotFound('Upload');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  // ── billing and payments ────────────────────────────────────────────

  readonly refundsApi = {
    create: async (data: RefundCreateData): Promise<RefundRow> => {
      const now = new Date();
      const row: RefundRow = { ...data, id: randomUUID(), createdAt: now, updatedAt: now };
      this.refundRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<RefundRow | null> => clone(this.refundRows.get(id)),
    listByPayment: async (paymentId: string): Promise<RefundRow[]> =>
      [...this.refundRows.values()]
        .filter((row) => row.paymentId === paymentId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone),
    update: async (id: string, patch: RefundUpdateData): Promise<RefundRow> => {
      const row = this.refundRows.get(id);
      if (!row) throw new DatabaseNotFound('Refund');
      Object.assign(row, patch, { updatedAt: new Date() });
      return clone(row);
    },
  };

  readonly billEmailsApi = {
    create: async (data: BillEmailCreateData): Promise<BillEmailRow> => {
      const row: BillEmailRow = { ...data, id: randomUUID(), createdAt: new Date() };
      this.billEmailRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<BillEmailRow | null> => clone(this.billEmailRows.get(id)),
    listByBill: async (billId: string): Promise<BillEmailRow[]> =>
      [...this.billEmailRows.values()].filter((row) => row.billId === billId).map(clone),
    countBySessionSince: async (sessionId: string, since: Date): Promise<number> =>
      [...this.billEmailRows.values()].filter(
        (row) => row.sessionId === sessionId && row.createdAt >= since,
      ).length,
    countByDeviceSince: async (deviceKey: string, since: Date): Promise<number> =>
      [...this.billEmailRows.values()].filter(
        (row) => row.deviceKey === deviceKey && row.createdAt >= since,
      ).length,
    countSince: async (since: Date): Promise<number> =>
      [...this.billEmailRows.values()].filter((row) => row.createdAt >= since).length,
    claimDue: async (now: Date, leaseUntil: Date, limit: number): Promise<BillEmailRow[]> => {
      const due = [...this.billEmailRows.values()]
        .filter(
          (row) =>
            row.status === 'QUEUED' &&
            (row.nextAttemptAt === null || row.nextAttemptAt <= now) &&
            row.attempts < 100,
        )
        .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime())
        .slice(0, limit);
      // The lease is taken under the single-threaded event loop, which is atomic
      // enough for this driver; the SQL driver does it with a conditional update.
      for (const row of due) row.nextAttemptAt = leaseUntil;
      return due.map(clone);
    },
    listByStatus: async (status: BillEmailRow['status'], limit: number): Promise<BillEmailRow[]> =>
      [...this.billEmailRows.values()]
        .filter((row) => row.status === status)
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    update: async (
      id: string,
      patch: Partial<Omit<BillEmailRow, 'id' | 'createdAt'>>,
    ): Promise<BillEmailRow> => {
      const row = this.billEmailRows.get(id);
      if (!row) throw new DatabaseNotFound('BillEmail');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly reviewsApi = {
    create: async (data: ReviewCreateData): Promise<ReviewRow> => {
      const row: ReviewRow = { ...data, id: randomUUID(), createdAt: new Date() };
      this.reviewRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<ReviewRow | null> => clone(this.reviewRows.get(id)),
    bySession: async (sessionId: string): Promise<ReviewRow[]> =>
      [...this.reviewRows.values()]
        .filter((row) => row.sessionId === sessionId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone),
    listByStatus: async (status: ReviewRow['status'], limit: number): Promise<ReviewRow[]> =>
      [...this.reviewRows.values()]
        .filter((row) => row.status === status)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    listPublishedForMenuItem: async (menuItemId: string, limit: number): Promise<ReviewRow[]> =>
      [...this.reviewRows.values()]
        .filter((row) => row.menuItemId === menuItemId && row.status === 'PUBLISHED')
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    update: async (
      id: string,
      patch: Partial<Omit<ReviewRow, 'id' | 'createdAt'>>,
    ): Promise<ReviewRow> => {
      const row = this.reviewRows.get(id);
      if (!row) throw new DatabaseNotFound('Review');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly reconciliationApi = {
    forDate: async (
      businessDate: Date,
      provider: ReconciliationRow['provider'],
    ): Promise<ReconciliationRow | null> => {
      for (const row of this.reconciliationRows.values()) {
        if (row.provider === provider && row.businessDate.getTime() === businessDate.getTime()) {
          return clone(row);
        }
      }
      return null;
    },
    create: async (data: ReconciliationCreateData): Promise<ReconciliationRow> => {
      const row: ReconciliationRow = { ...data, id: randomUUID(), startedAt: new Date() };
      this.reconciliationRows.set(row.id, row);
      return clone(row);
    },
    update: async (
      id: string,
      patch: Partial<Omit<ReconciliationRow, 'id'>>,
    ): Promise<ReconciliationRow> => {
      const row = this.reconciliationRows.get(id);
      if (!row) throw new DatabaseNotFound('ReconciliationRun');
      Object.assign(row, patch);
      return clone(row);
    },
    listRecent: async (limit: number): Promise<ReconciliationRow[]> =>
      [...this.reconciliationRows.values()]
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
        .slice(0, limit)
        .map(clone),
  };

  readonly billsApi = {
    create: async (data: BillCreateData): Promise<BillRow> => {
      for (const row of this.billRows.values()) {
        if (row.sessionId === data.sessionId) throw new DatabaseConflict('bills_session_id_key');
      }
      const now = new Date();
      const row: BillRow = { ...data, id: randomUUID(), createdAt: now, updatedAt: now };
      this.billRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<BillRow | null> => clone(this.billRows.get(id)),
    bySession: async (sessionId: string): Promise<BillRow | null> => {
      for (const row of this.billRows.values()) if (row.sessionId === sessionId) return clone(row);
      return null;
    },
    listByStatus: async (status: BillRow['status'], limit: number): Promise<BillRow[]> =>
      [...this.billRows.values()]
        .filter((row) => row.status === status)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    update: async (id: string, patch: BillUpdateData): Promise<BillRow> => {
      const row = this.billRows.get(id);
      if (!row) throw new DatabaseNotFound('Bill');
      Object.assign(row, patch, { updatedAt: new Date() });
      return clone(row);
    },
  };

  readonly paymentsApi = {
    create: async (data: PaymentCreateData): Promise<PaymentRow> => {
      for (const row of this.paymentRows.values()) {
        if (row.idempotencyKey === data.idempotencyKey)
          throw new DatabaseConflict('payments_idempotency_key_key');
      }
      const now = new Date();
      const row: PaymentRow = { ...data, id: randomUUID(), createdAt: now, updatedAt: now };
      this.paymentRows.set(row.id, row);
      return clone(row);
    },
    byId: async (id: string): Promise<PaymentRow | null> => clone(this.paymentRows.get(id)),
    byIdempotencyKey: async (key: string): Promise<PaymentRow | null> => {
      for (const row of this.paymentRows.values())
        if (row.idempotencyKey === key) return clone(row);
      return null;
    },
    byGatewayReference: async (reference: string): Promise<PaymentRow | null> => {
      for (const row of this.paymentRows.values()) {
        if (row.gatewayReference === reference) return clone(row);
      }
      return null;
    },
    listSettledBetween: async (
      from: Date,
      to: Date,
      gateway: PaymentRow['gateway'],
    ): Promise<PaymentRow[]> =>
      [...this.paymentRows.values()]
        .filter(
          (row) =>
            row.status === 'SUCCESS' &&
            row.gateway === gateway &&
            row.paidAt !== null &&
            row.paidAt >= from &&
            row.paidAt < to,
        )
        .map(clone),
    listBySession: async (sessionId: string): Promise<PaymentRow[]> =>
      [...this.paymentRows.values()]
        .filter((row) => row.sessionId === sessionId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone),
    listByBill: async (billId: string): Promise<PaymentRow[]> =>
      [...this.paymentRows.values()]
        .filter((row) => row.billId === billId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone),
    listExpired: async (now: Date, limit: number): Promise<PaymentRow[]> =>
      [...this.paymentRows.values()]
        .filter(
          (row) =>
            (row.status === 'INITIATED' || row.status === 'PENDING') &&
            row.expiresAt !== null &&
            row.expiresAt.getTime() <= now.getTime(),
        )
        .slice(0, limit)
        .map(clone),
    update: async (id: string, patch: PaymentUpdateData): Promise<PaymentRow> => {
      const row = this.paymentRows.get(id);
      if (!row) throw new DatabaseNotFound('Payment');
      Object.assign(row, patch, { updatedAt: new Date() });
      return clone(row);
    },
  };

  readonly webhookEventsApi = {
    record: async (data: {
      provider: PaymentRow['gateway'];
      externalEventId: string;
      paymentId: string | null;
      payloadHash: string;
      receivedAt: Date;
    }): Promise<boolean> => {
      const exists = this.webhookRows.some(
        (row) => row.provider === data.provider && row.externalEventId === data.externalEventId,
      );
      if (exists) return false;
      const row: ProcessedWebhookRow = {
        ...data,
        id: randomUUID(),
        processedAt: null,
      };
      this.webhookRows.push(row);
      return true;
    },
    byEvent: async (
      provider: PaymentRow['gateway'],
      externalEventId: string,
    ): Promise<ProcessedWebhookRow | null> =>
      clone(
        this.webhookRows.find(
          (row) => row.provider === provider && row.externalEventId === externalEventId,
        ),
      ),
    markProcessed: async (id: string, at: Date): Promise<void> => {
      const row = this.webhookRows.find((candidate) => candidate.id === id);
      if (row) row.processedAt = at;
    },
  };

  readonly lifecycleApi = {
    connect: async (): Promise<void> => undefined,
    disconnect: async (): Promise<void> => undefined,
    ping: async (): Promise<boolean> => true,
  };

  readonly users = this.usersApi;
  readonly refreshTokens = this.refreshTokensApi;
  readonly recoveryCodes = this.recoveryCodesApi;
  readonly settings = this.settingsApi;
  readonly audit = this.auditApi;
  readonly tables = this.tablesApi;
  readonly tableSessions = this.tableSessionsApi;
  readonly seatingRequests = this.seatingRequestsApi;
  readonly categories = this.categoriesApi;
  readonly menuItems = this.menuItemsApi;
  readonly spicyOptions = this.spicyOptionsApi;
  readonly addOns = this.addOnsApi;
  readonly orders = this.ordersApi;
  readonly waiterCalls = this.waiterCallsApi;
  readonly uploads = this.uploadsApi;
  readonly bills = this.billsApi;
  readonly refunds = this.refundsApi;
  readonly billEmails = this.billEmailsApi;
  readonly gamesApi = {
    list: async (): Promise<GameRow[]> =>
      [...this.gameRows.values()]
        .sort((left, right) => left.sortOrder - right.sortOrder)
        .map(clone),
    byCode: async (code: string): Promise<GameRow | null> =>
      clone([...this.gameRows.values()].find((row) => row.code === code)),
    create: async (data: GameCreateData): Promise<GameRow> => {
      const row: GameRow = { ...data, id: randomUUID() };
      this.gameRows.set(row.id, row);
      return clone(row);
    },
    update: async (id: string, patch: Partial<Omit<GameRow, 'id' | 'code'>>): Promise<GameRow> => {
      const row = this.gameRows.get(id);
      if (!row) throw new DatabaseNotFound('Game');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly gameRoomsApi = {
    create: async (data: GameRoomCreateData): Promise<GameRoomRow> => {
      const row: GameRoomRow = {
        ...data,
        status: data.status ?? 'OPEN',
        winnerTableId: null,
        startedAt: data.startedAt ?? null,
        endedAt: data.endedAt ?? null,
        id: randomUUID(),
        createdAt: new Date(),
      };
      this.gameRoomRows.set(row.id, row);
      return clone(row);
    },
    byCode: async (code: string): Promise<GameRoomRow | null> =>
      clone([...this.gameRoomRows.values()].find((row) => row.code === code)),
    byId: async (id: string): Promise<GameRoomRow | null> => clone(this.gameRoomRows.get(id)),
    countActiveByTable: async (tableId: string): Promise<number> =>
      [...this.gameRoomRows.values()].filter(
        (row) =>
          row.hostTableId === tableId && (row.status === 'OPEN' || row.status === 'IN_PROGRESS'),
      ).length,
    listByTable: async (tableId: string, limit: number): Promise<GameRoomRow[]> =>
      [...this.gameRoomRows.values()]
        .filter((row) => row.hostTableId === tableId)
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .slice(0, limit)
        .map(clone),
    update: async (
      id: string,
      patch: Partial<Omit<GameRoomRow, 'id' | 'createdAt'>>,
    ): Promise<GameRoomRow> => {
      const row = this.gameRoomRows.get(id);
      if (!row) throw new DatabaseNotFound('GameRoom');
      Object.assign(row, patch, { updatedAt: new Date() });
      return clone(row);
    },
    listStale: async (before: Date, limit: number): Promise<GameRoomRow[]> =>
      [...this.gameRoomRows.values()]
        .filter(
          (row) =>
            (row.status === 'OPEN' || row.status === 'IN_PROGRESS') &&
            (row.updatedAt ?? row.createdAt) < before,
        )
        .slice(0, limit)
        .map(clone),
    listFinishedBetween: async (from: Date, to: Date): Promise<GameRoomRow[]> =>
      [...this.gameRoomRows.values()]
        .filter(
          (row) =>
            row.status === 'FINISHED' && row.endedAt && row.endedAt >= from && row.endedAt <= to,
        )
        .map(clone),
  };

  readonly gamePlayersApi = {
    create: async (data: GamePlayerCreateData): Promise<GamePlayerRow> => {
      const row: GamePlayerRow = {
        ...data,
        score: data.score ?? 0,
        result: data.result ?? 'NONE',
        joinedAt: data.joinedAt ?? new Date(),
        leftAt: null,
        id: randomUUID(),
      };
      this.gamePlayerRows.set(row.id, row);
      return clone(row);
    },
    byRoomAndTable: async (roomId: string, tableId: string): Promise<GamePlayerRow | null> =>
      clone(
        [...this.gamePlayerRows.values()].find(
          (row) => row.roomId === roomId && row.tableId === tableId,
        ),
      ),
    listByRoom: async (roomId: string): Promise<GamePlayerRow[]> =>
      [...this.gamePlayerRows.values()]
        .filter((row) => row.roomId === roomId)
        .sort((left, right) => left.joinedAt.getTime() - right.joinedAt.getTime())
        .map(clone),
    listByRooms: async (roomIds: readonly string[]): Promise<GamePlayerRow[]> =>
      [...this.gamePlayerRows.values()].filter((row) => roomIds.includes(row.roomId)).map(clone),
    update: async (
      id: string,
      patch: Partial<Omit<GamePlayerRow, 'id' | 'roomId' | 'tableId'>>,
    ): Promise<GamePlayerRow> => {
      const row = this.gamePlayerRows.get(id);
      if (!row) throw new DatabaseNotFound('GamePlayer');
      Object.assign(row, patch);
      return clone(row);
    },
  };

  readonly gameMovesApi = {
    create: async (data: GameMoveCreateData): Promise<GameMoveRow> => {
      const row: GameMoveRow = {
        ...data,
        createdAt: data.createdAt ?? new Date(),
        id: randomUUID(),
      };
      this.gameMoveRows.set(row.id, row);
      return clone(row);
    },
    listByRoom: async (roomId: string): Promise<GameMoveRow[]> =>
      [...this.gameMoveRows.values()]
        .filter((row) => row.roomId === roomId)
        .sort((left, right) => left.moveNumber - right.moveNumber)
        .map(clone),
    countByRoom: async (roomId: string): Promise<number> =>
      [...this.gameMoveRows.values()].filter((row) => row.roomId === roomId).length,
  };

  readonly couponsApi = {
    create: async (data: CouponCreateData): Promise<CouponRow> => {
      const row: CouponRow = { ...data, createdAt: data.createdAt ?? new Date(), id: randomUUID() };
      this.couponRows.set(row.id, row);
      return clone(row);
    },
    byCode: async (code: string): Promise<CouponRow | null> =>
      clone([...this.couponRows.values()].find((row) => row.code === code)),
    listByTable: async (tableId: string): Promise<CouponRow[]> =>
      [...this.couponRows.values()]
        .filter((row) => row.issuedToTableId === tableId)
        .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
        .map(clone),
    countIssuedToTableSince: async (tableId: string, since: Date): Promise<number> =>
      [...this.couponRows.values()].filter(
        (row) => row.issuedToTableId === tableId && (row.issuedAt ?? row.createdAt) >= since,
      ).length,

    // ── prizes (D-44) ─────────────────────────────────────────────────
    // The in-memory driver has no row anchors, so a per-database mutex stands in
    // for the row lock the Prisma driver takes. Both drivers expose exactly the
    // same promises, which is what the concurrency tests exercise.
    issuePrize: (input: PrizeIssueInput): Promise<PrizeIssueOutcome> =>
      this.withPrizeLock(async () => {
        const day = businessDayRange(input.now);
        const usage = this.issuedUsage(day.from, day.to);
        const duplicate = [...this.couponRows.values()].some(
          (row) => row.issuedForRoomId === input.roomId,
        );
        if (duplicate) {
          return {
            coupon: null,
            reason: 'DUPLICATE',
            usedCount: usage.count,
            usedPaisa: usage.paisa,
          };
        }
        const overCount = usage.count >= input.budget.maxCount;
        const overValue = usage.paisa + toPaisa(input.maxDiscountAmount) > input.budget.maxPaisa;
        if (overCount || overValue) {
          return { coupon: null, reason: 'BUDGET', usedCount: usage.count, usedPaisa: usage.paisa };
        }

        const row: CouponRow = {
          id: randomUUID(),
          code: newCouponCode(),
          titleEn: input.titleEn,
          titleBn: input.titleBn,
          descriptionEn: input.descriptionEn,
          descriptionBn: input.descriptionBn,
          discountType: input.discountType,
          discountValue: input.discountValue,
          minBillAmount: input.minBillAmount,
          maxDiscountAmount: input.maxDiscountAmount,
          isActive: true,
          validFrom: input.validFrom,
          validTo: input.validTo,
          issuedToTableId: input.tableId,
          issuedToSessionId: input.sessionId,
          issuedForRoomId: input.roomId,
          issuedAt: input.now,
          redeemedAt: null,
          redeemedOnBillId: null,
          reversedAt: null,
          createdAt: input.now,
        };
        this.couponRows.set(row.id, row);
        return {
          coupon: clone(row),
          reason: 'ISSUED',
          usedCount: usage.count,
          usedPaisa: usage.paisa,
        };
      }),

    redeemOnBill: async (input: {
      code: string;
      billId: string;
      sessionId: string;
      now: Date;
    }): Promise<CouponRedeemOutcome> =>
      this.withPrizeLock(async () => {
        const coupon = [...this.couponRows.values()].find((row) => row.code === input.code);
        if (!coupon) return { ok: false, reason: 'NOT_FOUND' };
        if (!coupon.issuedToSessionId || coupon.issuedToSessionId !== input.sessionId) {
          return { ok: false, reason: 'NOT_YOURS' };
        }
        if (coupon.redeemedAt) return { ok: false, reason: 'ALREADY_USED' };
        if (!isCouponValidAt(coupon, input.now)) return { ok: false, reason: 'EXPIRED' };

        const bill = this.billRows.get(input.billId);
        if (!bill || bill.sessionId !== input.sessionId) return { ok: false, reason: 'NOT_FOUND' };
        if (bill.status !== 'OPEN' && bill.status !== 'REQUESTED') {
          return { ok: false, reason: 'BILL_NOT_OPEN' };
        }
        if (bill.couponId && bill.couponId !== coupon.id) {
          return { ok: false, reason: 'ALREADY_USED' };
        }

        const subtotalPaisa = toPaisa(bill.subtotal);
        if (!meetsMinimumBill(coupon, subtotalPaisa)) return { ok: false, reason: 'BELOW_MINIMUM' };

        const discountPaisa = couponDiscountPaisa(coupon, subtotalPaisa);
        const totals = computeBill({
          subtotal: bill.subtotal,
          vatPercent: bill.vatPercent,
          serviceChargePercent: bill.serviceChargePercent,
          discountAmount: fromPaisa(discountPaisa),
        });

        const at = input.now;
        const nextBill: BillRow = {
          ...bill,
          couponId: coupon.id,
          discountAmount: totals.discountAmount,
          total: totals.total,
          vatAmount: totals.vatAmount,
          serviceChargeAmount: totals.serviceChargeAmount,
        };
        const nextCoupon: CouponRow = {
          ...coupon,
          isActive: false,
          redeemedAt: at,
          redeemedOnBillId: bill.id,
        };
        this.billRows.set(nextBill.id, nextBill);
        this.couponRows.set(nextCoupon.id, nextCoupon);
        return {
          ok: true,
          coupon: clone(nextCoupon),
          bill: clone(nextBill),
          discountPaisa,
        };
      }),

    reverseForBill: (billId: string, now: Date): Promise<CouponRow | null> =>
      this.withPrizeLock(async () => {
        const coupon = [...this.couponRows.values()].find(
          (row) => row.redeemedOnBillId === billId && !row.reversedAt,
        );
        if (!coupon) return null;
        const reversed: CouponRow = {
          ...coupon,
          isActive: false,
          reversedAt: now,
        };
        this.couponRows.set(reversed.id, reversed);
        return clone(reversed);
      }),

    issuedBetween: async (from: Date, to: Date): Promise<{ count: number; paisa: number }> =>
      this.issuedUsage(from, to),
  };

  /** Issued-coupon usage for a window: how many, and their worst-case value. */
  private issuedUsage(from: Date, to: Date): { count: number; paisa: number } {
    const rows = [...this.couponRows.values()].filter(
      (row) => row.issuedAt !== null && row.issuedAt >= from && row.issuedAt < to,
    );
    return {
      count: rows.length,
      paisa: rows.reduce((sum, row) => sum + toPaisa(row.maxDiscountAmount), 0),
    };
  }

  /**
   * Serialises the prize critical section. The queue never rejects, so one failed
   * redemption cannot wedge every later one.
   */
  private withPrizeLock<T>(work: () => Promise<T>): Promise<T> {
    const run = this.prizeQueue.then(work, work);
    this.prizeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  readonly analyticsApi = {
    ordersBetween: async (from: Date, to: Date): Promise<OrderWithItems[]> =>
      [...this.orderRows.values()]
        .filter((row) => row.placedAt >= from && row.placedAt <= to)
        .map((row) => this.withItems(row)),
    paymentsSettledBetween: async (from: Date, to: Date): Promise<PaymentRow[]> =>
      [...this.paymentRows.values()]
        .filter(
          (row) =>
            row.status === 'SUCCESS' &&
            row.paidAt !== null &&
            row.paidAt >= from &&
            row.paidAt <= to,
        )
        .map(clone),
    refundsProcessedBetween: async (from: Date, to: Date): Promise<RefundRow[]> =>
      [...this.refundRows.values()]
        .filter(
          (row) =>
            row.status === 'PROCESSED' &&
            row.processedAt !== null &&
            row.processedAt >= from &&
            row.processedAt <= to,
        )
        .map(clone),
    sessionsBetween: async (from: Date, to: Date): Promise<SessionRow[]> =>
      [...this.sessionRows.values()]
        .filter((row) => row.startedAt >= from && row.startedAt <= to)
        .map(clone),
    reviewsBetween: async (from: Date, to: Date): Promise<ReviewRow[]> =>
      [...this.reviewRows.values()]
        .filter((row) => row.createdAt >= from && row.createdAt <= to)
        .map(clone),
  };

  readonly games = this.gamesApi;
  readonly gameRooms = this.gameRoomsApi;
  readonly gamePlayers = this.gamePlayersApi;
  readonly gameMoves = this.gameMovesApi;
  readonly coupons = this.couponsApi;
  readonly analytics = this.analyticsApi;
  readonly reviews = this.reviewsApi;
  readonly reconciliation = this.reconciliationApi;
  readonly payments = this.paymentsApi;
  readonly webhookEvents = this.webhookEventsApi;
  readonly lifecycle = this.lifecycleApi;
}

function clone<T>(value: T | undefined): T {
  if (value === undefined) return value as unknown as T;
  return structuredClone(value);
}
