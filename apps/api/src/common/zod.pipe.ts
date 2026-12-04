import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, ZodType } from 'zod';
import { ApiError } from './problem';

/**
 * Validate a request part against a zod schema.
 *
 * The schemas are `.strict()`, so an unknown key is a 422 rather than something
 * silently ignored — mass-assignment protection that does not depend on someone
 * remembering `forbidNonWhitelisted`.
 */
@Injectable()
export class ZodBody<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown, metadata: ArgumentMetadata): T {
    // Method-level pipes run for every parameter; only the body is ours.
    if (metadata.type !== 'body') return value as T;
    return parseOrThrow(this.schema, value);
  }
}

export function parseOrThrow<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  throw new ApiError('VALIDATION_FAILED', 'The request body is invalid', {
    errors: (result.error as ZodError).issues.map((issue) => ({
      path: issue.path.join('.') || '(body)',
      message: issue.message,
    })),
  });
}
