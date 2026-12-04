import { RequestHandler } from 'express';

/**
 * Explicit CORS allowlist. Credentials are allowed because the staff console
 * authenticates with cookies, which makes a wildcard origin unacceptable — a
 * reflective `*` plus cookies is a standing invitation.
 */
export function corsMiddleware(
  allowedOrigins: readonly string[],
  isProduction: boolean,
): RequestHandler {
  const allowed = new Set(allowedOrigins);

  return (request, response, next) => {
    const origin = request.headers.origin;
    if (!origin) return next(); // same-origin, curl, health checks

    const isLocalhost = !isProduction && /^http:\/\/localhost(:\d+)?$/.test(origin);
    if (!allowed.has(origin) && !isLocalhost) {
      // Do not throw: a browser simply gets no CORS headers and blocks the read.
      return next();
    }

    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type,Authorization,X-CSRF-Token,X-Step-Up-Token,X-Request-Id,X-Device-Id',
    );
    response.setHeader('Access-Control-Max-Age', '600');

    if (request.method === 'OPTIONS') {
      response.status(204).end();
      return;
    }
    return next();
  };
}
