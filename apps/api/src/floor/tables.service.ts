import { Inject, Injectable } from '@nestjs/common';
import { StaffRole } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { TableRow } from '../database/step4.types';
import { CreateTableBody, UpdateTableBody } from './floor.dto';
import { FloorTableView } from './floor.view';
import { generateTableToken } from './tokens';

export interface AdminActor {
  readonly id: string;
  readonly role: StaffRole;
}

/**
 * Tables and their QR tokens.
 *
 * The token is generated here and never accepted from a client: a caller that
 * could choose its own token could also choose a token for another table. Rotation
 * revokes the old value immediately — an old printed card stops working the moment
 * it is replaced, which is the point of having rotation at all.
 */
@Injectable()
export class TablesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async floor(): Promise<FloorTableView[]> {
    const tables = await this.db.tables.list();
    const now = new Date();
    const rows: FloorTableView[] = [];

    for (const table of tables) {
      const session = await this.db.tableSessions.activeByTable(table.id);
      const requests = (await this.db.seatingRequests.listByTable(table.id)).filter(
        (request) => request.status === 'PENDING' && request.expiresAt > now,
      );
      rows.push({
        id: table.id,
        number: table.number,
        label: table.label,
        status: table.status,
        isActive: table.isActive,
        qrRevoked: table.tokenRevokedAt !== null,
        sessionId: session?.id ?? null,
        seatedAt: session?.startedAt.toISOString() ?? null,
        waitingSeatingRequests: requests.length,
        oldestSeatingRequestAt: requests.at(-1)?.createdAt.toISOString() ?? null,
      });
    }

    return rows;
  }

  async list(): Promise<TableRow[]> {
    return this.db.tables.list();
  }

  async requireTable(id: string): Promise<TableRow> {
    const table = await this.db.tables.byId(id);
    if (!table) throw new ApiError('TABLE_NOT_FOUND', 'No such table.');
    return table;
  }

  async create(body: CreateTableBody, actor: AdminActor): Promise<TableRow> {
    const existing = await this.db.tables.byNumber(body.number);
    if (existing) throw new ApiError('CONFLICT', `Table ${body.number} already exists.`);

    const table = await this.db.tables.create({
      number: body.number,
      label: body.label ?? null,
      token: generateTableToken(),
      tokenIssuedAt: new Date(),
      tokenRevokedAt: null,
      activationFailCount: 0,
      activationLockedUntil: null,
      status: 'FREE',
      isActive: body.isActive ?? true,
    });

    await this.audit.record({
      action: 'table.create',
      entity: 'DiningTable',
      entityId: table.id,
      after: { number: table.number, label: table.label, isActive: table.isActive },
      actorId: actor.id,
    });

    return table;
  }

  async update(id: string, body: UpdateTableBody, actor: AdminActor): Promise<TableRow> {
    const before = await this.requireTable(id);
    const updated = await this.db.tables.update(id, body);

    await this.audit.record({
      action: 'table.update',
      entity: 'DiningTable',
      entityId: id,
      before: { label: before.label, isActive: before.isActive },
      after: { label: updated.label, isActive: updated.isActive },
      actorId: actor.id,
    });

    return updated;
  }

  /**
   * Issues a fresh QR token. The previous token stops resolving immediately; any
   * guest who already activated keeps their session, because sessions are keyed on
   * the session token, not on the QR.
   */
  async rotateToken(id: string, actor: AdminActor): Promise<{ token: string; issuedAt: Date }> {
    const before = await this.requireTable(id);
    const token = generateTableToken();
    const issuedAt = new Date();
    await this.db.tables.update(id, { token, tokenIssuedAt: issuedAt, tokenRevokedAt: null });

    await this.audit.record({
      action: 'table.token_rotate',
      entity: 'DiningTable',
      entityId: id,
      before: { tokenIssuedAt: before.tokenIssuedAt },
      after: { tokenIssuedAt: issuedAt },
      actorId: actor.id,
      metadata: { reason: 'rotation' },
    });

    return { token, issuedAt };
  }

  async revokeToken(id: string, actor: AdminActor): Promise<TableRow> {
    const before = await this.requireTable(id);
    const updated = await this.db.tables.update(id, { tokenRevokedAt: new Date() });

    await this.audit.record({
      action: 'table.token_revoke',
      entity: 'DiningTable',
      entityId: id,
      before: { tokenRevokedAt: before.tokenRevokedAt },
      after: { tokenRevokedAt: updated.tokenRevokedAt },
      actorId: actor.id,
    });

    return updated;
  }

  /** Resolves a QR token to a table, or fails closed. Used by every guest route. */
  async resolveToken(token: string): Promise<TableRow> {
    const table = await this.db.tables.byToken(token);
    if (!table || !table.isActive || table.tokenRevokedAt !== null) {
      // One code for "unknown", "revoked" and "disabled": a scanner cannot tell
      // a retired QR from a forged one.
      throw new ApiError('TABLE_TOKEN_INVALID', 'This table code is no longer valid.');
    }
    return table;
  }
}
