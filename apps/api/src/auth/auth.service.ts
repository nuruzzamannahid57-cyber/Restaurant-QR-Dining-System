import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { StaffRole } from '@qrdining/shared';
import { AppConfigService } from '../config/config.module';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { UserRow } from '../database/db.types';
import { ApiError } from '../common/problem';
import { AppLogger } from '../logging/logger.module';
import { AuditService } from '../audit/audit.service';
import { toStaffUserView, StaffUserView } from '../users/user.view';
import { LockoutService } from './lockout.service';
import { MfaService } from './mfa.service';
import { PasswordService } from './password.service';
import { StepUpPurpose, TokenService } from './token.service';
import { MemoryTtlStore, TtlStore } from '../rate-limit/rate-limit.store';
import { JwtError } from './jwt';
import { MFA_CHALLENGE_MAX_ATTEMPTS } from './auth.constants';

export const CHALLENGE_STORE = Symbol('MFA_CHALLENGE_STORE');

export interface SessionView {
  readonly id: string;
  readonly deviceLabel: string | null;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly expiresAt: string;
  /** True for the session that owns the request's refresh cookie. */
  readonly current: boolean;
}

export interface RequestMeta {
  readonly ip: string | null;
  readonly userAgent: string | null;
}

export interface IssuedSession {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly csrfToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
  readonly user: StaffUserView;
}

export type LoginOutcome =
  | { readonly kind: 'session'; readonly session: IssuedSession }
  | {
      readonly kind: 'challenge';
      readonly challengeId: string;
      readonly expiresAt: Date;
      readonly enrolmentRequired: boolean;
      readonly graceEndsAt: Date | null;
    };

