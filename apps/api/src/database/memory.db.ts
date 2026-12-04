import { randomUUID } from 'node:crypto';
import { StaffRole } from '@qrdining/shared';
import { defaultSettings } from '../settings/defaults';
import { DatabaseConflict, DatabaseNotFound } from './errors';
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
  readonly lifecycle = this.lifecycleApi;
}

function clone<T>(value: T | undefined): T {
  if (value === undefined) return value as unknown as T;
  return structuredClone(value);
}
