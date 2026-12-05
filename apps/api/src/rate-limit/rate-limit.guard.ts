import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { Request, Response } from 'express';
import { ApiError } from '../common/problem';
import { currentContext } from '../common/request-context';
import { AppLogger } from '../logging/logger.module';
import { RateLimitIdentity } from './rate-limit.keys';
import { RateLimitService } from './rate-limit.service';
import { RATE_LIMIT_METADATA, RateLimitSpec } from './rate-limit.types';
import { REFRESH_COOKIE_INSECURE, REFRESH_COOKIE_SECURE } from '../auth/auth.constants';

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/;

interface RequestWithActor extends Request {
  user?: { id: string; role: string } | null;
  cookies: Record<string, string | undefined>;
}

/**
 * Global rate-limit guard. Runs after authentication (so an authenticated
 * request can be keyed by account) but applies to public routes too, using the
 * submitted email as the account component.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimitService,
    private readonly logger: AppLogger,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;

    const spec = this.reflector.getAllAndOverride<RateLimitSpec | undefined>(RATE_LIMIT_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!spec) return true; // no declaration → no limit; the authz matrix test flags this

    const http = context.switchToHttp();
    const request = http.getRequest<RequestWithActor>();
    const response = http.getResponse<Response>();
    const identity = this.buildIdentity(request);
    const trafficClass = currentContext()?.trafficClass ?? 'OFF_SITE';

    const decision = this.limiter.consume(spec, identity, trafficClass);

    const headline = decision.outcomes[0];
    if (headline) {
      response.setHeader('RateLimit-Limit', String(headline.limit));
      response.setHeader('RateLimit-Remaining', String(headline.remaining));
      response.setHeader(
        'RateLimit-Reset',
        String(Math.max(0, Math.ceil((headline.resetAt.getTime() - Date.now()) / 1000))),
      );
    }

    if (!decision.allowed && decision.rejected) {
      this.logger.security('rate limit exceeded', {
        limitName: spec.name,
        scope: decision.rejected.scope,
        trafficClass,
        limit: decision.rejected.limit,
      });
      throw new ApiError('RATE_LIMITED', 'Too many requests. Try again shortly.', {
        headers: { 'Retry-After': String(decision.rejected.retryAfterSeconds) },
        logContext: { limitName: spec.name, scope: decision.rejected.scope },
      });
    }

    return true;
  }

  private buildIdentity(request: RequestWithActor): RateLimitIdentity {
    const context = currentContext();
    const body = request.body as { email?: unknown } | undefined;
    const submittedEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : null;
    const cookieValue =
      request.cookies?.[REFRESH_COOKIE_SECURE] ?? request.cookies?.[REFRESH_COOKIE_INSECURE];
    const tableSessionHeader = request.headers['x-table-session'];
    const tableSession = Array.isArray(tableSessionHeader)
      ? tableSessionHeader[0]
      : tableSessionHeader;
    const deviceIdHeader = request.headers['x-device-id'];
    const deviceId = Array.isArray(deviceIdHeader) ? deviceIdHeader[0] : deviceIdHeader;

    return {
      ip: context?.clientIp ?? null,
      userId: request.user?.id ?? null,
      account: request.user?.id ?? submittedEmail,
      sessionKey: cookieValue
        ? createHash('sha256').update(cookieValue).digest('base64url').slice(0, 22)
        : null,
      tableSessionKey:
        typeof tableSession === 'string' && tableSession.length > 0
          ? createHash('sha256').update(tableSession).digest('base64url').slice(0, 22)
          : null,
      deviceId: typeof deviceId === 'string' && DEVICE_ID.test(deviceId) ? deviceId : null,
      tableId: typeof request.params?.tableId === 'string' ? request.params.tableId : null,
    };
  }
}
