/**
 * Cursor pagination, shared shape only.
 *
 * The cursor value itself is produced and parsed by the server (a base64url
 * document) — the client treats it as opaque, which is the point: it can change
 * the sort key without a client release.
 */

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export interface Paginated<T> {
  readonly data: readonly T[];
  readonly nextCursor: string | null;
}
