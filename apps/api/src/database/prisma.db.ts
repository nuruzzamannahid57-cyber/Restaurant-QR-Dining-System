import { createRequire } from 'node:module';
import { toMoneyString } from '@qrdining/shared';
import { defaultSettings } from '../settings/defaults';
import { Db, AuditListQuery, UserListQuery } from './db.port';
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
  $connect(): Promise<void>;
  $disconnect(): Promise<void>;
}

type Decimalish = string | number | { toString(): string };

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
  'vatPercent' | 'serviceChargePercent' | 'largeCashMfaThreshold' | 'dualControlRefundThreshold'
> {
  vatPercent: Decimalish;
  serviceChargePercent: Decimalish;
  largeCashMfaThreshold: Decimalish;
  dualControlRefundThreshold: Decimalish;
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
    vatPercent: decimalString(raw.vatPercent),
    serviceChargePercent: decimalString(raw.serviceChargePercent),
    largeCashMfaThreshold: money(raw.largeCashMfaThreshold),
    dualControlRefundThreshold: money(raw.dualControlRefundThreshold),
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
}

/** Insert payload for the singleton row, derived from the shared defaults. */
function prismaSettingsDefaults(): Record<string, unknown> {
  const defaults = defaultSettings();
  const { id: _id, updatedAt: _updatedAt, ...rest } = defaults;
  return rest;
}
