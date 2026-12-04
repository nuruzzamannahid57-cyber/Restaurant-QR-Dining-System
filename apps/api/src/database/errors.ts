/** Persistence-layer failures, translated from driver-specific errors. */

export class DatabaseConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseConflict';
  }
}

export class DatabaseNotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatabaseNotFound';
  }
}

export class DatabaseUnavailable extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'DatabaseUnavailable';
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

/** Prisma reports a unique-constraint violation as P2002. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}
