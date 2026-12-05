import { createRequire } from 'node:module';
import { toMoneyString, fromPaisa, toPaisa } from '@qrdining/shared';
import { defaultSettings } from '../settings/defaults';
import {
  BillCreateData,
  BillUpdateData,
  PaymentCreateData,
  PaymentUpdateData,
  Db,
  AuditListQuery,
  UserListQuery,
  AddOnCreateData,
  AddOnUpdateData,
  CategoryCreateData,
  MenuItemCreateData,
  MenuItemUpdateData,
  OrderCreateData,
  SeatingRequestCreateData,
  SessionCreateData,
  SessionUpdateData,
  TableCreateData,
  TableUpdateData,
  UploadCreateData,
  WaiterCallCreateData,
} from './db.port';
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
import { DatabaseConflict, DatabaseNotFound, isUniqueViolation } from './errors';
import type { CouponRedeemOutcome, PrizeIssueInput, PrizeIssueOutcome } from './prize.types';
import { newCouponCode } from './coupon-code';
import { businessDayRange } from '../common/business-time';
import { couponDiscountPaisa, isCouponValidAt, meetsMinimumBill } from '../prizes/prize-math';
import { computeBill } from '../billing/bill.math';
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
import type {
  BillEmailCreateData,
  BillEmailRow,
  BillRow,
  PaymentRow,
  ProcessedWebhookRow,
  ReconciliationCreateData,
  ReconciliationRow,
  RefundCreateData,
  RefundRow,
  RefundUpdateData,
  ReviewCreateData,
  ReviewRow,
} from './billing.types';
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

type RawMenuItem = Omit<MenuItemRow, 'price' | 'avgRating'> & {
  price: Decimalish;
  avgRating: Decimalish;
};
type RawAddOn = Omit<AddOnRow, 'price'> & { price: Decimalish };
type RawOrderItemAddOn = Omit<OrderItemAddOnRow, 'unitPrice'> & { unitPrice: Decimalish };
type RawOrderItem = Omit<OrderItemRow, 'unitPrice'> & {
  unitPrice: Decimalish;
  addOns?: RawOrderItemAddOn[];
};
type RawOrder = Omit<OrderWithItems, 'items'> & { items?: RawOrderItem[] };

function mapMenuItem(raw: unknown): MenuItemRow {
  const row = raw as unknown as RawMenuItem;
  return { ...row, price: money(row.price), avgRating: decimalString(row.avgRating) };
}
function mapAddOn(raw: unknown): AddOnRow {
  const row = raw as unknown as RawAddOn;
  return { ...row, price: money(row.price) };
}
function mapOrderItem(raw: unknown): OrderItemRow & { addOns: OrderItemAddOnRow[] } {
  const row = raw as unknown as RawOrderItem;
  return {
    ...row,
    unitPrice: money(row.unitPrice),
    addOns: (row.addOns ?? []).map((addOn) => ({ ...addOn, unitPrice: money(addOn.unitPrice) })),
  };
}
type DecimalishBill = Omit<
  BillRow,
  | 'subtotal'
  | 'vatPercent'
  | 'vatAmount'
  | 'serviceChargePercent'
  | 'serviceChargeAmount'
  | 'discountAmount'
  | 'total'
  | 'amountPaid'
> & {
  subtotal: Decimalish;
  vatPercent: Decimalish;
  vatAmount: Decimalish;
  serviceChargePercent: Decimalish;
  serviceChargeAmount: Decimalish;
  discountAmount: Decimalish;
  total: Decimalish;
  amountPaid: Decimalish;
};

type RawBill = DecimalishBill;
type RawPayment = Omit<PaymentRow, 'amount' | 'gatewayAmount'> & {
  amount: Decimalish;
  gatewayAmount: Decimalish | null;
};

function mapBill(raw: unknown): BillRow {
  const row = raw as RawBill;
  return {
    ...row,
    subtotal: money(row.subtotal),
    vatPercent: money(row.vatPercent),
    vatAmount: money(row.vatAmount),
    serviceChargePercent: money(row.serviceChargePercent),
    serviceChargeAmount: money(row.serviceChargeAmount),
    discountAmount: money(row.discountAmount),
    total: money(row.total),
    amountPaid: money(row.amountPaid),
  };
}

function mapPayment(raw: unknown): PaymentRow {
  const row = raw as RawPayment;
  return {
    ...row,
    amount: money(row.amount),
    gatewayAmount: row.gatewayAmount === null ? null : money(row.gatewayAmount),
  };
}

function mapOrder(raw: unknown): OrderWithItems {
  const row = raw as unknown as RawOrder;
  return { ...row, items: (row.items ?? []).map(mapOrderItem) };
}

interface RawGameRoom extends Omit<GameRoomRow, 'state'> {
  state: unknown;
}

interface RawCoupon extends Omit<
  CouponRow,
  'discountValue' | 'minBillAmount' | 'maxDiscountAmount'
> {
  discountValue: Decimalish;
  minBillAmount: Decimalish;
  maxDiscountAmount: Decimalish;
}

function mapCoupon(raw: unknown): CouponRow {
  const row = raw as RawCoupon;
  return {
    ...row,
    discountValue: money(row.discountValue),
    minBillAmount: money(row.minBillAmount),
    maxDiscountAmount: money(row.maxDiscountAmount),
  };
}

/**
 * Structural view of a Prisma model delegate. We declare only the calls this
 * layer makes, which keeps the SQL surface small and — importantly — means the
 * API compiles without the generated client present (it is produced at image
 * build time by `prisma generate`).
 */
interface Delegate<TRow> {
  findUnique(args: Record<string, unknown>): Promise<TRow | null>;
  findFirst(args: Record<string, unknown>): Promise<TRow | null>;
  findMany(args: Record<string, unknown>): Promise<TRow[]>;
  create(args: Record<string, unknown>): Promise<TRow>;
  createMany(args: Record<string, unknown>): Promise<{ count: number }>;
  update(args: Record<string, unknown>): Promise<TRow>;
  updateMany(args: Record<string, unknown>): Promise<{ count: number }>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  count(args?: Record<string, unknown>): Promise<number>;
}

