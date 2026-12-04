import { SetMetadata } from '@nestjs/common';
import { StaffRole } from '@qrdining/shared';
import { StepUpPurpose } from '../auth/token.service';

export const IS_PUBLIC = 'qrdining:public';
export const ROLES_METADATA = 'qrdining:roles';
export const ALLOW_CHALLENGE_METADATA = 'qrdining:allow-challenge';
export const SKIP_CSRF = 'qrdining:skip-csrf';
export const STEP_UP_METADATA = 'qrdining:step-up';

/**
 * Routes that need no session. Anything not marked public requires a valid
 * access token — the default is closed, not open.
 */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC, true);

/** Roles allowed to call the route. Absent metadata means "any authenticated staff". */
export const Roles = (...roles: StaffRole[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_METADATA, roles);

/**
 * Allow the short-lived MFA challenge token (issued by a 202 login) in place of an
 * access token. Only the two enrolment endpoints may do this: an account inside
 * its grace window can finish enrolling, and nothing else.
 */
export const AllowChallengeToken = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_CHALLENGE_METADATA, true);

/**
 * Exempt a mutating route from the CSRF double-submit check. Only usable on
 * routes with no session to protect (login, MFA verify).
 */
export const SkipCsrf = (): MethodDecorator & ClassDecorator => SetMetadata(SKIP_CSRF, true);

/** Require a step-up token (D-09) for this purpose, in `X-Step-Up-Token`. */
export const RequireStepUp = (purpose: StepUpPurpose): MethodDecorator & ClassDecorator =>
  SetMetadata(STEP_UP_METADATA, purpose);
