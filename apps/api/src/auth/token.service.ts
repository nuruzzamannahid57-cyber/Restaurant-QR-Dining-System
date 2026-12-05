import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { StaffRole } from '@qrdining/shared';
import { AppConfigService } from '../config/config.module';
import { UserRow } from '../database/db.types';
import { JwtError, JwtPayload, signJwt, verifyJwt } from './jwt';
import { ACCESS_TOKEN_AUDIENCE, ACCESS_TOKEN_ISSUER, TOKEN_TYPE } from './auth.constants';

export type StepUpPurpose =
  | 'MENU_WRITE'
  | 'REFUND'
  | 'DISCOUNT'
  | 'USER_MANAGEMENT'
  | 'TOKEN_ROTATION'
  | 'SETTINGS'
  | 'CASH_CONFIRM'
  | 'AUDIT_EXPORT'
  | 'ANALYTICS_EXPORT';

export interface AccessClaims {
  readonly sub: string;
  readonly role: StaffRole;
  readonly jti: string;
  readonly iat: number;
  /** Password-change epoch in ms: a token older than the last change is dead. */
  readonly sv: number;
}

export interface MfaChallengeClaims {
  readonly sub: string;
  readonly jti: string;
  readonly iat: number;
  /** True while the account may still enrol; false once the grace window closed. */
  readonly enrolmentRequired: boolean;
  readonly graceEndsAt: number | null;
}

export interface StepUpClaims {
  readonly sub: string;
  readonly jti: string;
  readonly iat: number;
  readonly purpose: StepUpPurpose;
}

/**
 * Everything that turns a person into a bearer of authority. Kept in one place so
 * the lifetimes, the issuer/audience and the `typ` discriminator cannot drift.
 */
@Injectable()
export class TokenService {
  constructor(private readonly config: AppConfigService) {}

  private get secret(): string {
    return this.config.all.jwtSecret;
  }

  issueAccessToken(user: Pick<UserRow, 'id' | 'role' | 'passwordChangedAt'>): {
    token: string;
    expiresIn: number;
  } {
    const token = signJwt(
      {
        sub: user.id,
        role: user.role,
        typ: TOKEN_TYPE.ACCESS,
        jti: randomUUID(),
        // Millisecond precision: a token minted in the same second as a password
        // change must not survive it.
        sv: user.passwordChangedAt.getTime(),
      },
      {
        secret: this.secret,
        ttlSeconds: this.config.all.accessTokenTtlSeconds,
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
      },
    );
    return { token, expiresIn: this.config.all.accessTokenTtlSeconds };
  }

  verifyAccessToken(token: string): AccessClaims {
    const claims = verifyJwt(token, {
      secret: this.secret,
      expectedType: TOKEN_TYPE.ACCESS,
      issuer: ACCESS_TOKEN_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
    });
    return {
      sub: String(claims.sub),
      role: claims.role as StaffRole,
      jti: String(claims.jti),
      iat: Number(claims.iat),
      sv: Number(claims.sv),
    };
  }

  issueMfaChallenge(
    user: Pick<UserRow, 'id' | 'mfaGraceEndsAt'>,
    options: { enrolmentRequired: boolean },
  ): { token: string; expiresAt: Date } {
    const ttl = this.config.all.mfaChallengeTtlSeconds;
    const token = signJwt(
      {
        sub: user.id,
        typ: TOKEN_TYPE.MFA_CHALLENGE,
        jti: randomUUID(),
        enrolmentRequired: options.enrolmentRequired,
        graceEndsAt: user.mfaGraceEndsAt ? Math.floor(user.mfaGraceEndsAt.getTime() / 1000) : null,
      },
      {
        secret: this.secret,
        ttlSeconds: ttl,
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
      },
    );
    return { token, expiresAt: new Date(Date.now() + ttl * 1000) };
  }

  verifyMfaChallenge(token: string): MfaChallengeClaims {
    const claims = verifyJwt(token, {
      secret: this.secret,
      expectedType: TOKEN_TYPE.MFA_CHALLENGE,
      issuer: ACCESS_TOKEN_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
    });
    return {
      sub: String(claims.sub),
      jti: String(claims.jti),
      iat: Number(claims.iat),
      enrolmentRequired: claims.enrolmentRequired === true,
      graceEndsAt: typeof claims.graceEndsAt === 'number' ? claims.graceEndsAt : null,
    };
  }

  issueStepUpToken(userId: string, purpose: StepUpPurpose): { token: string; expiresIn: number } {
    const ttl = this.config.all.stepUpTtlSeconds;
    const token = signJwt(
      { sub: userId, typ: TOKEN_TYPE.STEP_UP, jti: randomUUID(), purpose },
      {
        secret: this.secret,
        ttlSeconds: ttl,
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
      },
    );
    return { token, expiresIn: ttl };
  }

  verifyStepUpToken(token: string, requiredPurpose?: StepUpPurpose): StepUpClaims {
    const claims = verifyJwt(token, {
      secret: this.secret,
      expectedType: TOKEN_TYPE.STEP_UP,
      issuer: ACCESS_TOKEN_ISSUER,
      audience: ACCESS_TOKEN_AUDIENCE,
    });
    if (requiredPurpose && claims.purpose !== requiredPurpose) {
      throw new JwtError('WRONG_TYPE', 'Step-up token was issued for a different action');
    }
    return {
      sub: String(claims.sub),
      jti: String(claims.jti),
      iat: Number(claims.iat),
      purpose: claims.purpose as StepUpPurpose,
    };
  }

  /** Opaque 256-bit refresh token; the database only ever sees its HMAC. */
  generateRefreshToken(): { token: string; hash: string } {
    const token = randomBytes(32).toString('base64url');
    return { token, hash: this.hashRefreshToken(token) };
  }

  hashRefreshToken(token: string): string {
    return createHmac('sha256', this.secret).update(`refresh:${token}`).digest('base64url');
  }

  generateCsrfToken(): string {
    return randomBytes(32).toString('base64url');
  }

  /** Decode without verifying — for the access-log's `sub`, never for a decision. */
  peek(token: string): JwtPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
      return JSON.parse(
        Buffer.from(parts[1] as string, 'base64url').toString('utf8'),
      ) as JwtPayload;
    } catch {
      return null;
    }
  }
}