interface PrismaClientLike {
  user: Delegate<RawUser>;
  refreshToken: Delegate<RawRefreshToken>;
  mfaRecoveryCode: Delegate<RawRecoveryCode>;
  auditLog: Delegate<RawAuditLog>;
  restaurantSettings: Delegate<RawSettings>;
  diningTable: Delegate<TableRow>;
  tableSession: Delegate<SessionRow>;
  seatingRequest: Delegate<SeatingRequestRow>;
  category: Delegate<CategoryRow>;
  menuItem: Delegate<RawMenuItem>;
  spicyOption: Delegate<SpicyOptionRow>;
  addOn: Delegate<RawAddOn>;
  menuItemAddOn: Delegate<{ menuItemId: string; addOnId: string; sortOrder: number }>;
  order: Delegate<RawOrder>;
  orderItem: Delegate<RawOrderItem>;
  orderStatusEvent: Delegate<OrderStatusEventRow>;
  waiterCall: Delegate<WaiterCallRow>;
  upload: Delegate<UploadRow>;
  bill: Delegate<RawBill>;
  payment: Delegate<RawPayment>;
  processedWebhookEvent: Delegate<ProcessedWebhookRow>;
  refund: Delegate<RawRefund>;
  billEmail: Delegate<BillEmailRow>;
  review: Delegate<ReviewRow>;
  reconciliationRun: Delegate<RawReconciliation>;
  game: Delegate<GameRow>;
  gameRoom: Delegate<RawGameRoom>;
  gamePlayer: Delegate<GamePlayerRow>;
  gameMove: Delegate<GameMoveRow>;
  coupon: Delegate<RawCoupon>;
  /** Interactive transaction: the callback gets the same delegates, scoped to it. */
  $transaction<T>(work: (tx: PrismaClientLike) => Promise<T>): Promise<T>;
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
}

type Decimalish = string | number | { toString(): string };

interface RawRefund extends Omit<RefundRow, 'amount'> {
  amount: Decimalish;
}
interface RawReconciliation extends Omit<ReconciliationRow, 'expectedAmount' | 'settledAmount'> {
  expectedAmount: Decimalish;
  settledAmount: Decimalish;
}

function mapRefund(raw: unknown): RefundRow {
  const row = raw as RawRefund;
  return { ...row, amount: money(row.amount) };
}

function mapReconciliation(raw: unknown): ReconciliationRow {
  const row = raw as RawReconciliation;
  return {
    ...row,
    expectedAmount: money(row.expectedAmount),
    settledAmount: money(row.settledAmount),
  };
}

interface RawUser extends Omit<
  UserRow,
  | 'createdAt'
  | 'updatedAt'
  | 'passwordChangedAt'
  | 'lastLoginAt'
  | 'lockedUntil'
  | 'mfaEnrolledAt'
  | 'mfaLastUsedAt'
  | 'mfaGraceEndsAt'
> {
  createdAt: Date;
  updatedAt: Date;
  passwordChangedAt: Date;
  lastLoginAt: Date | null;
  lockedUntil: Date | null;
  mfaEnrolledAt: Date | null;
  mfaLastUsedAt: Date | null;
  mfaGraceEndsAt: Date | null;
}

type RawRefreshToken = RefreshTokenRow;

type RawRecoveryCode = MfaRecoveryCodeRow;

type RawAuditLog = AuditLogRow;

interface RawSettings extends Omit<
  SettingsRow,
  | 'vatPercent'
  | 'serviceChargePercent'
  | 'largeCashMfaThreshold'
  | 'dualControlRefundThreshold'
  | 'gamePrizeDiscountValue'
  | 'gamePrizeMinBillAmount'
  | 'gamePrizeMaxDiscountAmount'
  | 'gamePrizeDailyBudgetAmount'
> {
  vatPercent: Decimalish;
  serviceChargePercent: Decimalish;
  largeCashMfaThreshold: Decimalish;
  dualControlRefundThreshold: Decimalish;
  gamePrizeDiscountValue: Decimalish;
  gamePrizeMinBillAmount: Decimalish;
  gamePrizeMaxDiscountAmount: Decimalish;
  gamePrizeDailyBudgetAmount: Decimalish;
}

const requireModule = createRequire(__filename);

function decimalString(value: Decimalish): string {
  return typeof value === 'string' ? value : value.toString();
}

function money(value: Decimalish): string {
  return toMoneyString(decimalString(value));
}

function mapSettings(raw: RawSettings): SettingsRow {
  return {
    ...raw,
    // Percentages go out as 2-dp money strings as well: PostgreSQL stores
    // NUMERIC(5,2) and returns "7.5" for 7.50, which would make the API's own
    // decimals look inconsistent between drivers.
    vatPercent: money(raw.vatPercent),
    serviceChargePercent: money(raw.serviceChargePercent),
    largeCashMfaThreshold: money(raw.largeCashMfaThreshold),
    dualControlRefundThreshold: money(raw.dualControlRefundThreshold),
    gamePrizeDiscountValue: money(raw.gamePrizeDiscountValue),
    gamePrizeMinBillAmount: money(raw.gamePrizeMinBillAmount),
    gamePrizeMaxDiscountAmount: money(raw.gamePrizeMaxDiscountAmount),
    gamePrizeDailyBudgetAmount: money(raw.gamePrizeDailyBudgetAmount),
    venueIpRanges: [...raw.venueIpRanges],
    allowedPaymentHosts: [...raw.allowedPaymentHosts],
    adminIpAllowlist: [...raw.adminIpAllowlist],
  };
}

/**
 * Prisma adapter — the production driver.
 *
 * The generated client is loaded with `createRequire` rather than a static
 * import so that (a) the module graph compiles in environments without generated
 * artifacts, and (b) a missing client is a startup error with a clear message
 * instead of a confusing module-resolution stack trace.
 */
export class PrismaDb implements Db {
  readonly driver = 'prisma' as const;
  private readonly client: PrismaClientLike;
  private settingsCache: SettingsRow | null = null;

  constructor(databaseUrl: string) {
    void databaseUrl; // the URL is consumed by the Prisma client from DATABASE_URL
    let PrismaClientCtor: new () => PrismaClientLike;
    try {
      const prismaModule = requireModule('@prisma/client') as {
        PrismaClient: new () => PrismaClientLike;
      };
      PrismaClientCtor = prismaModule.PrismaClient;
    } catch (error) {
      throw new Error(
        'The Prisma client is not generated. Run `npm run db:generate` (or build the Docker image) before starting with PERSISTENCE=prisma.',
        { cause: error },
      );
    }
    this.client = new PrismaClientCtor();
  }

