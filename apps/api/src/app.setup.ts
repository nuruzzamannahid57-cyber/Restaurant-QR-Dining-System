import { NestExpressApplication } from '@nestjs/platform-express';
import { json, urlencoded } from 'express';
import { NextFunction, Request, Response } from 'express';
import { buildProblem } from './common/problem';
import { AppConfigService } from './config/config.module';
import { corsMiddleware } from './security/cors.middleware';
import { securityHeaders } from './security/headers.middleware';
import { edgeTrust } from './traffic/edge-trust.middleware';

/**
 * HTTP-level configuration shared by `main.ts` and the test harness, so the app
 * the tests exercise is the app that runs in production (headers, CORS, body
 * limits and all).
 */
export function configureApp(app: NestExpressApplication, config: AppConfigService): void {
  const settings = config.all;

  app.disable('x-powered-by');
  app.set('etag', false);
  // Express must not interpret X-Forwarded-For itself: address resolution lives in
  // TrafficService, which knows which proxies are ours (ADR D-26).
  app.set('trust proxy', false);

  app.use(securityHeaders({ hsts: settings.hstsEnabled }));
  app.use(corsMiddleware(settings.corsOrigins, settings.isProduction));
  // Identity is established before anything reads it: a Cloudflare deployment refuses any
  // request that does not carry a Worker-signed address, and every deployment strips the
  // forwarding headers a client is not allowed to author (ADR D-47).
  app.use(
    edgeTrust({
      mode: settings.edgeTrust.mode,
      secret: settings.edgeTrust.secret,
      maxSkewSeconds: settings.edgeTrust.maxSkewSeconds,
    }),
  );

  const limit = settings.maxBodyBytes;
  // Payment webhooks are verified against the *exact* bytes the gateway signed, so
  // the raw body is kept alongside the parsed one (B5). Re-serialising JSON would
  // change key order and whitespace, and the signature would never match.
  app.use(
    json({
      limit,
      verify: (request, _response, buffer) => {
        (request as { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );
  app.use(
    urlencoded({
      extended: false,
      limit,
      verify: (request, _response, buffer) => {
        (request as { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
      },
    }),
  );

  // Body-parser rejects a payload before the Nest exception layer sees it, so
  // these two failures are answered here — in the same problem+json shape as
  // everything else, rather than as an opaque 500.
  app.use((error: unknown, request: Request, response: Response, next: NextFunction) => {
    const status = (error as { status?: number; type?: string } | undefined)?.status;
    const type = (error as { type?: string } | undefined)?.type;
    const requestId = String(response.getHeader('X-Request-Id') ?? '') || null;
    const instance = request.originalUrl ?? null;
    if (status === 413) {
      response
        .status(413)
        .contentType('application/problem+json')
        .json(
          buildProblem('PAYLOAD_TOO_LARGE', `Request body exceeds ${limit} bytes.`, {
            requestId,
            instance,
          }),
        );
      return;
    }
    if (type === 'entity.parse.failed' || status === 400) {
      response
        .status(400)
        .contentType('application/problem+json')
        .json(
          buildProblem('BAD_REQUEST', 'Request body is not valid JSON.', { requestId, instance }),
        );
      return;
    }
    next(error);
  });

  app.enableShutdownHooks();
}