/**
 * Authentication and session lifecycle (D-09, D-10, D-11).
 *
 * Deliberately explicit rather than a Passport strategy: every branch that can
 * issue a token is visible in this file, and the order of checks (lockout →
 * password → MFA → session) is the order a reviewer can reason about.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CHALLENGE_STORE) private readonly challenges: TtlStore,
    private readonly config: AppConfigService,
    private readonly tokens: TokenService,
    private readonly passwords: PasswordService,
    private readonly mfa: MfaService,
    private readonly lockout: LockoutService,
    private readonly audit: AuditService,
    private readonly logger: AppLogger,
  ) {}

  // ────────────────────────────── login ──────────────────────────────

  async login(
    input: { email: string; password: string },
    meta: RequestMeta,
  ): Promise<LoginOutcome> {
    const email = input.email.trim().toLowerCase();
    const user = await this.db.users.byEmail(email);
    const now = Date.now();

    if (!user) {
      // Same cost as a real verification, so timing does not reveal the account.
      await this.passwords.verifyAgainstDummy(input.password);
      await this.audit.record({
        action: 'auth.login_failed',
        entity: 'User',
        entityId: null,
        actorType: 'SYSTEM',
        metadata: { reason: 'unknown_account', account: await this.fingerprintAccount(email) },
      });
      throw invalidCredentials();
    }

    if (this.lockout.isLocked(user.lockedUntil, now)) {
      const retryAfter = this.lockout.retryAfterSeconds(user.lockedUntil, now);
      await this.audit.record({
        action: 'auth.login_blocked',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { reason: 'account_locked', retryAfterSeconds: retryAfter },
      });
      this.logger.security('login attempt against locked account', { userId: user.id });
      throw new ApiError('ACCOUNT_LOCKED', 'Account is temporarily locked. Try again later.', {
        headers: { 'Retry-After': String(retryAfter) },
      });
    }

    const passwordOk = await this.passwords.verify(user.passwordHash, input.password);

    if (!passwordOk) {
      await this.recordFailedPassword(user, meta);
      throw invalidCredentials();
    }

    if (!user.isActive) {
      await this.audit.record({
        action: 'auth.login_failed',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { reason: 'inactive_account' },
      });
      throw invalidCredentials();
    }

    // Correct password: clear the counter, then decide the second factor.
    if (user.failedLoginCount > 0 || user.lockedUntil !== null) {
      await this.db.users.update(user.id, { failedLoginCount: 0, lockedUntil: null });
    }
    if (this.passwords.needsRehash(user.passwordHash)) {
      const rehashed = await this.passwords.hash(input.password);
      await this.db.users.update(user.id, { passwordHash: rehashed });
      this.logger.info('password rehashed with current argon2 parameters', { userId: user.id });
    }

    await this.audit.record({
      action: 'auth.password_verified',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
    });

    // TOTP is mandatory for every staff role (D-09).
    if (this.mfa.isEnrolled(user)) {
      const challenge = this.tokens.issueMfaChallenge(user, { enrolmentRequired: false });
      return {
        kind: 'challenge',
        challengeId: challenge.token,
        expiresAt: challenge.expiresAt,
        enrolmentRequired: false,
        graceEndsAt: null,
      };
    }

    if (this.mfa.isGraceActive(user)) {
      const challenge = this.tokens.issueMfaChallenge(user, { enrolmentRequired: true });
      return {
        kind: 'challenge',
        challengeId: challenge.token,
        expiresAt: challenge.expiresAt,
        enrolmentRequired: true,
        graceEndsAt: user.mfaGraceEndsAt,
      };
    }

    await this.audit.record({
      action: 'auth.login_denied',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
      metadata: { reason: 'mfa_enrolment_required' },
    });
    throw new ApiError(
      'MFA_ENROLMENT_REQUIRED',
      'Two-factor authentication must be set up before this account can sign in. Ask an administrator to reset your enrolment.',
    );
  }

  /**
   * A failed password costs the account a strike; at the threshold the account
   * locks with exponential backoff, regardless of which address the attempt came
   * from (D-11). The response is still the generic 401 — the lock only becomes
   * visible on the next attempt, which is when it is useful.
   */
  private async recordFailedPassword(user: UserRow, meta: RequestMeta): Promise<void> {
    const failedLoginCount = user.failedLoginCount + 1;
    const next = this.lockout.nextState(failedLoginCount);
    await this.db.users.update(user.id, {
      failedLoginCount,
      lockedUntil: next.lockedUntil,
    });
    await this.audit.record({
      action: 'auth.login_failed',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
      ip: meta.ip,
      userAgent: meta.userAgent,
      metadata: {
        reason: 'bad_password',
        failedLoginCount,
        lockedForSeconds: next.retryAfterSeconds,
      },
    });
    if (next.lockedUntil) {
      this.logger.security('account locked after repeated failures', {
        userId: user.id,
        failedLoginCount,
        lockedForSeconds: next.retryAfterSeconds,
      });
      await this.audit.record({
        action: 'auth.account_locked',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { failedLoginCount, lockedForSeconds: next.retryAfterSeconds },
      });
    }
  }

  // ────────────────────────────── MFA verify ──────────────────────────────

  async verifyMfa(
    input: { challengeId: string; code: string },
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    let claims: { sub: string; jti: string; enrolmentRequired: boolean };
    try {
      claims = this.tokens.verifyMfaChallenge(input.challengeId);
    } catch (error) {
      if (error instanceof JwtError) {
        throw new ApiError(
          'MFA_CHALLENGE_INVALID',
          'This sign-in attempt has expired. Start again.',
        );
      }
      throw error;
    }

    const attemptKey = `mfa:attempts:${claims.jti}`;
    const attempts = this.challenges.get<number>(attemptKey) ?? 0;
    if (attempts >= MFA_CHALLENGE_MAX_ATTEMPTS) {
      throw new ApiError('MFA_CHALLENGE_INVALID', 'Too many incorrect codes. Start again.');
    }

    const user = await this.db.users.byId(claims.sub);
    if (!user || !user.isActive) throw invalidCredentials();
    if (!this.mfa.isEnrolled(user)) {
      throw new ApiError(
        'MFA_NOT_ENROLLED',
        'This account has not finished setting up two-factor authentication.',
      );
    }

    const isRecoveryCode =
      input.code.replace(/[^A-Za-z2-7]/g, '').length === 12 && !/^\d{6}$/.test(input.code);
    let verified = false;
    if (isRecoveryCode) {
      verified = await this.mfa.consumeRecoveryCode(user.id, input.code);
      if (!verified) this.challenges.increment(attemptKey, 5 * 60 * 1000);
      await this.audit.record({
        action: verified ? 'auth.mfa_recovery_used' : 'auth.mfa_failed',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { method: 'recovery_code' },
      });
      if (!verified)
        throw new ApiError('RECOVERY_CODE_INVALID', 'That recovery code is not valid.');
    } else {
      const result = await this.mfa.verifyLoginCode(user, input.code);
      verified = result.ok;
      if (!verified) this.challenges.increment(attemptKey, 5 * 60 * 1000);
      await this.audit.record({
        action: verified ? 'auth.mfa_verified' : 'auth.mfa_failed',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { method: 'totp' },
      });
      if (!verified) throw new ApiError('MFA_CODE_INVALID', 'That code is not valid.');
    }

    this.challenges.delete(attemptKey);

    const fresh = (await this.db.users.byId(user.id)) ?? user;
    await this.db.users.update(user.id, {
      lastLoginAt: new Date(),
      failedLoginCount: 0,
      lockedUntil: null,
    });
    const session = await this.issueSession(fresh, meta, randomUUID());
    await this.audit.record({
      action: 'auth.login_succeeded',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
      metadata: { method: 'password+totp' },
    });
    return session;
  }

  // ────────────────────────────── sessions ──────────────────────────────

  private async issueSession(
    user: UserRow,
    meta: RequestMeta,
    familyId: string,
  ): Promise<IssuedSession> {
    const { token, hash } = this.tokens.generateRefreshToken();
    const expiresAt = new Date(Date.now() + this.config.all.refreshTokenTtlSeconds * 1000);
    await this.db.refreshTokens.create({
      userId: user.id,
      tokenHash: hash,
      familyId,
      expiresAt,
      lastUsedAt: null,
      revokedAt: null,
      revokedReason: null,
      userAgent: meta.userAgent,
      ip: meta.ip,
      deviceLabel: deviceLabelFrom(meta.userAgent),
    });
    const access = this.tokens.issueAccessToken(user);
    return {
      accessToken: access.token,
      expiresIn: access.expiresIn,
      csrfToken: this.tokens.generateCsrfToken(),
      refreshToken: token,
      refreshExpiresAt: expiresAt,
      user: toStaffUserView(user),
    };
  }

  async refresh(rawToken: string | undefined, meta: RequestMeta): Promise<IssuedSession> {
    if (!rawToken) throw new ApiError('REFRESH_TOKEN_INVALID', 'No session to refresh.');

    const hash = this.tokens.hashRefreshToken(rawToken);
    const row = await this.db.refreshTokens.byHash(hash);
    if (!row) throw new ApiError('REFRESH_TOKEN_INVALID', 'Session is no longer valid.');

    if (row.revokedAt !== null) {
      // Reuse of a rotated token: someone has a copy. Kill the whole family.
      await this.db.refreshTokens.revokeFamily(row.familyId, 'reuse_detected');
      await this.audit.record({
        action: 'auth.refresh_reuse_detected',
        entity: 'RefreshToken',
        entityId: row.id,
        actorId: row.userId,
        metadata: { familyId: row.familyId },
      });
      this.logger.security('refresh token reuse detected', {
        userId: row.userId,
        familyId: row.familyId,
      });
      throw new ApiError('REFRESH_REUSE_DETECTED', 'Session was already rotated. Sign in again.');
    }

    if (row.expiresAt.getTime() <= Date.now()) {
      await this.db.refreshTokens.update(row.id, {
        revokedAt: new Date(),
        revokedReason: 'expired',
      });
      throw new ApiError('REFRESH_TOKEN_INVALID', 'Session expired. Sign in again.');
    }

    const user = await this.db.users.byId(row.userId);
    if (!user || !user.isActive) {
      await this.db.refreshTokens.revokeAllForUser(row.userId, 'account_inactive');
      throw new ApiError('REFRESH_TOKEN_INVALID', 'Session is no longer valid.');
    }

    if (user.passwordChangedAt.getTime() > row.createdAt.getTime()) {
      await this.db.refreshTokens.revokeAllForUser(user.id, 'password_changed');
      await this.audit.record({
        action: 'auth.session_revoked',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { reason: 'password_changed' },
      });
      throw new ApiError('REFRESH_TOKEN_INVALID', 'Password changed. Sign in again.');
    }

    await this.db.refreshTokens.update(row.id, {
      revokedAt: new Date(),
      revokedReason: 'rotated',
      lastUsedAt: new Date(),
    });
    const session = await this.issueSession(user, meta, row.familyId);
    await this.audit.record({
      action: 'auth.refreshed',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
      metadata: { familyId: row.familyId },
    });
    return session;
  }

  async logout(rawToken: string | undefined, userId: string | null): Promise<void> {
    if (rawToken) {
      const row = await this.db.refreshTokens.byHash(this.tokens.hashRefreshToken(rawToken));
      if (row) {
        await this.db.refreshTokens.revokeFamily(row.familyId, 'logout');
        await this.audit.record({
          action: 'auth.logout',
          entity: 'User',
          entityId: row.userId,
          actorId: row.userId,
          metadata: { familyId: row.familyId },
        });
        return;
      }
    }
    if (userId) {
      await this.audit.record({
        action: 'auth.logout',
        entity: 'User',
        entityId: userId,
        actorId: userId,
      });
    }
  }

  async logoutAll(userId: string): Promise<number> {
    const revoked = await this.db.refreshTokens.revokeAllForUser(userId, 'logout_all');
    await this.audit.record({
      action: 'auth.logout_all',
      entity: 'User',
      entityId: userId,
      actorId: userId,
      metadata: { revoked },
    });
    return revoked;
  }

  /**
   * The caller's own live sessions.
   *
   * Scoped by `userId` on the server (never by a client-supplied filter), and the
   * refresh token value itself is never returned — only its label, times and id.
   */
  async listSessions(userId: string, refreshToken?: string): Promise<SessionView[]> {
    const rows = await this.db.refreshTokens.listActiveByUser(userId);
    const currentHash = refreshToken ? this.tokens.hashRefreshToken(refreshToken) : null;
    const now = Date.now();
    return rows
      .filter((row) => row.revokedAt === null && row.expiresAt.getTime() > now)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((row) => ({
        id: row.id,
        deviceLabel: row.deviceLabel,
        ip: row.ip,
        userAgent: row.userAgent,
        createdAt: row.createdAt.toISOString(),
        lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
        expiresAt: row.expiresAt.toISOString(),
        current: currentHash !== null && row.tokenHash === currentHash,
      }));
  }

  /** Revoke one of the caller's sessions (the whole rotation family). */
  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const rows = await this.db.refreshTokens.listActiveByUser(userId);
    const row = rows.find((candidate) => candidate.id === sessionId);
    // Not found and "belongs to someone else" are the same answer: no probing.
    if (!row) throw new ApiError('NOT_FOUND', 'No such session.');

    const revoked = await this.db.refreshTokens.revokeFamily(row.familyId, 'user_revoked');
    await this.audit.record({
      action: 'auth.session_revoked',
      entity: 'RefreshToken',
      entityId: row.id,
      actorId: userId,
      metadata: { familyId: row.familyId, revoked },
    });
  }

  async me(userId: string): Promise<StaffUserView> {
    const user = await this.db.users.byId(userId);
    if (!user) throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');
    return toStaffUserView(user);
  }

  // ────────────────────────────── password ──────────────────────────────

  async changePassword(
    userId: string,
    input: { currentPassword: string; newPassword: string },
  ): Promise<void> {
    const user = await this.db.users.byId(userId);
    if (!user) throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');

    if (!(await this.passwords.verify(user.passwordHash, input.currentPassword))) {
      await this.audit.record({
        action: 'auth.password_change_failed',
        entity: 'User',
        entityId: userId,
        actorId: userId,
        metadata: { reason: 'bad_current_password' },
      });
      throw invalidCredentials('Current password is incorrect.');
    }
    if (input.currentPassword === input.newPassword) {
      throw new ApiError('PASSWORD_REUSE_NOT_ALLOWED', 'Choose a password you have not used here.');
    }

    const validation = await this.passwords.validate(input.newPassword, {
      email: user.email,
      name: user.name,
    });
    if (!validation.ok) {
      throw new ApiError('PASSWORD_POLICY_VIOLATION', validation.problems.join('; '), {
        errors: validation.problems.map((message) => ({ path: 'newPassword', message })),
      });
    }

    const passwordHash = await this.passwords.hash(input.newPassword);
    await this.db.users.update(userId, { passwordHash, passwordChangedAt: new Date() });
    const revoked = await this.db.refreshTokens.revokeAllForUser(userId, 'password_changed');
    await this.audit.record({
      action: 'auth.password_changed',
      entity: 'User',
      entityId: userId,
      actorId: userId,
      metadata: { sessionsRevoked: revoked },
    });
  }

  // ────────────────────────────── step-up ──────────────────────────────

  async stepUp(
    userId: string,
    input: { password: string; totp?: string | null; purpose: StepUpPurpose },
  ): Promise<{ stepUpToken: string; expiresIn: number; purpose: StepUpPurpose }> {
    const user = await this.db.users.byId(userId);
    if (!user || !user.isActive) throw invalidCredentials();

    if (this.lockout.isLocked(user.lockedUntil)) {
      throw new ApiError('ACCOUNT_LOCKED', 'Account is temporarily locked.', {
        headers: { 'Retry-After': String(this.lockout.retryAfterSeconds(user.lockedUntil)) },
      });
    }

    if (!(await this.passwords.verify(user.passwordHash, input.password))) {
      await this.recordFailedPassword(user, { ip: null, userAgent: null });
      throw invalidCredentials();
    }

    if (!this.mfa.isEnrolled(user)) {
      throw new ApiError(
        'MFA_ENROLMENT_REQUIRED',
        'Set up two-factor authentication before performing this action.',
      );
    }
    const codeOk = input.totp ? this.mfa.verifyStepUpCode(user, input.totp) : false;
    if (!codeOk) {
      await this.audit.record({
        action: 'auth.step_up_failed',
        entity: 'User',
        entityId: user.id,
        actorId: user.id,
        metadata: { purpose: input.purpose, reason: 'bad_totp' },
      });
      throw new ApiError('STEP_UP_INVALID', 'A valid authenticator code is required.');
    }

    const issued = this.tokens.issueStepUpToken(user.id, input.purpose);
    await this.audit.record({
      action: 'auth.step_up',
      entity: 'User',
      entityId: user.id,
      actorId: user.id,
      metadata: { purpose: input.purpose },
    });
    return { stepUpToken: issued.token, expiresIn: issued.expiresIn, purpose: input.purpose };
  }

  // ────────────────────────────── MFA enrolment ──────────────────────────────

  async startEnrolment(userId: string): Promise<{ otpauthUri: string; expiresAt: Date }> {
    const user = await this.db.users.byId(userId);
    if (!user) throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');
    if (this.mfa.isEnrolled(user)) {
      throw new ApiError('MFA_ALREADY_ENROLLED', 'Two-factor authentication is already enabled.');
    }
    const start = await this.mfa.startEnrolment(user);
    await this.audit.record({
      action: 'auth.mfa_enroll_started',
      entity: 'User',
      entityId: userId,
      actorId: userId,
    });
    return { otpauthUri: start.otpauthUri, expiresAt: start.expiresAt };
  }

  async confirmEnrolment(userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
    const user = await this.db.users.byId(userId);
    if (!user) throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');
    if (this.mfa.isEnrolled(user)) {
      throw new ApiError('MFA_ALREADY_ENROLLED', 'Two-factor authentication is already enabled.');
    }
    if (!user.mfaSecretEncrypted) {
      throw new ApiError('MFA_NOT_ENROLLED', 'Start enrolment before confirming a code.');
    }
    if (!this.mfa.verifyEnrolmentCode(user, code)) {
      await this.audit.record({
        action: 'auth.mfa_failed',
        entity: 'User',
        entityId: userId,
        actorId: userId,
        metadata: { stage: 'enrolment_confirm' },
      });
      throw new ApiError('MFA_CODE_INVALID', 'That code is not valid.');
    }

    const recoveryCodes = await this.mfa.issueRecoveryCodes(userId);
    const now = Date.now();
    await this.db.users.update(userId, {
      mfaEnabled: true,
      mfaEnrolledAt: new Date(now),
      mfaGraceEndsAt: null,
      mfaLastUsedStep: Math.floor(now / 1000 / 30),
    });
    await this.audit.record({
      action: 'auth.mfa_enrolled',
      entity: 'User',
      entityId: userId,
      actorId: userId,
      metadata: { recoveryCodesIssued: recoveryCodes.length },
    });
    return { recoveryCodes };
  }

  /** Non-PII account fingerprint for auditing failed logins against unknown emails. */
  private async fingerprintAccount(email: string): Promise<string> {
    return createHash('sha256').update(`account:${email}`).digest('hex').slice(0, 16);
  }

  /** Exposed for the users module: set a password without a current-password check. */
  async resetPasswordByAdmin(
    actor: { id: string; role: StaffRole },
    targetUserId: string,
    newPassword: string,
  ): Promise<void> {
    const target = await this.db.users.byId(targetUserId);
    if (!target) throw new ApiError('NOT_FOUND', 'No such staff account.');
    const validation = await this.passwords.validate(newPassword, {
      email: target.email,
      name: target.name,
    });
    if (!validation.ok) {
      throw new ApiError('PASSWORD_POLICY_VIOLATION', validation.problems.join('; '), {
        errors: validation.problems.map((message) => ({ path: 'newPassword', message })),
      });
    }
    const passwordHash = await this.passwords.hash(newPassword);
    await this.db.users.update(targetUserId, { passwordHash, passwordChangedAt: new Date() });
    const revoked = await this.db.refreshTokens.revokeAllForUser(targetUserId, 'admin_reset');
    await this.audit.record({
      action: 'user.password_reset',
      entity: 'User',
      entityId: targetUserId,
      actorId: actor.id,
      metadata: { sessionsRevoked: revoked },
    });
  }
}

function invalidCredentials(detail = 'Email or password is incorrect.'): ApiError {
  return new ApiError('INVALID_CREDENTIALS', detail);
}

/** Derive a human label for the "active sessions" list without storing a UA string twice. */
function deviceLabelFrom(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const browser = /(Firefox|Edg|Chrome|Safari|Android|iPhone)/i.exec(userAgent);
  const platform = /(Windows|Macintosh|Linux|Android|iPhone|iPad)/i.exec(userAgent);
  const parts = [browser?.[1], platform?.[1]].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : 'Unknown device';
}

export { MemoryTtlStore };