  readonly users = {
    byId: async (id: string): Promise<UserRow | null> =>
      this.client.user.findUnique({ where: { id } }),
    byEmail: async (email: string): Promise<UserRow | null> =>
      this.client.user.findUnique({ where: { email: email.trim().toLowerCase() } }),
    create: async (data: UserCreateData): Promise<UserRow> => {
      try {
        return await this.client.user.create({ data });
      } catch (error) {
        if (isUniqueViolation(error)) throw new DatabaseConflict('email already exists');
        throw error;
      }
    },
    update: async (id: string, data: UserUpdateData): Promise<UserRow> => {
      try {
        return await this.client.user.update({ where: { id }, data });
      } catch (error) {
        if (isUniqueViolation(error)) throw new DatabaseConflict('email already exists');
        if ((error as { code?: string }).code === 'P2025')
          throw new DatabaseNotFound('user not found');
        throw error;
      }
    },
    list: async (query: UserListQuery): Promise<UserRow[]> =>
      this.client.user.findMany({
        where: {
          ...(query.role ? { role: query.role } : {}),
          ...(query.search
            ? {
                OR: [
                  { email: { contains: query.search, mode: 'insensitive' } },
                  { name: { contains: query.search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: query.limit,
        ...(query.cursorId ? { cursor: { id: query.cursorId }, skip: 1 } : {}),
      }),
    countActiveByRole: async (role: string): Promise<number> =>
      this.client.user.count({ where: { role, isActive: true } }),
    count: async (): Promise<number> => this.client.user.count(),
  };

  readonly refreshTokens = {
    create: async (data: RefreshTokenCreateData): Promise<RefreshTokenRow> =>
      this.client.refreshToken.create({ data }),
    byHash: async (tokenHash: string): Promise<RefreshTokenRow | null> =>
      this.client.refreshToken.findUnique({ where: { tokenHash } }),
    listActiveByUser: async (userId: string): Promise<RefreshTokenRow[]> =>
      this.client.refreshToken.findMany({
        where: { userId, revokedAt: null },
        orderBy: { createdAt: 'desc' },
      }),
    update: async (
      id: string,
      patch: Partial<
        Pick<RefreshTokenRow, 'revokedAt' | 'revokedReason' | 'lastUsedAt' | 'deviceLabel'>
      >,
    ): Promise<void> => {
      await this.client.refreshToken.update({ where: { id }, data: patch });
    },
    revokeFamily: async (familyId: string, reason: string): Promise<number> => {
      const result = await this.client.refreshToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      });
      return result.count;
    },
    revokeAllForUser: async (userId: string, reason: string): Promise<number> => {
      const result = await this.client.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      });
      return result.count;
    },
    deleteExpired: async (before: Date): Promise<number> => {
      const result = await this.client.refreshToken.deleteMany({
        where: { expiresAt: { lt: before } },
      });
      return result.count;
    },
  };

  readonly recoveryCodes = {
    listUnusedByUser: async (userId: string): Promise<MfaRecoveryCodeRow[]> =>
      this.client.mfaRecoveryCode.findMany({ where: { userId, usedAt: null } }),
    replaceAll: async (userId: string, codeHashes: readonly string[]): Promise<void> => {
      await this.client.mfaRecoveryCode.deleteMany({ where: { userId } });
      if (codeHashes.length > 0) {
        await this.client.mfaRecoveryCode.createMany({
          data: codeHashes.map((codeHash) => ({ userId, codeHash })),
        });
      }
    },
    markUsed: async (id: string, at: Date): Promise<void> => {
      await this.client.mfaRecoveryCode.update({ where: { id }, data: { usedAt: at } });
    },
    deleteAll: async (userId: string): Promise<void> => {
      await this.client.mfaRecoveryCode.deleteMany({ where: { userId } });
    },
  };

  readonly settings = {
    get: async (): Promise<SettingsRow> => {
      if (this.settingsCache) return this.settingsCache;
      const raw = await this.client.restaurantSettings.findUnique({ where: { id: 1 } });
      const row = raw
        ? mapSettings(raw)
        : mapSettings(
            (await this.client.restaurantSettings.create({
              data: { id: 1, ...prismaSettingsDefaults() },
            })) as RawSettings,
          );
      this.settingsCache = row;
      return row;
    },
    update: async (patch: Partial<Omit<SettingsRow, 'id' | 'updatedAt'>>): Promise<SettingsRow> => {
      const raw = await this.client.restaurantSettings.update({ where: { id: 1 }, data: patch });
      const row = mapSettings(raw as RawSettings);
      this.settingsCache = row;
      return row;
    },
  };

  // ── floor (step 4) ──────────────────────────────────────────────────

  readonly tablesApi = {
    create: (data: TableCreateData) =>
      this.client.diningTable.create({ data }) as Promise<TableRow>,
    byId: (id: string) => this.client.diningTable.findUnique({ where: { id } }),
    byNumber: (number: number) => this.client.diningTable.findUnique({ where: { number } }),
    byToken: (token: string) => this.client.diningTable.findUnique({ where: { token } }),
    list: () => this.client.diningTable.findMany({ orderBy: { number: 'asc' } }),
    update: (id: string, patch: TableUpdateData) =>
      this.guard(() => this.client.diningTable.update({ where: { id }, data: patch })),
  };

  readonly tableSessionsApi = {
    create: (data: SessionCreateData) =>
      this.client.tableSession.create({ data }) as Promise<SessionRow>,
    byId: (id: string) => this.client.tableSession.findUnique({ where: { id } }),
    activeByTable: (tableId: string) =>
      this.client.tableSession.findFirst({ where: { tableId, status: 'ACTIVE' } }),
    byClientTokenHash: (hash: string) =>
      this.client.tableSession.findUnique({ where: { clientTokenHash: hash } }),
    update: (id: string, patch: SessionUpdateData) =>
      this.guard(() => this.client.tableSession.update({ where: { id }, data: patch })),
    listActive: (now: Date) =>
      this.client.tableSession.findMany({ where: { status: 'ACTIVE', expiresAt: { gt: now } } }),
  };

  readonly seatingRequestsApi = {
    create: (data: SeatingRequestCreateData) =>
      this.client.seatingRequest.create({ data }) as Promise<SeatingRequestRow>,
    byId: (id: string) => this.client.seatingRequest.findUnique({ where: { id } }),
    listPending: (now: Date, limit: number) =>
      this.client.seatingRequest.findMany({
        where: { status: 'PENDING', expiresAt: { gt: now } },
        orderBy: { createdAt: 'asc' },
        take: limit,
      }),
    listByTable: (tableId: string) =>
      this.client.seatingRequest.findMany({ where: { tableId }, orderBy: { createdAt: 'desc' } }),
    update: (id: string, patch: Parameters<Db['seatingRequests']['update']>[1]) =>
      this.guard(() => this.client.seatingRequest.update({ where: { id }, data: patch })),
  };

  // ── menu ────────────────────────────────────────────────────────────

  readonly categoriesApi = {
    create: (data: CategoryCreateData) =>
      this.client.category.create({ data }) as Promise<CategoryRow>,
    byId: (id: string) => this.client.category.findUnique({ where: { id } }),
    list: () =>
      this.client.category.findMany({ orderBy: [{ sortOrder: 'asc' }, { nameEn: 'asc' }] }),
    update: (id: string, patch: Parameters<Db['categories']['update']>[1]) =>
      this.guard(() => this.client.category.update({ where: { id }, data: patch })),
  };

  readonly menuItemsApi = {
    create: async (data: MenuItemCreateData) => {
      const { spicyOptions, ...rest } = data;
      const created = await this.client.menuItem.create({
        data: {
          ...rest,
          ...(spicyOptions?.length ? { spicyOptions: { create: spicyOptions } } : {}),
        },
      });
      return mapMenuItem(created as never);
    },
    byId: async (id: string) => {
      const row = await this.client.menuItem.findUnique({ where: { id } });
      return row ? mapMenuItem(row as never) : null;
    },
    list: async (query?: { categoryId?: string; activeOnly?: boolean }) => {
      const rows = await this.client.menuItem.findMany({
        where: {
          ...(query?.categoryId ? { categoryId: query.categoryId } : {}),
          ...(query?.activeOnly ? { isActive: true } : {}),
        },
        orderBy: [{ sortOrder: 'asc' }, { nameEn: 'asc' }],
      });
      return rows.map((row) => mapMenuItem(row as never));
    },
    update: async (id: string, patch: MenuItemUpdateData) =>
      mapMenuItem(
        (await this.guard(() =>
          this.client.menuItem.update({ where: { id }, data: patch }),
        )) as never,
      ),
  };

  readonly spicyOptionsApi = {
    create: (data: Omit<SpicyOptionRow, 'id'>) =>
      this.client.spicyOption.create({ data }) as Promise<SpicyOptionRow>,
    byItem: (menuItemId: string) =>
      this.client.spicyOption.findMany({ where: { menuItemId }, orderBy: { sortOrder: 'asc' } }),
  };

  readonly addOnsApi = {
    create: async (data: AddOnCreateData) =>
      mapAddOn((await this.client.addOn.create({ data })) as never),
    byId: async (id: string) => {
      const row = await this.client.addOn.findUnique({ where: { id } });
      return row ? mapAddOn(row as never) : null;
    },
    list: async () =>
      (await this.client.addOn.findMany({ orderBy: { nameEn: 'asc' } })).map((row) =>
        mapAddOn(row as never),
      ),
    update: async (id: string, patch: AddOnUpdateData) =>
      mapAddOn(
        (await this.guard(() => this.client.addOn.update({ where: { id }, data: patch }))) as never,
      ),
    linkToItem: async (menuItemId: string, addOnId: string) => {
      await this.client.menuItemAddOn.create({ data: { menuItemId, addOnId } });
    },
    listForItem: async (menuItemId: string) => {
      const links = await this.client.menuItemAddOn.findMany({ where: { menuItemId } });
      const ids = links.map((link) => link.addOnId);
      if (ids.length === 0) return [];
      const rows = await this.client.addOn.findMany({ where: { id: { in: ids } } });
      return rows.map((row) => mapAddOn(row as never));
    },
  };

  // ── ordering ────────────────────────────────────────────────────────

  readonly ordersApi = {
    create: async (data: OrderCreateData) => {
      const created = await this.guard(() =>
        this.client.order.create({
          data: {
            orderNumber: data.orderNumber,
            businessDate: data.businessDate,
            tableId: data.tableId,
            sessionId: data.sessionId,
            roundNumber: data.roundNumber,
            notes: data.notes,
            estimatedMinutes: data.estimatedMinutes,
            estimatedReadyAt: data.estimatedReadyAt,
            ...(data.status ? { status: data.status } : {}),
            items: {
              create: data.items.map((item) => ({
                menuItemId: item.menuItemId,
                nameEnSnapshot: item.nameEnSnapshot,
                nameBnSnapshot: item.nameBnSnapshot,
                unitPrice: item.unitPrice,
                quantity: item.quantity,
                spicyOptionId: item.spicyOptionId,
                spicyLabelSnapshot: item.spicyLabelSnapshot,
                specialNote: item.specialNote,
                estimatedMinutes: item.estimatedMinutes,
                estimatedReadyAt: item.estimatedReadyAt,
                addOns: { create: item.addOns },
              })),
            },
          },
          include: { items: { include: { addOns: true } } },
        }),
      );
      return mapOrder(created as never);
    },
    byId: async (id: string) => {
      const row = await this.client.order.findUnique({
        where: { id },
        include: { items: { include: { addOns: true } } },
      });
      return row ? mapOrder(row as never) : null;
    },
    bySession: async (sessionId: string) => {
      const rows = await this.client.order.findMany({
        where: { sessionId },
        orderBy: { placedAt: 'asc' },
        include: { items: { include: { addOns: true } } },
      });
      return rows.map((row) => mapOrder(row as never));
    },
    nextOrderNumber: async (businessDate: Date) => {
      const last = (await this.client.order.findFirst({
        where: { businessDate },
        orderBy: { orderNumber: 'desc' },
        select: { orderNumber: true },
      })) as { orderNumber?: number } | null;
      return (last?.orderNumber ?? 0) + 1;
    },
    update: async (id: string, patch: Parameters<Db['orders']['update']>[1]) =>
      (await this.guard(() =>
        this.client.order.update({ where: { id }, data: patch }),
      )) as unknown as OrderRow,
    updateItem: async (id: string, patch: Parameters<Db['orders']['updateItem']>[1]) =>
      mapOrderItem(
        (await this.guard(() =>
          this.client.orderItem.update({ where: { id }, data: patch }),
        )) as never,
      ),
    addStatusEvent: (data: Omit<OrderStatusEventRow, 'id' | 'createdAt'> & { createdAt?: Date }) =>
      this.client.orderStatusEvent.create({ data }) as Promise<OrderStatusEventRow>,
    listStatusEvents: (orderId: string) =>
      this.client.orderStatusEvent.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } }),
    listKitchen: async (now: Date) => {
      const rows = await this.client.order.findMany({
        where: {
          status: { in: ['PLACED', 'ACCEPTED', 'COOKING', 'READY'] },
          placedAt: { lte: now },
        },
        orderBy: { placedAt: 'asc' },
        include: { items: { include: { addOns: true } } },
      });
      return rows.map((row) => mapOrder(row as never));
    },
  };

  readonly waiterCallsApi = {
    create: (data: WaiterCallCreateData) =>
      this.client.waiterCall.create({ data }) as Promise<WaiterCallRow>,
    byId: (id: string) => this.client.waiterCall.findUnique({ where: { id } }),
    list: (filter: { status?: WaiterCallRow['status']; sessionId?: string }, limit: number) =>
      this.client.waiterCall.findMany({
        where: {
          ...(filter.status ? { status: filter.status } : {}),
          ...(filter.sessionId ? { sessionId: filter.sessionId } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    recentCountForSession: (sessionId: string, since: Date) =>
      this.client.waiterCall.count({ where: { sessionId, createdAt: { gte: since } } }),
    update: (id: string, patch: Parameters<Db['waiterCalls']['update']>[1]) =>
      this.guard(() => this.client.waiterCall.update({ where: { id }, data: patch })),
  };

  readonly uploadsApi = {
    create: (data: UploadCreateData) => this.client.upload.create({ data }) as Promise<UploadRow>,
    byId: (id: string) => this.client.upload.findUnique({ where: { id } }),
    byStorageKey: (storageKey: string) => this.client.upload.findUnique({ where: { storageKey } }),
    update: (id: string, patch: Partial<Omit<UploadRow, 'id' | 'createdAt'>>) =>
      this.guard(() => this.client.upload.update({ where: { id }, data: patch })),
  };

  /**
   * Translates driver-specific failures into the port's error vocabulary so
   * services never branch on Prisma error codes.
   */
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (isUniqueViolation(error)) throw new DatabaseConflict('unique');
      if ((error as { code?: string }).code === 'P2025') throw new DatabaseNotFound('row');
      throw error;
    }
  }

  readonly audit = {
    lastHash: async (): Promise<string | null> => {
      const row = await this.client.auditLog.findFirst({
        orderBy: { seq: 'desc' },
        select: { hash: true },
      });
      return (row as { hash?: string } | null)?.hash ?? null;
    },
    append: async (data: AuditAppendData): Promise<AuditLogRow> =>
      this.client.auditLog.create({ data }),
    list: async (query: AuditListQuery): Promise<AuditLogRow[]> =>
      this.client.auditLog.findMany({
        where: {
          ...(query.action ? { action: query.action } : {}),
          ...(query.entity ? { entity: query.entity } : {}),
          ...(query.entityId ? { entityId: query.entityId } : {}),
          ...(query.actorId ? { userId: query.actorId } : {}),
          ...(query.actorType ? { actorType: query.actorType } : {}),
          ...(query.from || query.to
            ? {
                createdAt: {
                  ...(query.from ? { gte: query.from } : {}),
                  ...(query.to ? { lte: query.to } : {}),
                },
              }
            : {}),
          ...(query.cursorSeq !== null && query.cursorSeq !== undefined
            ? { seq: { lt: query.cursorSeq } }
            : {}),
        },
        orderBy: { seq: 'desc' },
        take: query.limit,
      }),
    pageAscending: async (afterSeq: bigint | null, limit: number): Promise<AuditLogRow[]> =>
      this.client.auditLog.findMany({
        where: afterSeq === null ? {} : { seq: { gt: afterSeq } },
        orderBy: { seq: 'asc' },
        take: limit,
      }),
    count: async (): Promise<number> => this.client.auditLog.count(),
  };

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

  // ── billing and payments ────────────────────────────────────────────

  readonly refundsApi = {
    create: async (data: RefundCreateData) =>
      mapRefund(await this.guard(() => this.client.refund.create({ data }))),
    byId: async (id: string) => {
      const row = await this.client.refund.findUnique({ where: { id } });
      return row ? mapRefund(row) : null;
    },
    listByPayment: async (paymentId: string) =>
      (
        await this.client.refund.findMany({ where: { paymentId }, orderBy: { createdAt: 'asc' } })
      ).map(mapRefund),
    update: async (id: string, patch: RefundUpdateData) =>
      mapRefund(await this.guard(() => this.client.refund.update({ where: { id }, data: patch }))),
  };

  readonly billEmailsApi = {
    create: async (data: BillEmailCreateData) =>
      (await this.guard(() => this.client.billEmail.create({ data }))) as BillEmailRow,
    byId: async (id: string) => this.client.billEmail.findUnique({ where: { id } }),
    listByBill: async (billId: string) =>
      this.client.billEmail.findMany({ where: { billId }, orderBy: { createdAt: 'desc' } }),
    countBySessionSince: async (sessionId: string, since: Date) =>
      this.client.billEmail.count({ where: { sessionId, createdAt: { gte: since } } }),
    countByDeviceSince: async (deviceKey: string, since: Date) =>
      this.client.billEmail.count({ where: { deviceKey, createdAt: { gte: since } } }),
    countSince: async (since: Date) =>
      this.client.billEmail.count({ where: { createdAt: { gte: since } } }),
    claimDue: async (now: Date, leaseUntil: Date, limit: number) => {
      // Find candidates, then claim each with a conditional update: an update that
      // matches no row means another worker took it, so it is not ours to send.
      const candidates = await this.client.billEmail.findMany({
        where: {
          status: 'QUEUED',
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
      const claimed: BillEmailRow[] = [];
      for (const candidate of candidates) {
        const result = await this.client.billEmail.updateMany({
          where: {
            id: candidate.id,
            status: 'QUEUED',
            OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
          },
          data: { nextAttemptAt: leaseUntil },
        });
        if (result.count === 1) claimed.push({ ...candidate, nextAttemptAt: leaseUntil });
      }
      return claimed;
    },
    listByStatus: async (status: BillEmailRow['status'], limit: number) =>
      this.client.billEmail.findMany({
        where: { status },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    update: async (id: string, patch: Partial<Omit<BillEmailRow, 'id' | 'createdAt'>>) =>
      this.guard(() => this.client.billEmail.update({ where: { id }, data: patch })),
  };

  readonly reviewsApi = {
    create: async (data: ReviewCreateData) =>
      (await this.guard(() => this.client.review.create({ data }))) as ReviewRow,
    byId: async (id: string) => this.client.review.findUnique({ where: { id } }),
    bySession: async (sessionId: string) =>
      this.client.review.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } }),
    listByStatus: async (status: ReviewRow['status'], limit: number) =>
      this.client.review.findMany({
        where: { status },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    listPublishedForMenuItem: async (menuItemId: string, limit: number) =>
      this.client.review.findMany({
        where: { menuItemId, status: 'PUBLISHED' },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    update: async (id: string, patch: Partial<Omit<ReviewRow, 'id' | 'createdAt'>>) =>
      (await this.guard(() =>
        this.client.review.update({ where: { id }, data: patch }),
      )) as ReviewRow,
  };

  readonly reconciliationApi = {
    forDate: async (businessDate: Date, provider: ReconciliationRow['provider']) => {
      const row = await this.client.reconciliationRun.findFirst({
        where: { businessDate, provider },
      });
      return row ? mapReconciliation(row) : null;
    },
    create: async (data: ReconciliationCreateData) =>
      mapReconciliation(await this.guard(() => this.client.reconciliationRun.create({ data }))),
    update: async (id: string, patch: Partial<Omit<ReconciliationRow, 'id'>>) =>
      mapReconciliation(
        await this.guard(() =>
          this.client.reconciliationRun.update({ where: { id }, data: patch }),
        ),
      ),
    listRecent: async (limit: number) =>
      (
        await this.client.reconciliationRun.findMany({
          orderBy: { startedAt: 'desc' },
          take: limit,
        })
      ).map(mapReconciliation),
  };

  readonly billsApi = {
    create: async (data: BillCreateData) =>
      mapBill(await this.guard(() => this.client.bill.create({ data }))),
    byId: async (id: string) => {
      const row = await this.client.bill.findUnique({ where: { id } });
      return row ? mapBill(row) : null;
    },
    bySession: async (sessionId: string) => {
      const row = await this.client.bill.findUnique({ where: { sessionId } });
      return row ? mapBill(row) : null;
    },
    listByStatus: async (status: BillRow['status'], limit: number) =>
      (
        await this.client.bill.findMany({
          where: { status },
          orderBy: { createdAt: 'asc' },
          take: limit,
        })
      ).map(mapBill),
    update: async (id: string, patch: BillUpdateData) =>
      mapBill(await this.guard(() => this.client.bill.update({ where: { id }, data: patch }))),
  };

  readonly paymentsApi = {
    create: async (data: PaymentCreateData) =>
      mapPayment(await this.guard(() => this.client.payment.create({ data }))),
    byId: async (id: string) => {
      const row = await this.client.payment.findUnique({ where: { id } });
      return row ? mapPayment(row) : null;
    },
    byIdempotencyKey: async (key: string) => {
      const row = await this.client.payment.findUnique({ where: { idempotencyKey: key } });
      return row ? mapPayment(row) : null;
    },
    byGatewayReference: async (reference: string) => {
      const row = await this.client.payment.findFirst({ where: { gatewayReference: reference } });
      return row ? mapPayment(row) : null;
    },
    listSettledBetween: async (from: Date, to: Date, gateway: PaymentRow['gateway']) =>
      (
        await this.client.payment.findMany({
          where: { status: 'SUCCESS', gateway, paidAt: { gte: from, lt: to } },
        })
      ).map(mapPayment),
    listBySession: async (sessionId: string) =>
      (
        await this.client.payment.findMany({ where: { sessionId }, orderBy: { createdAt: 'asc' } })
      ).map(mapPayment),
    listByBill: async (billId: string) =>
      (
        await this.client.payment.findMany({ where: { billId }, orderBy: { createdAt: 'asc' } })
      ).map(mapPayment),
    listExpired: async (now: Date, limit: number) =>
      (
        await this.client.payment.findMany({
          where: { status: { in: ['INITIATED', 'PENDING'] }, expiresAt: { lte: now } },
          take: limit,
        })
      ).map(mapPayment),
    update: async (id: string, patch: PaymentUpdateData) =>
      mapPayment(
        await this.guard(() => this.client.payment.update({ where: { id }, data: patch })),
      ),
  };

  readonly webhookEventsApi = {
    record: async (data: {
      provider: PaymentRow['gateway'];
      externalEventId: string;
      paymentId: string | null;
      payloadHash: string;
      receivedAt: Date;
    }): Promise<boolean> => {
      try {
        await this.client.processedWebhookEvent.create({ data });
        return true;
      } catch (error) {
        // The unique (provider, external_event_id) index is the replay store: a
        // second delivery of the same event loses the insert and is ignored.
        if (isUniqueViolation(error)) return false;
        throw error;
      }
    },
    byEvent: (provider: PaymentRow['gateway'], externalEventId: string) =>
      this.client.processedWebhookEvent.findUnique({
        where: { provider_externalEventId: { provider, externalEventId } },
      }),
    markProcessed: async (id: string, at: Date) => {
      await this.guard(() =>
        this.client.processedWebhookEvent.update({ where: { id }, data: { processedAt: at } }),
      );
    },
  };

  readonly lifecycle = {
    connect: async (): Promise<void> => {
      await this.client.$connect();
    },
    disconnect: async (): Promise<void> => {
      await this.client.$disconnect();
    },
    ping: async (): Promise<boolean> => {
      // A cheap ORM call rather than `SELECT 1`: raw SQL is banned (ADR D-18),
      // and settings.count() exercises the same connection path as real traffic.
      await this.client.restaurantSettings.count();
      return true;
    },
  };

  /** Drop the in-process settings cache (used after an external settings write). */
  invalidateSettingsCache(): void {
    this.settingsCache = null;
  }

  readonly bills = this.billsApi;
  readonly refunds = this.refundsApi;
  readonly billEmails = this.billEmailsApi;
  // ── games (step 6) ──────────────────────────────────────────────────
  readonly gamesApi = {
    list: async () => this.client.game.findMany({ orderBy: { sortOrder: 'asc' } }),
    byCode: async (code: string) => this.client.game.findUnique({ where: { code } }),
    create: async (data: GameCreateData) =>
      (await this.guard(() => this.client.game.create({ data }))) as GameRow,
    update: async (id: string, patch: Partial<Omit<GameRow, 'id' | 'code'>>) =>
      (await this.guard(() => this.client.game.update({ where: { id }, data: patch }))) as GameRow,
  };

  readonly gameRoomsApi = {
    create: async (data: GameRoomCreateData) =>
      (await this.guard(() =>
        this.client.gameRoom.create({
          data: { ...data, status: data.status ?? 'OPEN' },
        }),
      )) as GameRoomRow,
    byCode: async (code: string) => this.client.gameRoom.findUnique({ where: { code } }),
    byId: async (id: string) => this.client.gameRoom.findUnique({ where: { id } }),
    countActiveByTable: async (tableId: string) =>
      this.client.gameRoom.count({
        where: { hostTableId: tableId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      }),
    listByTable: async (tableId: string, limit: number) =>
      this.client.gameRoom.findMany({
        where: { hostTableId: tableId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    update: async (id: string, patch: Partial<Omit<GameRoomRow, 'id' | 'createdAt'>>) =>
      (await this.guard(() =>
        this.client.gameRoom.update({ where: { id }, data: patch }),
      )) as GameRoomRow,
    listStale: async (before: Date, limit: number) =>
      this.client.gameRoom.findMany({
        where: { status: { in: ['OPEN', 'IN_PROGRESS'] }, updatedAt: { lt: before } },
        orderBy: { updatedAt: 'asc' },
        take: limit,
      }),
    listFinishedBetween: async (from: Date, to: Date) =>
      this.client.gameRoom.findMany({
        where: { status: 'FINISHED', endedAt: { gte: from, lte: to } },
      }),
  };

  readonly gamePlayersApi = {
    create: async (data: GamePlayerCreateData) =>
      (await this.guard(() => this.client.gamePlayer.create({ data }))) as GamePlayerRow,
    byRoomAndTable: async (roomId: string, tableId: string) =>
      this.client.gamePlayer.findUnique({ where: { roomId_tableId: { roomId, tableId } } }),
    listByRoom: async (roomId: string) =>
      this.client.gamePlayer.findMany({ where: { roomId }, orderBy: { joinedAt: 'asc' } }),
    listByRooms: async (roomIds: readonly string[]) =>
      this.client.gamePlayer.findMany({ where: { roomId: { in: [...roomIds] } } }),
    update: async (id: string, patch: Partial<Omit<GamePlayerRow, 'id' | 'roomId' | 'tableId'>>) =>
      (await this.guard(() =>
        this.client.gamePlayer.update({ where: { id }, data: patch }),
      )) as GamePlayerRow,
  };

  readonly gameMovesApi = {
    create: async (data: GameMoveCreateData) =>
      (await this.guard(() => this.client.gameMove.create({ data }))) as GameMoveRow,
    listByRoom: async (roomId: string) =>
      this.client.gameMove.findMany({ where: { roomId }, orderBy: { moveNumber: 'asc' } }),
    countByRoom: async (roomId: string) => this.client.gameMove.count({ where: { roomId } }),
  };

  readonly couponsApi = {
    create: async (data: CouponCreateData) =>
      mapCoupon(await this.guard(() => this.client.coupon.create({ data }))),
    byCode: async (code: string) => {
      const row = await this.client.coupon.findUnique({ where: { code } });
      return row ? mapCoupon(row) : null;
    },
    listByTable: async (tableId: string) =>
      (
        await this.client.coupon.findMany({
          where: { issuedToTableId: tableId },
          orderBy: { createdAt: 'desc' },
        })
      ).map(mapCoupon),
    countIssuedToTableSince: async (tableId: string, since: Date) =>
      this.client.coupon.count({ where: { issuedToTableId: tableId, issuedAt: { gte: since } } }),

    // ── prizes (D-44) ─────────────────────────────────────────────────
    // The whole decision runs inside one interactive transaction, so the day's
    // usage it reads is the usage the insert consumes. Two rooms finishing at the
    // same instant cannot both spend the last coupon: the second transaction
    // blocks on the same rows and then sees the first one's insert. The unique
    // index on `issuedForRoomId` is the backstop if the transaction is retried.
    issuePrize: async (input: PrizeIssueInput): Promise<PrizeIssueOutcome> => {
      const day = businessDayRange(input.now);
      return this.client.$transaction(async (tx) => {
        const usage = await this.issuedUsageIn(tx, day.from, day.to);
        const duplicate = await tx.coupon.findFirst({ where: { issuedForRoomId: input.roomId } });
        if (duplicate) {
          return {
            coupon: null,
            reason: 'DUPLICATE',
            usedCount: usage.count,
            usedPaisa: usage.paisa,
          };
        }
        if (
          usage.count >= input.budget.maxCount ||
          usage.paisa + toPaisa(input.maxDiscountAmount) > input.budget.maxPaisa
        ) {
          return { coupon: null, reason: 'BUDGET', usedCount: usage.count, usedPaisa: usage.paisa };
        }

        try {
          const created = await tx.coupon.create({
            data: {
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
            },
          });
          return {
            coupon: mapCoupon(created),
            reason: 'ISSUED',
            usedCount: usage.count,
            usedPaisa: usage.paisa,
          };
        } catch (error) {
          if (isUniqueViolation(error)) {
            return {
              coupon: null,
              reason: 'DUPLICATE',
              usedCount: usage.count,
              usedPaisa: usage.paisa,
            };
          }
          throw error;
        }
      });
    },

    redeemOnBill: async (input: {
      code: string;
      billId: string;
      sessionId: string;
      now: Date;
    }): Promise<CouponRedeemOutcome> =>
      this.client.$transaction(async (tx) => {
        const rawCoupon = await tx.coupon.findUnique({ where: { code: input.code } });
        if (!rawCoupon) return { ok: false, reason: 'NOT_FOUND' } as const;
        const coupon = mapCoupon(rawCoupon);
        if (!coupon.issuedToSessionId || coupon.issuedToSessionId !== input.sessionId) {
          return { ok: false, reason: 'NOT_YOURS' } as const;
        }
        if (coupon.redeemedAt) return { ok: false, reason: 'ALREADY_USED' } as const;
        if (!isCouponValidAt(coupon, input.now)) return { ok: false, reason: 'EXPIRED' } as const;

        const rawBill = await tx.bill.findUnique({ where: { id: input.billId } });
        if (!rawBill) return { ok: false, reason: 'NOT_FOUND' } as const;
        const bill = mapBill(rawBill);
        if (bill.sessionId !== input.sessionId) return { ok: false, reason: 'NOT_FOUND' } as const;
        if (bill.status !== 'OPEN' && bill.status !== 'REQUESTED') {
          return { ok: false, reason: 'BILL_NOT_OPEN' } as const;
        }
        if (bill.couponId && bill.couponId !== coupon.id) {
          return { ok: false, reason: 'ALREADY_USED' } as const;
        }

        const subtotalPaisa = toPaisa(bill.subtotal);
        if (!meetsMinimumBill(coupon, subtotalPaisa)) {
          return { ok: false, reason: 'BELOW_MINIMUM' } as const;
        }

        // Claim the coupon with a predicate the database evaluates, so a second
        // till tab holding the same code loses the race instead of double-spending.
        const claim = await tx.coupon.updateMany({
          where: {
            id: coupon.id,
            redeemedAt: null,
            reversedAt: null,
            isActive: true,
            issuedToSessionId: input.sessionId,
          },
          data: { redeemedAt: input.now, redeemedOnBillId: input.billId, isActive: false },
        });
        if (claim.count !== 1) return { ok: false, reason: 'ALREADY_USED' } as const;

        const discountPaisa = couponDiscountPaisa(coupon, subtotalPaisa);
        const totals = computeBill({
          subtotal: bill.subtotal,
          vatPercent: bill.vatPercent,
          serviceChargePercent: bill.serviceChargePercent,
          discountAmount: fromPaisa(discountPaisa),
        });
        const updatedBill = await tx.bill.update({
          where: { id: input.billId },
          data: {
            couponId: coupon.id,
            discountAmount: totals.discountAmount,
            vatAmount: totals.vatAmount,
            serviceChargeAmount: totals.serviceChargeAmount,
            total: totals.total,
          },
        });
        const claimed = await tx.coupon.findUnique({ where: { id: coupon.id } });
        return {
          ok: true,
          coupon: mapCoupon(claimed as RawCoupon),
          bill: mapBill(updatedBill),
          discountPaisa,
        };
      }),

    reverseForBill: async (billId: string, now: Date) => {
      const row = await this.client.coupon.findFirst({
        where: { redeemedOnBillId: billId, reversedAt: null },
      });
      if (!row) return null;
      const result = await this.client.coupon.updateMany({
        where: { id: row.id, reversedAt: null },
        data: { reversedAt: now, isActive: false },
      });
      if (result.count !== 1) return null;
      const reversed = await this.client.coupon.findUnique({ where: { id: row.id } });
      return reversed ? mapCoupon(reversed) : null;
    },

    issuedBetween: async (from: Date, to: Date) => this.issuedUsageIn(this.client, from, to),
  };

  /** Issued prizes in a window, and their worst-case value in paisa. */
  private async issuedUsageIn(
    client: PrismaClientLike,
    from: Date,
    to: Date,
  ): Promise<{ count: number; paisa: number }> {
    const rows = await client.coupon.findMany({
      where: { issuedAt: { gte: from, lt: to } },
      select: { maxDiscountAmount: true },
    });
    return {
      count: rows.length,
      paisa: rows.reduce((sum, row) => sum + toPaisa(money(row.maxDiscountAmount)), 0),
    };
  }

  // ── analytics (step 6) ──────────────────────────────────────────────
  // Every read is bounded by a closed time window; the service caps the window
  // length before it ever reaches here, so these queries cannot walk the table.
  readonly analyticsApi = {
    ordersBetween: async (from: Date, to: Date) => {
      const rows = await this.client.order.findMany({
        where: { placedAt: { gte: from, lte: to } },
        include: { items: { include: { addOns: true } } },
        orderBy: { placedAt: 'asc' },
      });
      return rows.map((row) => mapOrder(row));
    },
    paymentsSettledBetween: async (from: Date, to: Date) =>
      (
        await this.client.payment.findMany({
          where: { status: 'SUCCESS', paidAt: { gte: from, lte: to } },
          orderBy: { paidAt: 'asc' },
        })
      ).map(mapPayment),
    refundsProcessedBetween: async (from: Date, to: Date) =>
      (
        await this.client.refund.findMany({
          where: { status: 'PROCESSED', processedAt: { gte: from, lte: to } },
        })
      ).map(mapRefund),
    sessionsBetween: async (from: Date, to: Date) =>
      this.client.tableSession.findMany({
        where: { startedAt: { gte: from, lte: to } },
        orderBy: { startedAt: 'asc' },
      }),
    reviewsBetween: async (from: Date, to: Date) =>
      this.client.review.findMany({
        where: { createdAt: { gte: from, lte: to } },
        orderBy: { createdAt: 'asc' },
      }),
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
}

/** Insert payload for the singleton row, derived from the shared defaults. */
function prismaSettingsDefaults(): Record<string, unknown> {
  const defaults = defaultSettings();
  const { id: _id, updatedAt: _updatedAt, ...rest } = defaults;
  return rest;
}
