import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestWithUser } from './jwt-auth.guard';
import { CSRF_COOKIE, CSRF_HEADER } from '../auth/auth.constants';
import { ApiError } from '../common/problem';
import { CsrfService } from './csrf.service';
import { SKIP_CSRF } from './decorators';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global CSRF guard. Every state-changing request that relies on an ambient
 * credential (the refresh cookie) must present the double-submit header. The only
 * exemptions are routes with no session to protect, marked `@SkipCsrf()`.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly csrf: CsrfService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const request = context.switchToHttp().getRequest<RequestWithUser>();
    if (SAFE_METHODS.has(request.method)) return true;

    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) return true;

    const cookieValue = request.cookies?.[CSRF_COOKIE];
    if (!this.csrf.isValid(cookieValue, request.headers[CSRF_HEADER])) {
      throw new ApiError('CSRF_TOKEN_INVALID', 'Missing or invalid CSRF token.');
    }
    return true;
  }
}
