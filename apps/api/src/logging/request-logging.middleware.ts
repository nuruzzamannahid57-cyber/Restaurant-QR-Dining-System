import { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Injectable, NestMiddleware } from '@nestjs/common';
import { AppLogger } from './logger.module';
import { runWithRequestContext, TrafficClass } from '../common/request-context';
import { parseCookies } from '../common/cookies';
import { TrafficService } from '../traffic/traffic.service';

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const SENSITIVE_PATH = /\/(auth|login|mfa)/;

export interface RequestWithContext extends Request {
  requestId?: string;
  cookies: Record<string, string | undefined>;
}

/**
 * One middleware that establishes the per-request context everything else reads:
 * the request id, the resolved client address, the traffic class, and the parsed
 * cookies. It also emits exactly one access log line per request.
 *
 * Nothing about the body or the query string is logged: a query string can carry
 * a token, and a body can carry a password.
 */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  constructor(
    private readonly logger: AppLogger,
    private readonly traffic: TrafficService,
  ) {}

  use(request: RequestWithContext, response: Response, next: NextFunction): void {
    const incoming = request.headers['x-request-id'];
    const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
    const requestId = candidate && REQUEST_ID.test(candidate) ? candidate : randomUUID();

    const address = this.traffic.resolve({
      socket: request.socket,
      headers: request.headers as Record<string, string | string[] | undefined>,
    });
    const trafficClass: TrafficClass = this.traffic.classify(address.ip);

    request.requestId = requestId;
    request.cookies = parseCookies(request.headers.cookie);
    response.setHeader('X-Request-Id', requestId);

    const startedAt = Date.now();
    runWithRequestContext(
      {
        requestId,
        clientIp: address.ip,
        trafficClass,
        method: request.method,
        path: request.path,
        startedAt,
      },
      () => {
        response.on('finish', () => {
          const route = (request.route as { path?: string } | undefined)?.path ?? request.path;
          const level =
            response.statusCode >= 500 ? 'error' : response.statusCode >= 400 ? 'warn' : 'info';
          this.logger[level]('request completed', {
            method: request.method,
            route,
            status: response.statusCode,
            durationMs: Date.now() - startedAt,
            ipClass: trafficClass,
            ipSource: address.source,
            authPath: SENSITIVE_PATH.test(request.path),
          });
        });
        next();
      },
    );
  }
}
