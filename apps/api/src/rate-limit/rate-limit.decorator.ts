import { SetMetadata } from '@nestjs/common';
import { RATE_LIMIT_METADATA, RateLimitSpec } from './rate-limit.types';

/**
 * Declare the limits for a route. Values come from the OpenAPI `x-rate-limit`
 * extension, so the documented limit and the enforced limit are the same number.
 *
 * ```ts
 * @RateLimit({
 *   name: 'auth.login',
 *   primary: { scope: 'account_ip', burst: 5, windowSeconds: 300 },
 *   offSite: { scope: 'ip', burst: 10, windowSeconds: 300 },
 *   venue: { scope: 'ip', burst: 20, windowSeconds: 60 },
 * })
 * ```
 */
export const RateLimit = (spec: RateLimitSpec): MethodDecorator & ClassDecorator =>
  SetMetadata(RATE_LIMIT_METADATA, spec);
