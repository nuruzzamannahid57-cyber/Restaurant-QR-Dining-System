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
