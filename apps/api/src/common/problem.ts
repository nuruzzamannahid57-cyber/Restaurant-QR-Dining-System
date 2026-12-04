import { ERROR_CODES, ErrorCode, problemType } from '@qrdining/shared';

export interface FieldIssue {
  readonly path: string;
  readonly message: string;
}

export interface ProblemBody {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly code: ErrorCode;
  readonly detail: string;
  readonly requestId: string | null;
  readonly instance: string | null;
  readonly errors?: readonly FieldIssue[];
}

export interface ApiErrorOptions {
  readonly errors?: readonly FieldIssue[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly cause?: unknown;
  /** Extra diagnostic context for logs only — never serialised to the client. */
  readonly logContext?: Readonly<Record<string, unknown>>;
}

/**
 * The only error type application code should throw. The `code` fixes the HTTP
 * status (see packages/shared/errors.ts), so a handler cannot answer 400 with a
 * code the specification says is 403.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly logContext: Readonly<Record<string, unknown>>;

  constructor(
    readonly code: ErrorCode,
    readonly detail: string,
    readonly options: ApiErrorOptions = {},
  ) {
    super(detail);
    this.name = 'ApiError';
    this.status = ERROR_CODES[code].status;
    this.headers = options.headers ?? {};
    this.logContext = options.logContext ?? {};
    if (options.cause !== undefined) this.cause = options.cause;
  }

  get errors(): readonly FieldIssue[] | undefined {
    return this.options.errors;
  }

  toProblem(requestId: string | null, instance: string | null): ProblemBody {
    const definition = ERROR_CODES[this.code];
    return {
      type: problemType(this.code),
      title: definition.title,
      status: definition.status,
      code: this.code,
      detail: this.detail,
      requestId,
      instance,
      ...(this.errors ? { errors: this.errors } : {}),
    };
  }
}

/** Build a problem document without an ApiError, for framework-level failures. */
export function buildProblem(
  code: ErrorCode,
  detail: string,
  context: { requestId?: string | null; instance?: string | null },
): ProblemBody {
  const definition = ERROR_CODES[code];
  return {
    type: problemType(code),
    title: definition.title,
    status: definition.status,
    code,
    detail,
    requestId: context.requestId ?? null,
    instance: context.instance ?? null,
  };
}

export function validationFailed(errors: readonly FieldIssue[], detail?: string): ApiError {
  return new ApiError('VALIDATION_FAILED', detail ?? 'The request body is invalid', { errors });
}
