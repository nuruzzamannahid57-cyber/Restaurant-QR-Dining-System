import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AppConfigService } from '../config/config.module';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { UserRow } from '../database/db.types';
import { PasswordService } from './password.service';
import { SecretBox } from './secret-box';
import {
  base32Encode,
  base32Decode,
  buildOtpauthUri,
  generateTotp,
  totpStep,
  verifyTotp,
} from './totp';
import { RECOVERY_CODE_COUNT, RECOVERY_CODE_LENGTH } from './auth.constants';

export interface EnrolmentStart {
  readonly secret: string;
  readonly otpauthUri: string;
  readonly expiresAt: Date;
}

/**
 * TOTP enrolment, verification and recovery codes (D-09).
 *
 * The seed is envelope-encrypted at rest (SecretBox) and only ever decrypted in
 * memory for the duration of a verification. Recovery codes are argon2id hashes,
 * single use, and are invalidated wholesale when the last one is spent.
 */
@Injectable()
export class MfaService {
  private readonly box: SecretBox;
  /** How long a half-finished enrolment (secret stored, not yet confirmed) lives. */
  static readonly ENROLMENT_TTL_MS = 10 * 60 * 1000;

  constructor(
    private readonly config: AppConfigService,
    @Inject(DB) private readonly db: Db,
    private readonly passwords: PasswordService,
  ) {
    this.box = new SecretBox(config.all.mfaEncryptionKey);
  }

  isEnrolled(user: Pick<UserRow, 'mfaEnabled' | 'mfaSecretEncrypted'>): boolean {
    return user.mfaEnabled && Boolean(user.mfaSecretEncrypted);
  }

  /**
   * Grace window for first enrolment. A null `mfaGraceEndsAt` on an unenrolled
   * account means "no grace was ever granted", which fails closed — the safe
   * default for an account created outside the console.
   */
  graceRemainingMs(user: Pick<UserRow, 'mfaGraceEndsAt'>, now = Date.now()): number {
    if (!user.mfaGraceEndsAt) return 0;
    return Math.max(0, user.mfaGraceEndsAt.getTime() - now);
  }

  isGraceActive(user: Pick<UserRow, 'mfaGraceEndsAt'>, now = Date.now()): boolean {
    return this.graceRemainingMs(user, now) > 0;
  }

  /** Create a pending secret and return the otpauth URI for the authenticator app. */
  async startEnrolment(user: UserRow): Promise<EnrolmentStart> {
    const secret = base32Encode(randomBytes(20));
    await this.db.users.update(user.id, {
      mfaSecretEncrypted: this.box.encrypt(secret),
      mfaEnabled: false,
      mfaEnrolledAt: null,
      mfaLastUsedStep: null,
    });
    return {
      secret,
      otpauthUri: buildOtpauthUri({
        secret,
        accountName: user.email,
        issuer: this.config.all.totpIssuer,
      }),
      expiresAt: new Date(Date.now() + MfaService.ENROLMENT_TTL_MS),
    };
  }

  /** Read the pending (or active) secret of a user, or null. */
  readSecret(user: Pick<UserRow, 'mfaSecretEncrypted'>): Buffer | null {
    if (!user.mfaSecretEncrypted) return null;
    try {
      return base32Decode(this.box.decrypt(user.mfaSecretEncrypted));
    } catch {
      return null;
    }
  }

  /** Verify a code against the pending secret during enrolment (no replay tracking yet). */
  verifyEnrolmentCode(user: UserRow, code: string, now = Date.now()): boolean {
    const secret = this.readSecret(user);
    if (!secret) return false;
    const result = verifyTotp(secret, code, { now, window: 1 });
    return result.ok;
  }

  /**
   * Verify a login code, refusing a step that was already used (a screenshot of
   * a valid code is worth nothing after it has been accepted once).
   */
  async verifyLoginCode(
    user: UserRow,
    code: string,
    now = Date.now(),
  ): Promise<{ ok: boolean; step: number | null }> {
    const secret = this.readSecret(user);
    if (!secret) return { ok: false, step: null };
    const result = verifyTotp(secret, code, { now, lastUsedStep: user.mfaLastUsedStep });
    if (!result.ok || result.step === null) return { ok: false, step: null };
    await this.db.users.update(user.id, {
      mfaLastUsedStep: result.step,
      mfaLastUsedAt: new Date(now),
    });
    return { ok: true, step: result.step };
  }

  /**
   * Verify a code for step-up re-authentication.
   *
   * Unlike a login, this does not consume the time-step: step-up already requires
   * the password and an explicit action intent, and burning the step would make
   * two sensitive actions in the same 30 seconds impossible. Login replay
   * protection is untouched.
   */
  verifyStepUpCode(user: UserRow, code: string, now = Date.now()): boolean {
    const secret = this.readSecret(user);
    if (!secret) return false;
    return verifyTotp(secret, code, { now, window: 1 }).ok;
  }

  /** Generate fresh recovery codes, store their hashes, return the plaintext once. */
  async issueRecoveryCodes(userId: string): Promise<string[]> {
    const codes: string[] = [];
    for (let index = 0; index < RECOVERY_CODE_COUNT; index += 1) {
      const raw = base32Encode(randomBytes(8)).slice(0, RECOVERY_CODE_LENGTH);
      codes.push(formatRecoveryCode(raw));
    }
    const hashes = await Promise.all(
      codes.map((code) => this.passwords.hash(normaliseRecoveryCode(code))),
    );
    await this.db.recoveryCodes.replaceAll(userId, hashes);
    return codes;
  }

  /** Consume a recovery code. Returns false for an unknown or already-used code. */
  async consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(code);
    if (normalised.length !== RECOVERY_CODE_LENGTH) return false;
    const candidates = await this.db.recoveryCodes.listUnusedByUser(userId);
    for (const candidate of candidates) {
      if (await this.passwords.verify(candidate.codeHash, normalised)) {
        await this.db.recoveryCodes.markUsed(candidate.id, new Date());
        const remaining = candidates.length - 1;
        if (remaining === 0) {
          // Last code spent: retire the set so a stale printout is worthless.
          await this.db.recoveryCodes.deleteAll(userId);
        }
        return true;
      }
    }
    return false;
  }

  async countRemainingRecoveryCodes(userId: string): Promise<number> {
    return (await this.db.recoveryCodes.listUnusedByUser(userId)).length;
  }

  /** Used by the admin MFA reset: wipe secret, codes and enrolment state. */
  async clearEnrolment(userId: string, graceEndsAt: Date | null): Promise<void> {
    await this.db.users.update(userId, {
      mfaEnabled: false,
      mfaSecretEncrypted: null,
      mfaEnrolledAt: null,
      mfaLastUsedStep: null,
      mfaGraceEndsAt: graceEndsAt,
    });
    await this.db.recoveryCodes.deleteAll(userId);
  }

  /** Current code for a secret — used by the seed script and tests, never by the API. */
  currentCodeFor(secretBase32: string, now = Date.now()): string {
    return generateTotp(base32Decode(secretBase32), totpStep(now));
  }
}

export function formatRecoveryCode(raw: string): string {
  return raw.match(/.{1,4}/g)?.join('-') ?? raw;
}

export function normaliseRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '')
    .slice(0, RECOVERY_CODE_LENGTH);
}
