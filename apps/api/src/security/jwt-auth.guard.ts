import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import { StaffRole } from '@qrdining/shared';
import { ApiError } from '../common/problem';
import { annotateContext } from '../common/request-context';
import { DB } from '../database/database.module';
import { Inject } from '@nestjs/common';
import { Db } from '../database/db.port';
import { JwtError } from '../auth/jwt';
import { TokenService } from '../auth/token.service';
import { ALLOW_CHALLENGE_METADATA, IS_PUBLIC } from './decorators';

export interface AuthenticatedUser {
  readonly id: string;
  readonly role: StaffRole;
  /** True when the credential is an MFA challenge token, not a session. */
  readonly challengeOnly: boolean;
}

export interface RequestWithUser extends Request {
  user?: AuthenticatedUser;
  /** Populated by RequestLoggingMiddleware before any guard runs. */
  cookies: Record<string, string | undefined>;
}

/**
 * Global authentication guard.
 *
 * Deny-by-default: a route is reachable only if it is explicitly `@Public()` or
 * the request carries a valid access token. The token is checked against the
 * database on every request — a deactivated account, a password change or a
 * deleted user takes effect on the next call, not when the 10-minute token
 * happens to expire.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    @Inject(DB) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const token = extractBearer(request.headers.authorization);

    if (isPublic) return true;
    if (!token) {
      throw new ApiError('UNAUTHORIZED', 'Authentication required.');
    }

    try {
      const claims = this.tokens.verifyAccessToken(token);
      const user = await this.db.users.byId(claims.sub);
      if (!user || !user.isActive)
        throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');
      if (user.passwordChangedAt.getTime() > claims.sv) {
        throw new ApiError('UNAUTHORIZED', 'Password changed. Sign in again.');
      }
      if (claims.role !== user.role) {
        // A role change invalidates tokens minted under the old role.
        throw new ApiError('UNAUTHORIZED', 'Your role has changed. Sign in again.');
      }
      request.user = { id: user.id, role: user.role, challengeOnly: false };
      annotateContext({ userId: user.id, role: user.role, actorType: 'STAFF' });
      return true;
    } catch (error) {
      if (!(error instanceof JwtError)) throw error;
      const allowChallenge = this.reflector.getAllAndOverride<boolean>(ALLOW_CHALLENGE_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (allowChallenge) {
        const challenge = this.tokens.verifyMfaChallenge(token);
        const user = await this.db.users.byId(challenge.sub);
        if (!user || !user.isActive)
          throw new ApiError('UNAUTHORIZED', 'Session is no longer valid.');
        request.user = { id: user.id, role: user.role, challengeOnly: true };
        annotateContext({ userId: user.id, role: user.role, actorType: 'STAFF' });
        return true;
      }
      throw new ApiError('UNAUTHORIZED', 'Authentication required.');
    }
  }
}

function extractBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(header.trim());
  return match?.[1] ?? null;
}
