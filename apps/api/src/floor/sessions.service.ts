import { Inject, Injectable } from '@nestjs/common';
import { PasswordService } from '../auth/password.service';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { SeatingRequestRow, SessionRow, TableRow } from '../database/step4.types';
import { TrafficService } from '../traffic/traffic.service';
import { FLOOR } from './floor.constants';
import { GuestSessionView, SeatingRequestView, StaffSessionView } from './floor.view';
import { TablesService, AdminActor } from './tables.service';
import { generateActivationPin, generateSessionToken, hashSessionToken } from './tokens';

export interface GuestContext {
  readonly ip: string | null;
  readonly deviceFingerprint?: string | null;
}

/**
 * Table sessions: the thing that turns "someone scanned a sticker" into "this
 * phone may order at table 7".
 *
 * Two activation modes (D-03):
 *  * `STAFF_OPEN` — a waiter seats the party and the console hands out a session
 *    link/token. Nothing to guess, nothing printed.
 *  * `GUEST_PIN`  — the guest requests seating, a waiter approves and reads out a
 *    six-digit PIN that the guest types. The PIN is argon2id-hashed, single use,
 *    valid for minutes and never printed on the table card.
 *
 * In both modes the guest afterwards holds a 256-bit session token whose SHA-256 is
 * the only thing stored. Every guest request is scoped by that token, never by an
 * id supplied in the body — which is what makes the IDOR tests pass by
 * construction rather than by remembering to check.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tables: TablesService,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly traffic: TrafficService,
  ) {}

  // ── staff-driven lifecycle ────────────────────────────────────────────

  /** Opens a session and returns the guest credential exactly once. */
  async openByStaff(
    tableId: string,
    actor: AdminActor,
  ): Promise<{ session: SessionRow; sessionToken: string }> {
    const table = await this.tables.requireTable(tableId);
    const active = await this.db.tableSessions.activeByTable(tableId);
    if (active)
      throw new ApiError('TABLE_HAS_OPEN_SESSION', 'This table already has an open session.');

    const now = new Date();
    const sessionToken = generateSessionToken();
    const session = await this.db.tableSessions.create({
      tableId,
      status: 'ACTIVE',
      origin: 'STAFF_OPEN',
      startedAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + FLOOR.sessionTtlMinutes * 60_000),
      closedAt: null,
      clientTokenHash: hashSessionToken(sessionToken),
      clientTokenExpiresAt: new Date(now.getTime() + FLOOR.clientTokenTtlMinutes * 60_000),
      activationPinHash: null,
      activationPinExpiresAt: null,
      activationPinUsedAt: null,
      activationPinIssuedById: null,
      activatedAt: now,
      activatedById: actor.id,
      deviceFingerprint: null,
    });

    await this.db.tables.update(tableId, { status: 'OCCUPIED' });
    await this.audit.record({
      action: 'session.open',
      entity: 'TableSession',
      entityId: session.id,
      after: { tableId, tableNumber: table.number, origin: 'STAFF_OPEN' },
      actorId: actor.id,
    });

    return { session, sessionToken };
  }

  /**
   * Issues a one-time seating PIN for a table. Rotating the PIN invalidates the
   * previous one, so a PIN read out twice only works the first time.
   */
  async issuePin(
    tableId: string,
    actor: AdminActor,
  ): Promise<{ pin: string; expiresAt: Date; sessionId: string }> {
    await this.tables.requireTable(tableId);
    const now = new Date();
    const pin = generateActivationPin();
    const pinHash = await this.passwords.hash(pin);
    const expiresAt = new Date(now.getTime() + FLOOR.pinTtlMinutes * 60_000);

    const existing = await this.db.tableSessions.activeByTable(tableId);
    const session = existing
      ? await this.db.tableSessions.update(existing.id, {
          activationPinHash: pinHash,
          activationPinExpiresAt: expiresAt,
          activationPinUsedAt: null,
          activationPinIssuedById: actor.id,
        })
      : await this.db.tableSessions.create({
          tableId,
          status: 'ACTIVE',
          origin: 'GUEST_PIN',
          startedAt: now,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + FLOOR.sessionTtlMinutes * 60_000),
          closedAt: null,
          clientTokenHash: null,
          clientTokenExpiresAt: null,
          activationPinHash: pinHash,
          activationPinExpiresAt: expiresAt,
          activationPinUsedAt: null,
          activationPinIssuedById: actor.id,
          activatedAt: null,
          activatedById: actor.id,
          deviceFingerprint: null,
        });

    await this.audit.record({
      action: 'session.pin_issue',
      entity: 'TableSession',
      entityId: session.id,
      metadata: { tableId, expiresAt },
      actorId: actor.id,
    });

    return { pin, expiresAt, sessionId: session.id };
  }

  async close(sessionId: string, actor: AdminActor, reason: string): Promise<SessionRow> {
    const session = await this.db.tableSessions.byId(sessionId);
    if (!session) throw new ApiError('NOT_FOUND', 'No such session.');
    if (session.status !== 'ACTIVE')
      throw new ApiError('SESSION_CLOSED', 'This session is already closed.');

    const closed = await this.db.tableSessions.update(sessionId, {
      status: 'CLOSED',
      closedAt: new Date(),
      clientTokenHash: null,
      clientTokenExpiresAt: null,
      activationPinHash: null,
      activationPinExpiresAt: null,
    });
    await this.db.tables.update(session.tableId, { status: 'FREE' });

    await this.audit.record({
      action: 'session.close',
      entity: 'TableSession',
      entityId: sessionId,
      before: { status: session.status },
      after: { status: closed.status, reason },
      actorId: actor.id,
    });

    return closed;
  }

  // ── guest lifecycle ───────────────────────────────────────────────────

  async bootstrap(token: string) {
    const table = await this.tables.resolveToken(token);
    const settings = await this.db.settings.get();
    const active = await this.db.tableSessions.activeByTable(table.id);

    return {
      restaurant: { nameEn: settings.nameEn, nameBn: settings.nameBn, currency: 'BDT' as const },
      table: { number: table.number, label: table.label },
      session: {
        active: active !== null,
        requiresPin: active !== null && active.clientTokenHash === null,
      },
      acceptanceMode: FLOOR.acceptanceMode,
    };
  }

  /**
   * Verifies a seating PIN for the table behind `token`.
   *
   * Failure accounting lives on the table row (fail count + lock window) so that a
   * restart cannot reset an attacker's budget, and the response never says whether
   * the PIN belonged to another table.
   */
  async activateByPin(
    token: string,
    pin: string,
    context: GuestContext,
  ): Promise<{ sessionToken: string; session: GuestSessionView }> {
    const table = await this.tables.resolveToken(token);
    const now = new Date();

    if (table.activationLockedUntil && table.activationLockedUntil > now) {
      throw new ApiError('ACTIVATION_LOCKED', 'Too many attempts. Ask a waiter for help.', {
        headers: {
          'Retry-After': String(
            Math.ceil((table.activationLockedUntil.getTime() - now.getTime()) / 1000),
          ),
        },
      });
    }

    const session = await this.db.tableSessions.activeByTable(table.id);
    if (!session) throw new ApiError('SESSION_INVALID', 'This table is not seated yet.');
    if (!session.activationPinHash) {
      throw new ApiError('ACTIVATION_PIN_INVALID', 'Ask a waiter for a seating PIN.');
    }
    if (session.activationPinUsedAt) {
      throw new ApiError('ACTIVATION_PIN_INVALID', 'That PIN has already been used.');
    }
    if (!session.activationPinExpiresAt || session.activationPinExpiresAt <= now) {
      throw new ApiError(
        'ACTIVATION_PIN_EXPIRED',
        'That PIN has expired. Ask a waiter for a new one.',
      );
    }

    const ok = await this.passwords.verify(session.activationPinHash, pin);
    if (!ok) {
      await this.registerFailedActivation(table, now);
      throw new ApiError('ACTIVATION_PIN_INVALID', 'That PIN is not correct.');
    }

    const sessionToken = generateSessionToken();
    const updated = await this.db.tableSessions.update(session.id, {
      clientTokenHash: hashSessionToken(sessionToken),
      clientTokenExpiresAt: new Date(now.getTime() + FLOOR.clientTokenTtlMinutes * 60_000),
      activationPinUsedAt: now,
      activatedAt: now,
      deviceFingerprint: context.deviceFingerprint ?? null,
    });
    await this.db.tables.update(table.id, {
      status: 'OCCUPIED',
      activationFailCount: 0,
      activationLockedUntil: null,
    });

    await this.audit.record({
      action: 'session.activate',
      entity: 'TableSession',
      entityId: session.id,
      metadata: {
        tableId: table.id,
        tableNumber: table.number,
        source: this.traffic.classify(context.ip),
      },
      ip: context.ip,
    });

    return { sessionToken, session: this.toGuestView(updated, table) };
  }

  /** Resolves the bearer session token of a guest request. */
  async requireSession(
    sessionToken: string | undefined | null,
  ): Promise<{ session: SessionRow; table: TableRow }> {
    if (!sessionToken) throw new ApiError('SESSION_REQUIRED', 'Scan the table code to start.');
    const hash = hashSessionToken(sessionToken);
    const session = await this.db.tableSessions.byClientTokenHash(hash);
    if (!session || session.status !== 'ACTIVE') {
      throw new ApiError('SESSION_INVALID', 'This table session is no longer valid.');
    }
    const now = new Date();
    if (
      session.expiresAt <= now ||
      (session.clientTokenExpiresAt && session.clientTokenExpiresAt <= now)
    ) {
      throw new ApiError('SESSION_INVALID', 'This table session has expired.');
    }
    const table = await this.tables.requireTable(session.tableId);

    // Sliding expiry: a party that keeps ordering keeps its session alive.
    await this.db.tableSessions.update(session.id, { lastSeenAt: now });

    return { session, table };
  }

  async current(
    sessionToken: string | undefined | null,
  ): Promise<GuestSessionView & { origin: string }> {
    const { session, table } = await this.requireSession(sessionToken);
    return { ...this.toGuestView(session, table), origin: session.origin };
  }

  // ── seating requests ──────────────────────────────────────────────────

  async requestSeating(
    token: string,
    body: { partySize?: number; note?: string; deviceFingerprint?: string },
    context: GuestContext,
  ): Promise<{ id: string; expiresAt: Date }> {
    const table = await this.tables.resolveToken(token);
    const active = await this.db.tableSessions.activeByTable(table.id);
    if (active && active.clientTokenHash !== null) {
      throw new ApiError('TABLE_OCCUPIED', 'This table is already in use.');
    }

    const now = new Date();
    const pending = (await this.db.seatingRequests.listByTable(table.id)).filter(
      (request) => request.status === 'PENDING' && request.expiresAt > now,
    );
    if (pending.length > 0) {
      // One open request per table: a second tap must not spam the waiter console.
      return { id: pending[0]!.id, expiresAt: pending[0]!.expiresAt };
    }

    const request = await this.db.seatingRequests.create({
      tableId: table.id,
      sessionId: active?.id ?? null,
      status: 'PENDING',
      partySize: body.partySize ?? null,
      note: body.note ?? null,
      source: this.traffic.classify(context.ip),
      deviceFingerprint: body.deviceFingerprint ?? null,
      resolvedById: null,
      resolvedAt: null,
      expiresAt: new Date(now.getTime() + FLOOR.seatingRequestTtlMinutes * 60_000),
    });

    await this.audit.record({
      action: 'seating.request',
      entity: 'SeatingRequest',
      entityId: request.id,
      metadata: { tableId: table.id, tableNumber: table.number, source: request.source },
      ip: context.ip,
    });

    return { id: request.id, expiresAt: request.expiresAt };
  }

  async listSeatingRequests(): Promise<SeatingRequestView[]> {
    const pending = await this.db.seatingRequests.listPending(new Date(), 50);
    const views: SeatingRequestView[] = [];
    for (const request of pending) {
      const table = await this.db.tables.byId(request.tableId);
      views.push(this.toSeatingView(request, table?.number ?? 0));
    }
    return views;
  }

  /**
   * Approves a seating request and opens the table. The PIN — when the venue uses
   * guest activation — is generated here and returned to the waiter, never to the
   * guest who asked.
   */
  async approveSeatingRequest(
    requestId: string,
    actor: AdminActor,
  ): Promise<{
    session: StaffSessionView;
    sessionToken: string;
    pin: string | null;
    expiresAt: Date | null;
  }> {
    const request = await this.db.seatingRequests.byId(requestId);
    if (!request) throw new ApiError('NOT_FOUND', 'No such seating request.');
    if (request.status !== 'PENDING') {
      throw new ApiError('SEATING_REQUEST_NOT_PENDING', 'This request was already handled.');
    }

    const existing = await this.db.tableSessions.activeByTable(request.tableId);
    let sessionId: string;
    let sessionToken: string | null = null;

    if (existing) {
      sessionId = existing.id;
    } else {
      const opened = await this.openByStaff(request.tableId, actor);
      sessionId = opened.session.id;
      sessionToken = opened.sessionToken;
    }

    let pin: string | null = null;
    let expiresAt: Date | null = null;
    if (FLOOR.acceptanceMode === 'GUEST_PIN') {
      const issued = await this.issuePin(request.tableId, actor);
      pin = issued.pin;
      expiresAt = issued.expiresAt;
      await this.db.tableSessions.update(sessionId, {
        clientTokenHash: null,
        clientTokenExpiresAt: null,
      });
    }

    await this.db.seatingRequests.update(requestId, {
      status: 'APPROVED',
      resolvedById: actor.id,
      resolvedAt: new Date(),
      sessionId,
    });

    const session = await this.db.tableSessions.byId(sessionId);
    const table = await this.tables.requireTable(request.tableId);

    await this.audit.record({
      action: 'seating.approve',
      entity: 'SeatingRequest',
      entityId: requestId,
      after: { status: 'APPROVED', sessionId },
      metadata: { tableId: request.tableId, pinIssued: pin !== null },
      actorId: actor.id,
    });

    return {
      session: {
        ...this.toGuestView(session as SessionRow, table),
        origin: (session as SessionRow).origin,
        clientTokenExpiresAt: (session as SessionRow).clientTokenExpiresAt?.toISOString() ?? null,
      },
      sessionToken: sessionToken ?? '',
      pin,
      expiresAt,
    };
  }

  async declineSeatingRequest(requestId: string, actor: AdminActor): Promise<void> {
    const request = await this.db.seatingRequests.byId(requestId);
    if (!request) throw new ApiError('NOT_FOUND', 'No such seating request.');
    if (request.status !== 'PENDING') {
      throw new ApiError('SEATING_REQUEST_NOT_PENDING', 'This request was already handled.');
    }

    await this.db.seatingRequests.update(requestId, {
      status: 'DECLINED',
      resolvedById: actor.id,
      resolvedAt: new Date(),
    });

    await this.audit.record({
      action: 'seating.decline',
      entity: 'SeatingRequest',
      entityId: requestId,
      after: { status: 'DECLINED' },
      metadata: { tableId: request.tableId },
      actorId: actor.id,
    });
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private async registerFailedActivation(table: TableRow, now: Date): Promise<void> {
    const fails = table.activationFailCount + 1;
    const lock =
      fails >= FLOOR.pinMaxFails ? new Date(now.getTime() + FLOOR.pinLockMinutes * 60_000) : null;
    await this.db.tables.update(table.id, {
      activationFailCount: fails,
      activationLockedUntil: lock,
    });
    await this.audit.record({
      action: 'session.activation_failed',
      entity: 'DiningTable',
      entityId: table.id,
      metadata: { fails, locked: lock !== null },
    });
  }

  private toGuestView(session: SessionRow, table: TableRow): GuestSessionView {
    return {
      sessionId: session.id,
      table: { id: table.id, number: table.number, label: table.label },
      startedAt: session.startedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      status: session.status,
    };
  }

  private toSeatingView(request: SeatingRequestRow, tableNumber: number): SeatingRequestView {
    return {
      id: request.id,
      tableId: request.tableId,
      tableNumber,
      partySize: request.partySize,
      note: request.note,
      status: request.status,
      source: request.source,
      createdAt: request.createdAt.toISOString(),
      expiresAt: request.expiresAt.toISOString(),
    };
  }
}
