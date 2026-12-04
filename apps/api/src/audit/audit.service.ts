import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { paginateResult } from '../common/pagination';
import { currentContext } from '../common/request-context';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { AuditActorType, AuditLogRow } from '../database/db.types';
import { canonicalJson } from './canonical-json';

export interface AuditEvent {
  readonly action: string;
  readonly entity: string;
  readonly entityId?: string | null;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly metadata?: unknown;
  readonly actorId?: string | null;
  readonly actorType?: AuditActorType;
  /** Overrides, for events that happen outside a request (seed, cron). */
  readonly ip?: string | null;
  readonly userAgent?: string | null;
  readonly requestId?: string | null;
  readonly at?: Date;
}

export interface AuditQuery {
  readonly action?: string;
  readonly entity?: string;
  readonly entityId?: string;
  readonly actorId?: string;
  readonly actorType?: AuditActorType;
  readonly from?: Date;
  readonly to?: Date;
  readonly cursor?: string | null;
  readonly limit: number;
}

export interface ChainVerification {
  readonly ok: boolean;
  readonly checked: number;
  readonly firstBrokenSeq: string | null;
  readonly reason: string | null;
}

/**
 * Append-only, hash-chained audit trail (D-15).
 *
 * Each row's hash covers its own content plus the previous row's hash, so editing
 * or deleting history is detectable; `verify()` recomputes the chain from
 * genesis. Appends are serialised in-process (a single chain head), which is
 * exactly as strong as the deployment's single-writer assumption — documented in
 * docs/architecture.md §9. A future multi-instance deployment moves the head
 * under a database advisory lock without changing the chain format.
 */
@Injectable()
export class AuditService {
  /** Serialises appends so two requests cannot both read the same chain head. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(@Inject(DB) private readonly db: Db) {}

  static hashOf(input: {
    prevHash: string | null;
    action: string;
    entity: string;
    entityId: string | null;
    actorType: string;
    userId: string | null;
    before: unknown;
    after: unknown;
    metadata: unknown;
    ip: string | null;
    userAgent: string | null;
    requestId: string | null;
    createdAt: Date;
  }): string {
    const payload = canonicalJson({
      prevHash: input.prevHash ?? 'GENESIS',
      action: input.action,
      entity: input.entity,
      entityId: input.entityId,
      actorType: input.actorType,
      userId: input.userId,
      before: input.before ?? null,
      after: input.after ?? null,
      metadata: input.metadata ?? null,
      ip: input.ip ?? null,
      userAgent: input.userAgent ?? null,
      requestId: input.requestId ?? null,
      createdAt: input.createdAt.toISOString(),
    });
    return createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  async record(event: AuditEvent): Promise<AuditLogRow> {
    const run = this.tail.then(() => this.append(event));
    // Keep the queue alive even if one append rejects, but propagate to the caller.
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async append(event: AuditEvent): Promise<AuditLogRow> {
    const context = currentContext();
    const createdAt = event.at ?? new Date();
    const prevHash = await this.db.audit.lastHash();
    const row = {
      action: event.action,
      entity: event.entity,
      entityId: event.entityId ?? null,
      actorType: event.actorType ?? (event.actorId ? 'STAFF' : 'SYSTEM'),
      userId: event.actorId ?? null,
      before: event.before ?? null,
      after: event.after ?? null,
      metadata: event.metadata ?? null,
      ip: event.ip ?? context?.clientIp ?? null,
      userAgent: event.userAgent ?? null,
      requestId: event.requestId ?? context?.requestId ?? null,
      createdAt,
      prevHash,
    };
    const hash = AuditService.hashOf(row);
    return this.db.audit.append({ ...row, hash });
  }

  async list(query: AuditQuery): Promise<{ data: AuditLogRow[]; nextCursor: string | null }> {
    const rows = await this.db.audit.list({
      action: query.action,
      entity: query.entity,
      entityId: query.entityId,
      actorId: query.actorId,
      actorType: query.actorType,
      from: query.from,
      to: query.to,
      cursorSeq: decodeSeqCursor(query.cursor),
      limit: query.limit + 1,
    });
    return paginateResult(rows, query.limit, (row) => ({ id: row.seq.toString() }));
  }

  async verify(maxRows = 100_000): Promise<ChainVerification> {
    let afterSeq: bigint | null = null;
    let previousHash: string | null = null;
    let checked = 0;

    for (;;) {
      const page = await this.db.audit.pageAscending(afterSeq, 500);
      if (page.length === 0) break;

      for (const row of page) {
        const recomputed = AuditService.hashOf(row);
        if (row.prevHash !== previousHash) {
          return {
            ok: false,
            checked,
            firstBrokenSeq: row.seq.toString(),
            reason: `prevHash does not link to seq ${row.seq - 1n}`,
          };
        }
        if (recomputed !== row.hash) {
          return {
            ok: false,
            checked,
            firstBrokenSeq: row.seq.toString(),
            reason: 'row content does not match its hash',
          };
        }
        previousHash = row.hash;
        afterSeq = row.seq;
        checked += 1;
        if (checked >= maxRows) {
          return {
            ok: false,
            checked,
            firstBrokenSeq: null,
            reason: 'chain longer than verifier limit',
          };
        }
      }
    }

    return { ok: true, checked, firstBrokenSeq: null, reason: null };
  }
}

function decodeSeqCursor(cursor: string | null | undefined): bigint | null {
  if (!cursor) return null;
  if (!/^\d{1,19}$/.test(cursor)) return null;
  return BigInt(cursor);
}
