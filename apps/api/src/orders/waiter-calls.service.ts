import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { WaiterCallRow } from '../database/step4.types';
import { AdminActor } from '../floor/tables.service';
import { RealtimeBus, STAFF_ROOM, tableRoom } from '../realtime/realtime.bus';
import { WaiterCallBody } from './orders.dto';

/** At most this many calls per session in the window — a way to stop a bored table. */
const CALL_LIMIT = 3;
const CALL_WINDOW_MINUTES = 10;

/**
 * Waiter calls: the bell on the table, with states so two waiters do not both walk
 * over, and a per-session budget so the console cannot be flooded.
 */
@Injectable()
export class WaiterCallsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  async create(sessionId: string, tableId: string, body: WaiterCallBody): Promise<WaiterCallRow> {
    const since = new Date(Date.now() - CALL_WINDOW_MINUTES * 60_000);
    const recent = await this.db.waiterCalls.recentCountForSession(sessionId, since);
    if (recent >= CALL_LIMIT) {
      throw new ApiError(
        'WAITER_CALL_LIMITED',
        'A waiter has already been called. Please give them a moment.',
        { headers: { 'Retry-After': String(CALL_WINDOW_MINUTES * 60) } },
      );
    }

    const call = await this.db.waiterCalls.create({
      tableId,
      sessionId,
      reason: body.reason,
      note: body.note ?? null,
    });

    await this.audit.record({
      action: 'waiter_call.create',
      entity: 'WaiterCall',
      entityId: call.id,
      metadata: { tableId, reason: body.reason },
    });

    this.bus.publish({
      room: STAFF_ROOM,
      event: 'waiter_call.created',
      payload: {
        id: call.id,
        tableId,
        reason: call.reason,
        createdAt: call.createdAt.toISOString(),
      },
    });
    this.bus.publish({
      room: tableRoom(tableId),
      event: 'waiter_call.state',
      payload: { id: call.id, status: call.status },
    });

    return call;
  }

  async listForSession(sessionId: string): Promise<WaiterCallRow[]> {
    return this.db.waiterCalls.list({ sessionId }, 20);
  }

  async listOpen(): Promise<WaiterCallRow[]> {
    const pending = await this.db.waiterCalls.list({ status: 'PENDING' }, 50);
    const acked = await this.db.waiterCalls.list({ status: 'ACKED' }, 50);
    return [...pending, ...acked];
  }

  async acknowledge(id: string, actor: AdminActor): Promise<WaiterCallRow> {
    const call = await this.db.waiterCalls.byId(id);
    if (!call) throw new ApiError('NOT_FOUND', 'No such waiter call.');
    if (call.status !== 'PENDING')
      throw new ApiError('CONFLICT', 'This call was already picked up.');

    const updated = await this.db.waiterCalls.update(id, {
      status: 'ACKED',
      ackedById: actor.id,
      ackedAt: new Date(),
    });

    await this.audit.record({
      action: 'waiter_call.ack',
      entity: 'WaiterCall',
      entityId: id,
      after: { status: 'ACKED' },
      actorId: actor.id,
    });
    this.bus.publish({
      room: tableRoom(call.tableId),
      event: 'waiter_call.state',
      payload: { id, status: 'ACKED' },
    });
    this.bus.publish({
      room: STAFF_ROOM,
      event: 'waiter_call.state',
      payload: { id, status: 'ACKED' },
    });

    return updated;
  }

  async complete(id: string, actor: AdminActor): Promise<WaiterCallRow> {
    const call = await this.db.waiterCalls.byId(id);
    if (!call) throw new ApiError('NOT_FOUND', 'No such waiter call.');
    if (call.status === 'DONE' || call.status === 'CANCELLED') {
      throw new ApiError('CONFLICT', 'This call is already closed.');
    }

    const updated = await this.db.waiterCalls.update(id, {
      status: 'DONE',
      doneById: actor.id,
      doneAt: new Date(),
    });

    await this.audit.record({
      action: 'waiter_call.done',
      entity: 'WaiterCall',
      entityId: id,
      after: { status: 'DONE' },
      actorId: actor.id,
    });
    this.bus.publish({
      room: tableRoom(call.tableId),
      event: 'waiter_call.state',
      payload: { id, status: 'DONE' },
    });
    this.bus.publish({
      room: STAFF_ROOM,
      event: 'waiter_call.state',
      payload: { id, status: 'DONE' },
    });

    return updated;
  }
}
