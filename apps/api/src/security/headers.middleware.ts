import { RequestHandler } from 'express';
import helmet from 'helmet';

export interface HeaderOptions {
  readonly hsts: boolean;
}

/**
 * Security headers for an API that also serves a PWA from another origin.
 *
 * The CSP is the tightest useful one for JSON: nothing may be loaded, framed or
 * submitted from an API response. The web app has its own document-level CSP
 * (built in step 5) because it does load things.
 */
export function securityHeaders(options: HeaderOptions): RequestHandler {
  const middleware = helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        'default-src': ["'none'"],
        'frame-ancestors': ["'none'"],
        'base-uri': ["'none'"],
        'form-action': ["'none'"],
        sandbox: [],
      },
    },
    crossOriginOpenerPolicy: { policy: 'same-origin' },
    crossOriginResourcePolicy: { policy: 'same-site' },
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    noSniff: true,
    hidePoweredBy: true,
    // HSTS is only meaningful over TLS; disabled for local HTTP so a developer's
    // browser is not pinned to https://localhost for a year.
    hsts: options.hsts ? { maxAge: 63_072_000, includeSubDomains: true, preload: true } : false,
  });

  return (request, response, next) => {
    middleware(request, response, (error?: unknown) => {
      if (error) return next(error);
      // Not set by helmet; the API never needs a camera, mic or location.
      response.setHeader(
        'Permissions-Policy',
        'camera=(), microphone=(), geolocation=(), payment=()',
      );
      if (request.path.startsWith('/auth')) {
        // No auth response may be cached by a proxy or the browser's back button.
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Pragma', 'no-cache');
      }
      next();
    });
  };
}
