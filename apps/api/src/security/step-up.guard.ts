import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RequestWithUser } from './jwt-auth.guard';
import { ApiError } from '../common/problem';
import { JwtError } from '../auth/jwt';
import { StepUpPurpose, TokenService } from '../auth/token.service';
import { STEP_UP_HEADER } from '../auth/auth.constants';
import { STEP_UP_METADATA } from './decorators';

/**
 * Step-up re-authentication for sensitive writes (D-09): price and menu changes,
 * refunds and discounts, user management, settings, PIN/table-token regeneration.
 *
 * The token is single-purpose and short-lived, and it must belong to the same
 * user as the session — a stolen step-up token from a cashier cannot be used by
 * an admin, or vice versa.
 */
@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const purpose = this.reflector.getAllAndOverride<StepUpPurpose | undefined>(STEP_UP_METADATA, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!purpose) return true;

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const raw = request.headers[STEP_UP_HEADER];
    const token = Array.isArray(raw) ? raw[0] : raw;
    if (!token) {
      throw new ApiError('STEP_UP_REQUIRED', 'Re-authenticate to perform this action.', {
        headers: { 'X-Step-Up-Purpose': purpose },
      });
    }

    try {
      const claims = this.tokens.verifyStepUpToken(token, purpose);
      if (!request.user || claims.sub !== request.user.id) {
        throw new ApiError('STEP_UP_INVALID', 'Step-up token does not belong to this session.');
      }
      return true;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof JwtError) {
        throw new ApiError(
          'STEP_UP_INVALID',
          error.reason === 'WRONG_TYPE'
            ? 'Step-up token was issued for a different action.'
            : 'Step-up token is invalid or expired.',
        );
      }
      throw error;
    }
  }
}
