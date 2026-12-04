import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { Request, Response } from 'express';
import { ZodError } from 'zod';
import { ERROR_CODES, ErrorCode } from '@qrdining/shared';
import { ApiError, ProblemBody } from './problem';
import { currentRequestId } from './request-context';
import { AppLogger } from '../logging/logger.module';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
};

/**
 * Every error leaves the API as an RFC 9457 `application/problem+json` document
 * with a stable `code` and the request id, so a support conversation can start
 * from a log line. Internal details are never echoed: a 500 says nothing about
 * the database or the stack.
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(private readonly logger: AppLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<Request>();
    const requestId = currentRequestId();
    const instance = request.originalUrl ?? null;

    let body: ProblemBody;
    let logLevel: 'warn' | 'error' = 'warn';

    if (exception instanceof ApiError) {
      body = exception.toProblem(requestId, instance);
      for (const [header, value] of Object.entries(exception.headers)) {
        response.setHeader(header, value);
      }
    } else if (exception instanceof ZodError) {
      const errors = exception.issues.map((issue) => ({
        path: issue.path.join('.') || '(body)',
        message: issue.message,
      }));
      body = new ApiError('VALIDATION_FAILED', 'The request body is invalid', { errors }).toProblem(
        requestId,
        instance,
      );
    } else if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = STATUS_TO_CODE[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
      const payload = exception.getResponse();
      const detail =
        typeof payload === 'string'
          ? payload
          : typeof (payload as { message?: unknown }).message === 'string'
            ? (payload as { message: string }).message
            : ERROR_CODES[code].title;
      body = {
        type: `https://errors.bhojondine.com/${code.toLowerCase().replace(/_/g, '-')}`,
        title: ERROR_CODES[code].title,
        status: ERROR_CODES[code].status,
        code,
        detail,
        requestId,
        instance,
      };
      if (status >= 500) logLevel = 'error';
    } else {
      logLevel = 'error';
      body = {
        type: 'https://errors.bhojondine.com/internal-error',
        title: 'Internal Server Error',
        status: 500,
        code: 'INTERNAL_ERROR',
        detail: 'Something went wrong. Quote the request id when contacting support.',
        requestId,
        instance,
      };
    }

    if (body.status >= 500) logLevel = 'error';
    this.logger[logLevel]('request failed', {
      status: body.status,
      code: body.code,
      route: (request.route as { path?: string } | undefined)?.path ?? request.path,
      errorName: exception instanceof Error ? exception.name : typeof exception,
      // The message only, never the stack or the object: both can carry secrets.
      errorMessage: exception instanceof Error ? exception.message : undefined,
      ...(exception instanceof ApiError ? exception.logContext : {}),
    });

    response.status(body.status).setHeader('Content-Type', 'application/problem+json').json(body);
  }
}

/** For tests and docs: the status the catalogue assigns to a code. */
export function statusForCode(code: ErrorCode): number {
  return ERROR_CODES[code].status;
}

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';
export { HttpStatus };
