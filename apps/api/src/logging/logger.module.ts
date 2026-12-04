import { Global, Inject, Injectable, Module, Provider } from '@nestjs/common';
import pino, { type Logger } from 'pino';
import { AppConfigService } from '../config/config.module';
import { currentRequestId } from '../common/request-context';
import { scrubString } from './scrubber';

export const LOGGER = Symbol('APP_LOGGER');

export interface LogFields {
  readonly [key: string]: unknown;
}

/** Structured JSON logs with a request id on every line and no secrets. */
export function createLogger(
  options: { level?: string; service?: string; env?: string } = {},
): Logger {
  return pino({
    level: options.level ?? 'info',
    base: { service: options.service ?? 'qrdining-api', env: options.env ?? 'development' },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
      log: (object) => object,
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
      ],
      censor: '[redacted]',
    },
    // JSON on every line, in every environment: the same format that ships to the
    // log sink is the format developers read locally, so nothing is "only visible
    // in production". `jq` beats a prettifier that hides fields.
    messageKey: 'msg',
  });
}

/**
 * Thin facade so application code never reaches for `console` and every line
 * carries the request id automatically.
 */
@Injectable()
export class AppLogger {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  private withContext(fields: LogFields): LogFields {
    const requestId = currentRequestId();
    return requestId ? { requestId, ...fields } : fields;
  }

  debug(message: string, fields: LogFields = {}): void {
    this.logger.debug(this.withContext(fields), scrubString(message));
  }

  info(message: string, fields: LogFields = {}): void {
    this.logger.info(this.withContext(fields), scrubString(message));
  }

  warn(message: string, fields: LogFields = {}): void {
    this.logger.warn(this.withContext(fields), scrubString(message));
  }

  error(message: string, fields: LogFields = {}): void {
    this.logger.error(this.withContext(fields), scrubString(message));
  }

  /** Security-relevant events get their own channel for alerting rules. */
  security(message: string, fields: LogFields = {}): void {
    this.logger.warn(this.withContext({ channel: 'security', ...fields }), scrubString(message));
  }
}

const loggerProvider: Provider = {
  provide: LOGGER,
  inject: [AppConfigService],
  useFactory: (config: AppConfigService) =>
    createLogger({
      level: config.all.logLevel,
      env: config.nodeEnv,
    }),
};

@Global()
@Module({
  providers: [loggerProvider, AppLogger],
  exports: [LOGGER, AppLogger],
})
export class LoggingModule {}
