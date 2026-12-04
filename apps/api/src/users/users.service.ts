import { Inject, Injectable } from '@nestjs/common';
import { StaffRole } from '@qrdining/shared';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { UserRow } from '../database/db.types';
import { ApiError } from '../common/problem';
import { Paginated } from '@qrdining/shared';
import { decodeCursor, encodeCursor, parseLimit } from '../common/pagination';
import { AuditService } from '../audit/audit.service';
import { PasswordService } from '../auth/password.service';
import { MfaService } from '../auth/mfa.service';
import { AuthService } from '../auth/auth.service';
import { CreateUserBody, ListUsersQuery, UpdateUserBody } from './dto';
import { StaffUserView, toStaffUserView } from './user.view';

export interface ActingStaff {
  readonly id: string;
  readonly role: StaffRole;
}

/**
 * Staff account administration.
 *
 * Two rules are enforced here rather than in the database, because they need a
 * second read: you cannot remove the last active administrator (nobody left to
 * fix it), and you cannot quietly change your own role or deactivate yourself
 * (the "escape hatch" pattern behind most insider incidents). Both are audited.
 */
@Injectable()
export class UsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly passwords: PasswordService,
    private readonly mfa: MfaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

  async list(query: ListUsersQuery): Promise<Paginated<StaffUserView>> {
    const limit = parseLimit(query.limit);
    const rows = await this.db.users.list({
      role: query.role,
      search: query.search,
      cursorId: decodeCursor(query.cursor)?.id ?? null,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    return {
      data: page.map(toStaffUserView),
      nextCursor:
        rows.length > limit ? encodeCursor({ id: (page[page.length - 1] as UserRow).id }) : null,
    };
  }

  /** Lookup used by the seed script; returns null instead of throwing. */
  async findByEmail(email: string): Promise<StaffUserView | null> {
    const user = await this.db.users.byEmail(email);
    return user ? toStaffUserView(user) : null;
  }

  async get(id: string): Promise<StaffUserView> {
    const user = await this.db.users.byId(id);
    if (!user) throw new ApiError('NOT_FOUND', 'No such staff account.');
    return toStaffUserView(user);
  }

  /**
   * Create a staff account.
   *
   * `actor` is null only for system-initiated creation (the seed script), which
   * is recorded as a SYSTEM audit event rather than attributed to a person who
   * did not do it — and which would otherwise need a fake user id that a real
   * database rejects on the audit foreign key.
   */
  async create(actor: ActingStaff | null, body: CreateUserBody): Promise<StaffUserView> {
    const existing = await this.db.users.byEmail(body.email);
    if (existing)
      throw new ApiError('EMAIL_ALREADY_EXISTS', 'An account with this email already exists.');

    const validation = await this.passwords.validate(body.password, {
      email: body.email,
      name: body.name,
    });
    if (!validation.ok) {
      throw new ApiError('PASSWORD_POLICY_VIOLATION', validation.problems.join('; '), {
        errors: validation.problems.map((message) => ({ path: 'password', message })),
      });
    }

    const settings = await this.db.settings.get();
    const graceHours = settings.mfaEnrolmentGraceHours;
    const now = new Date();
    const passwordHash = await this.passwords.hash(body.password);
    const user = await this.db.users.create({
      email: body.email,
      name: body.name,
      phone: body.phone ?? null,
      role: body.role,
      isActive: true,
      passwordHash,
      passwordChangedAt: now,
      lastLoginAt: null,
      failedLoginCount: 0,
      lockedUntil: null,
      // TOTP is mandatory for every staff role (D-09); the grace window is the
      // only reason a password alone can open a session, and it dies at 0 hours.
      mfaEnabled: false,
      mfaRequired: true,
      mfaSecretEncrypted: null,
      mfaEnrolledAt: null,
      mfaLastUsedAt: null,
      mfaLastUsedStep: null,
      mfaGraceEndsAt: new Date(now.getTime() + graceHours * 60 * 60 * 1000),
    });

    await this.audit.record({
      action: 'user.created',
      entity: 'User',
      entityId: user.id,
      actorId: actor?.id ?? null,
      actorType: actor ? 'STAFF' : 'SYSTEM',
      after: {
        email: user.email,
        name: user.name,
        role: user.role,
        mfaGraceEndsAt: user.mfaGraceEndsAt,
      },
    });
    return toStaffUserView(user);
  }

  async update(actor: ActingStaff, id: string, body: UpdateUserBody): Promise<StaffUserView> {
    const target = await this.db.users.byId(id);
    if (!target) throw new ApiError('NOT_FOUND', 'No such staff account.');

    if (actor.id === id) {
      if (body.role !== undefined && body.role !== target.role) {
        throw new ApiError('SELF_ACTION_FORBIDDEN', 'You cannot change your own role.');
      }
      if (body.isActive === false) {
        throw new ApiError('SELF_ACTION_FORBIDDEN', 'You cannot deactivate your own account.');
      }
    }

    const demoting = target.role === 'ADMIN' && body.role !== undefined && body.role !== 'ADMIN';
    const deactivating = target.role === 'ADMIN' && body.isActive === false;
    if (demoting || deactivating) {
      const remaining = await this.db.users.countActiveByRole('ADMIN');
      if (remaining <= 1) {
        throw new ApiError(
          'LAST_ADMIN',
          'This is the last active administrator; promote another one first.',
        );
      }
    }

    const before = {
      name: target.name,
      phone: target.phone,
      role: target.role,
      isActive: target.isActive,
    };
    const updated = await this.db.users.update(id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.phone !== undefined ? { phone: body.phone ?? null } : {}),
      ...(body.role !== undefined ? { role: body.role } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });

    await this.audit.record({
      action:
        body.role !== undefined && body.role !== target.role ? 'user.role_changed' : 'user.updated',
      entity: 'User',
      entityId: id,
      actorId: actor.id,
      before,
      after: {
        name: updated.name,
        phone: updated.phone,
        role: updated.role,
        isActive: updated.isActive,
      },
    });

    // A role change or deactivation must not leave live sessions behind.
    if ((body.role !== undefined && body.role !== target.role) || body.isActive === false) {
      await this.db.refreshTokens.revokeAllForUser(id, 'role_or_state_changed');
    }
    return toStaffUserView(updated);
  }

  /**
   * Reset an account's second factor. This is the recovery path for a lost phone,
   * so it is step-up protected, audited, and it re-opens a (bounded) grace window
   * rather than leaving the account locked out of the restaurant's dinner service.
   */
  async resetMfa(actor: ActingStaff, id: string): Promise<StaffUserView> {
    if (actor.id === id) {
      throw new ApiError('SELF_ACTION_FORBIDDEN', 'Ask another administrator to reset your MFA.');
    }
    const target = await this.db.users.byId(id);
    if (!target) throw new ApiError('NOT_FOUND', 'No such staff account.');

    const settings = await this.db.settings.get();
    const graceEndsAt = new Date(Date.now() + settings.mfaEnrolmentGraceHours * 60 * 60 * 1000);
    await this.mfa.clearEnrolment(id, graceEndsAt);
    await this.db.refreshTokens.revokeAllForUser(id, 'mfa_reset');
    await this.audit.record({
      action: 'user.mfa_reset',
      entity: 'User',
      entityId: id,
      actorId: actor.id,
      before: { mfaEnabled: target.mfaEnabled, mfaEnrolledAt: target.mfaEnrolledAt },
      after: { mfaEnabled: false, mfaGraceEndsAt: graceEndsAt },
    });
    return this.get(id);
  }

  async resetPassword(actor: ActingStaff, id: string, newPassword: string): Promise<void> {
    await this.auth.resetPasswordByAdmin(actor, id, newPassword);
  }

  async unlock(actor: ActingStaff, id: string): Promise<StaffUserView> {
    const target = await this.db.users.byId(id);
    if (!target) throw new ApiError('NOT_FOUND', 'No such staff account.');
    await this.db.users.update(id, { failedLoginCount: 0, lockedUntil: null });
    await this.audit.record({
      action: 'user.unlock',
      entity: 'User',
      entityId: id,
      actorId: actor.id,
      before: { failedLoginCount: target.failedLoginCount, lockedUntil: target.lockedUntil },
      after: { failedLoginCount: 0, lockedUntil: null },
    });
    return this.get(id);
  }

  async sessions(id: string): Promise<
    {
      id: string;
      deviceLabel: string | null;
      ip: string | null;
      lastUsedAt: string | null;
      createdAt: string;
    }[]
  > {
    const rows = await this.db.refreshTokens.listActiveByUser(id);
    return rows.map((row) => ({
      id: row.id,
      deviceLabel: row.deviceLabel,
      ip: row.ip,
      lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    }));
  }
}
