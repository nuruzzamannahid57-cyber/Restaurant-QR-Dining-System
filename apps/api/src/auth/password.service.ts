import { Injectable } from '@nestjs/common';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import { AppConfigService } from '../config/config.module';
import { BreachCheckService } from './breach-check.service';

/**
 * Password handling (D-10): argon2id with parameters that are recorded inside
 * the hash string, so raising them later re-hashes on next login instead of
 * locking anyone out.
 *
 * `@node-rs/argon2` ships prebuilt platform binaries, so a container build needs
 * no compiler and no node-gyp — which is also why the image can run with a
 * read-only filesystem and no toolchain.
 */

export interface PasswordPolicyContext {
  readonly email?: string | null;
  readonly name?: string | null;
}

export interface PasswordValidationResult {
  readonly ok: boolean;
  readonly problems: readonly string[];
  /** True when the password appeared in a breach corpus (network check enabled). */
  readonly breached: boolean;
}

const MIN_LENGTH_CEILING = 128;

/** A short denylist that works offline; the breach check covers the long tail. */
const COMMON_PASSWORDS = new Set([
  'password',
  'password1',
  'password12',
  'password123',
  'password1234',
  'password12345',
  'qwertyuiop123',
  'qwerty123456',
  '123456789012',
  '111111111111',
  'abc123456789',
  'letmein12345',
  'iloveyou1234',
  'adminadmin12',
  'welcome12345',
  'changeme1234',
  'restaurant12',
  'bhojondine12',
  'bhojondine123',
]);

@Injectable()
export class PasswordService {
  private readonly memoryCost: number;
  private readonly timeCost: number;
  private readonly parallelism: number;
  private dummyHash: string | null = null;
  private dummyHashInFlight: Promise<string> | null = null;

  constructor(
    private readonly config: AppConfigService,
    private readonly breachCheck: BreachCheckService,
  ) {
    this.memoryCost = config.all.argon2.memoryCost;
    this.timeCost = config.all.argon2.timeCost;
    this.parallelism = config.all.argon2.parallelism;
  }

  async hash(password: string): Promise<string> {
    return argonHash(password, {
      // 2 = argon2id. The package declares `Algorithm` as an ambient const enum,
      // which cannot be referenced under `isolatedModules` (ts-jest).
      algorithm: 2,
      memoryCost: this.memoryCost,
      timeCost: this.timeCost,
      parallelism: this.parallelism,
    });
  }

  async verify(storedHash: string, password: string): Promise<boolean> {
    try {
      return await argonVerify(storedHash, password);
    } catch {
      // A corrupt hash must fail closed, not throw a 500 that leaks the state.
      return false;
    }
  }

  /**
   * Verify against a throwaway hash so an unknown email costs the same as a
   * wrong password for a known one — no timing oracle for account discovery.
   */
  async verifyAgainstDummy(password: string): Promise<void> {
    if (!this.dummyHash) {
      this.dummyHashInFlight ??= this.hash('qrdining-dummy-password-value');
      this.dummyHash = await this.dummyHashInFlight;
    }
    await this.verify(this.dummyHash, password);
  }

  /** Re-hash on login when the stored parameters are weaker than the current policy. */
  needsRehash(storedHash: string): boolean {
    const match = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(storedHash);
    if (!match) return true;
    const memory = Number(match[1]);
    const time = Number(match[2]);
    const parallelism = Number(match[3]);
    return memory < this.memoryCost || time < this.timeCost || parallelism !== this.parallelism;
  }

  async validate(
    raw: string,
    context: PasswordPolicyContext = {},
  ): Promise<PasswordValidationResult> {
    const problems: string[] = [];
    const minLength = this.config.all.passwordMinLength;

    if (raw.length < minLength) {
      problems.push(`Password must be at least ${minLength} characters`);
    }
    if (raw.length > MIN_LENGTH_CEILING) {
      problems.push(`Password must be at most ${MIN_LENGTH_CEILING} characters`);
    }
    if (COMMON_PASSWORDS.has(raw.toLowerCase())) {
      problems.push('Password is one of the most commonly used passwords');
    }

    const emailLocal = context.email?.split('@')[0]?.toLowerCase();
    if (emailLocal && emailLocal.length >= 3 && raw.toLowerCase().includes(emailLocal)) {
      problems.push('Password must not contain the email address');
    }
    const name = context.name?.toLowerCase().trim();
    if (name && name.length >= 4 && raw.toLowerCase().includes(name)) {
      problems.push('Password must not contain your name');
    }

    let breached = false;
    if (problems.length === 0 && this.config.all.breachCheckEnabled) {
      const result = await this.breachCheck.isBreached(raw);
      breached = result.breached;
      if (result.breached) {
        problems.push('Password has appeared in a data breach; choose a different one');
      }
    }

    return { ok: problems.length === 0, problems, breached };
  }
}
