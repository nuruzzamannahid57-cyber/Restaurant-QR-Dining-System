import { DEFAULT_LIMIT, MAX_LIMIT } from '@qrdining/shared';
import { validationFailed } from './problem';

/** Opaque cursor over a stable sort key. */
export interface CursorValue {
  readonly id: string;
}

export function encodeCursor(value: CursorValue): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string | undefined | null): CursorValue | null {
  if (!cursor) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { id?: unknown }).id === 'string'
    ) {
      return { id: (parsed as { id: string }).id };
    }
    return null;
  } catch {
    return null;
  }
}

/** Query-string limit, clamped rather than trusted (no unbounded page sizes). */
export function parseLimit(raw: unknown, fallback = DEFAULT_LIMIT): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw validationFailed([{ path: 'limit', message: 'limit must be a positive integer' }]);
  }
  return Math.min(value, MAX_LIMIT);
}

/**
 * Turn a page that was fetched as `limit + 1` into a cursor page. Fetching one
 * extra row is how we know whether another page exists without a second query.
 */
export function paginateResult<T>(
  rows: readonly T[],
  limit: number,
  toCursor: (row: T) => CursorValue,
): { data: T[]; nextCursor: string | null } {
  if (rows.length <= limit) return { data: [...rows], nextCursor: null };
  const page = rows.slice(0, limit);
  const last = page[page.length - 1] as T;
  return { data: page, nextCursor: encodeCursor(toCursor(last)) };
}
