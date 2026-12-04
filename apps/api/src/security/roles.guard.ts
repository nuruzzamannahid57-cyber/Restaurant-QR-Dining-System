import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { StaffRole } from '@qrdining/shared';
import { ApiError } from '../common/problem';
import { RequestWithUser } from './jwt-auth.guard';
import { ALLOW_CHALLENGE_METADATA, IS_PUBLIC, ROLES_METADATA } from './decorators';

/**
 * Role check, after authentication. Deny-by-default in two senses:
 *  - a challenge-only credential can never perform a normal action, and
 *  - a route that declares roles admits only those roles.
 *
 * Routes with no declared roles are open to any authenticated staff member; the
 * authorization-matrix test (test/authz-matrix.spec.ts) fails the build if a
 * route is missing from the declared matrix in `src/security/authz-matrix.ts`.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const user = request.user;
    if (!user) throw new ApiError('UNAUTHORIZED', 'Authentication required.');
    if (user.challengeOnly) {
      // A half-authenticated account may only reach the endpoints that finish
      // enrolment (`@AllowChallengeToken`), never a normal action.
      const allowChallenge = this.reflector.getAllAndOverride<boolean>(ALLOW_CHALLENGE_METADATA, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (allowChallenge) return true;
      throw new ApiError('UNAUTHORIZED', 'Finish setting up two-factor authentication first.');
    }

    const roles = this.reflector.getAllAndOverride<StaffRole[] | undefined>(ROLES_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!roles || roles.length === 0) return true;
    if (!roles.includes(user.role)) {
      throw new ApiError('FORBIDDEN', 'Your role cannot perform this action.');
    }
    return true;
  }
}
