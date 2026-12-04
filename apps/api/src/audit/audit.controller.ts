import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { Roles } from '../security/decorators';
import { RateLimit } from '../rate-limit/rate-limit.decorator';
import { parseLimit } from '../common/pagination';
import { parseOrThrow } from '../common/zod.pipe';
import { AuditService, ChainVerification } from './audit.service';
import { AuditLogRow } from '../database/db.types';

const querySchema = z
  .object({
    action: z.string().max(120).optional(),
    entity: z.string().max(80).optional(),
    entityId: z.string().max(80).optional(),
    actorId: z.string().uuid().optional(),
    actorType: z.enum(['STAFF', 'GUEST', 'SYSTEM']).optional(),
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    cursor: z.string().max(200).optional(),
    limit: z.string().optional(),
  })
  .strict();

export interface AuditLogView {
  id: string;
  seq: string;
  action: string;
  entity: string;
  entityId: string | null;
  actorId: string | null;
  actorType: string;
  ip: string | null;
  requestId: string | null;
  before: unknown;
  after: unknown;
  metadata: unknown;
  prevHash: string | null;
  hash: string;
  createdAt: string;
}

function toView(row: AuditLogRow): AuditLogView {
  return {
    id: row.id,
    seq: row.seq.toString(),
    action: row.action,
    entity: row.entity,
    entityId: row.entityId,
    actorId: row.userId,
    actorType: row.actorType,
    ip: row.ip,
    requestId: row.requestId,
    before: row.before,
    after: row.after,
    metadata: row.metadata,
    prevHash: row.prevHash,
    hash: row.hash,
    createdAt: row.createdAt.toISOString(),
  };
}

@Controller('admin/audit')
@Roles('ADMIN')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RateLimit({
    name: 'admin.audit.list',
    primary: { scope: 'account', burst: 60, windowSeconds: 60 },
  })
  async list(@Query() raw: Record<string, string>): Promise<{
    data: AuditLogView[];
    nextCursor: string | null;
  }> {
    const query = parseOrThrow(querySchema, raw);
    const page = await this.audit.list({
      action: query.action,
      entity: query.entity,
      entityId: query.entityId,
      actorId: query.actorId,
      actorType: query.actorType,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      cursor: query.cursor ?? null,
      limit: parseLimit(query.limit),
    });
    return { data: page.data.map(toView), nextCursor: page.nextCursor };
  }

  /** Recompute the whole chain; the endpoint the compliance question is about. */
  @Get('verify')
  @RateLimit({
    name: 'admin.audit.verify',
    primary: { scope: 'account', burst: 5, windowSeconds: 300 },
  })
  async verify(): Promise<ChainVerification> {
    return this.audit.verify();
  }
}
