import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { AppConfigService } from '../config/config.module';
import { RealtimeBus, STAFF_ROOM } from '../realtime/realtime.bus';

/**
 * Payment velocity, by traffic class (D-38).
 *
 * The old rule counted *every* attempt per client address and blocked at twenty an
 * hour. That is the wrong key for a restaurant: every table in the room shares the
 * venue's public address, so a busy Friday and a card-testing script look identical,
 * and the first forty guests of the evening would be refused. Worse, the counter was
 * blind to the signal that actually matters — a run of *failed* attempts.
 *
 * So the venue and the outside world are measured differently:
 *
 *  * **Off-site** keeps the strict per-address cap over *all* attempts. There is no
 *    shared-address excuse out there: one address making twenty payment attempts an
 *    hour is a script, a stolen token list, or a proxy.
 *  * **Venue** never blocks on a bare address. It counts **failed** attempts per
 *    device, because trying a stolen card until it works is a per-device behaviour;
 *    a table that has simply mis-tapped its PIN is not the enemy. A per-table cap
 *    bounds one table, and a venue-wide ceiling that only *alerts* covers the
 *    pathological case without turning one busy hour into a lockout.
 *
 * Everything here is per process and in memory, like the counter it replaces: a
 * restart clears the window, and the authoritative, durable bounds remain the
 * per-session attempt cap (`enforceFraudLimits`, read from the database) and the
 * per-bill payment rows. What the in-memory window adds is speed and the ability to
 * look at outcomes, not to be the only guard.
 */

/** Same shape the rate-limit guard accepts for `X-Device-Id`. */
const DEVICE_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export interface PaymentAttempt {
  readonly paymentId: string;
  readonly sessionId: string;
  readonly tableId: string;
  readonly deviceKey: string;
  readonly ip: string | null;
  readonly venue: boolean;
}

/** What the caller knows before a payment row exists. */
export type AttemptIdentity = Omit<PaymentAttempt, 'paymentId'>;

export type VelocityAlertKind = 'VENUE_CEILING' | 'VENUE_FAILURES' | 'DEVICE_BLOCKED';

const ALERT_COOLDOWN_MS = 15 * 60 * 1000;

@Injectable()
export class PaymentVelocityService {
  private readonly logger = new Logger(PaymentVelocityService.name);
  /** window key → timestamps of attempts (or failures, for the failure maps). */
  private readonly attempts = new Map<string, number[]>();
  private readonly failures = new Map<string, number[]>();
  /** paymentId → what we knew when it was started, so a later failure can be attributed. */
  private readonly pending = new Map<string, AttemptIdentity>();
  /** paymentId → when it was started, so `pending` stays bounded. */
  private readonly startedAt = new Map<string, number>();
  private readonly lastAlertAt = new Map<string, number>();

  constructor(
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
  ) {}

  /**
   * The device a request comes from. A browser that sends `X-Device-Id` is believed
   * (it is a hint, not an identity), otherwise the session is the device — one table
   * holds one session token, so a script that rotates sessions still runs into the
   * per-table and per-venue bounds.
   */
  static deviceKeyOf(header: string | null | undefined, sessionId: string): string {
    const candidate = (header ?? '').trim();
    if (DEVICE_KEY.test(candidate)) return `dev:${candidate}`;
    return `ses:${sessionId}`;
  }

  /**
   * Decide whether this attempt may start, and record it. Throws `PAYMENT_LIMIT_EXCEEDED`
   * — the same code the guest UI already understands — when the caller is blocked.
   */
  async admit(identity: AttemptIdentity, now = Date.now()): Promise<void> {
    const limits = this.config.all.paymentVelocity;
    const windowMs = limits.windowMinutes * 60_000;

    if (!identity.venue) {
      // Off-site: strict, per address, all attempts. No address means no key, and
      // the per-session cap is then the only bound — as before.
      if (!identity.ip) return;
      const key = `ip:${identity.ip}`;
      const hits = this.since(this.attempts, key, now, windowMs);
      if (hits.length >= limits.maxAttempts) {
        this.logger.warn('off-site payment velocity limit hit', { attempts: hits.length });
        throw new ApiError(
          'PAYMENT_LIMIT_EXCEEDED',
          'Too many payment attempts from this device. Ask a waiter for help.',
        );
      }
      hits.push(now);
      return;
    }

    // Venue: failures are per device, attempts are per table, and the room as a
    // whole only ever produces an alert.
    const deviceFailures = this.since(this.failures, `device:${identity.deviceKey}`, now, windowMs);
    if (deviceFailures.length >= limits.venueDeviceFailureLimit) {
      this.logger.warn('venue device blocked after repeated failed attempts', {
        failures: deviceFailures.length,
      });
      throw new ApiError(
        'PAYMENT_LIMIT_EXCEEDED',
        'Too many failed payment attempts on this device. Ask a waiter for help.',
      );
    }

    const tableHits = this.since(this.attempts, `table:${identity.tableId}`, now, windowMs);
    if (tableHits.length >= limits.venueTableMaxAttempts) {
      this.logger.warn('venue table attempt cap hit', { attempts: tableHits.length });
      throw new ApiError(
        'PAYMENT_LIMIT_EXCEEDED',
        'Too many payment attempts on this table. Ask a waiter for help.',
      );
    }
    tableHits.push(now);

    const venueHits = this.since(this.attempts, 'venue', now, windowMs);
    venueHits.push(now);
    if (venueHits.length > limits.venueCeilingAttempts) {
      await this.alert('VENUE_CEILING', {
        attempts: venueHits.length,
        ceiling: limits.venueCeilingAttempts,
        windowMinutes: limits.windowMinutes,
      });
    }
  }

  /** Remember which device/table a payment belongs to, so its outcome can be attributed. */
  remember(paymentId: string, identity: AttemptIdentity, now = Date.now()): void {
    this.pending.set(paymentId, identity);
    this.startedAt.set(paymentId, now);
    // The map is bounded by in-flight payments; anything older than the window can
    // no longer affect a decision, so it is dropped.
    if (this.pending.size > 5_000) {
      const cutoff = now - this.config.all.paymentVelocity.windowMinutes * 60_000;
      for (const [id, started] of this.startedAt) {
        if (started < cutoff) {
          this.startedAt.delete(id);
          this.pending.delete(id);
        }
      }
    }
  }

  /**
   * A failed or declined attempt is the card-testing signal. It is counted per device
   * for venue traffic, and a burst across the room raises an alert — but it never
   * blocks tables that were not involved.
   */
  async recordFailure(paymentId: string, now = Date.now()): Promise<void> {
    const identity = this.pending.get(paymentId);
    if (!identity || !identity.venue) return;
    const limits = this.config.all.paymentVelocity;
    const windowMs = limits.windowMinutes * 60_000;

    const deviceFailures = this.since(this.failures, `device:${identity.deviceKey}`, now, windowMs);
    deviceFailures.push(now);
    const venueFailures = this.since(this.failures, 'venue', now, windowMs);
    venueFailures.push(now);

    if (deviceFailures.length === limits.venueDeviceFailureLimit) {
      this.logger.warn('venue device reached the failed-attempt limit', {
        failures: deviceFailures.length,
      });
      await this.alert('DEVICE_BLOCKED', {
        failures: deviceFailures.length,
        tableId: identity.tableId,
      });
    }
    if (venueFailures.length >= limits.venueFailureAlert) {
      await this.alert('VENUE_FAILURES', {
        failures: venueFailures.length,
        threshold: limits.venueFailureAlert,
        windowMinutes: limits.windowMinutes,
      });
    }
  }

  recordSuccess(paymentId: string): void {
    this.pending.delete(paymentId);
    this.startedAt.delete(paymentId);
  }

  /** Exposed for tests and for the health/debug surface: what the window currently holds. */
  snapshot(now = Date.now()): { attempts: number; failures: number; devicesBlocked: string[] } {
    const windowMs = this.config.all.paymentVelocity.windowMinutes * 60_000;
    const deviceLimit = this.config.all.paymentVelocity.venueDeviceFailureLimit;
    return {
      attempts: this.since(this.attempts, 'venue', now, windowMs).length,
      failures: this.since(this.failures, 'venue', now, windowMs).length,
      devicesBlocked: [...this.failures.entries()]
        .filter(([key]) => key.startsWith('device:'))
        .filter(([, stamps]) => stamps.filter((at) => at >= now - windowMs).length >= deviceLimit)
        .map(([key]) => key.slice('device:'.length)),
    };
  }

  /** Sliding window, pruned in place so the maps cannot grow without bound. */
  private since(
    store: Map<string, number[]>,
    key: string,
    now: number,
    windowMs: number,
  ): number[] {
    const cutoff = now - windowMs;
    const kept = (store.get(key) ?? []).filter((at) => at >= cutoff);
    store.set(key, kept);
    if (store.size > 20_000) this.forget(store, cutoff);
    return kept;
  }

  private forget(store: Map<string, number[]>, cutoff: number): void {
    for (const [key, stamps] of store) {
      if (!stamps.some((at) => at >= cutoff)) store.delete(key);
    }
  }

  /**
   * An alert, not a block. Rate-limited per kind so a busy room produces one entry
   * and one staff broadcast rather than one per attempt.
   */
  private async alert(kind: VelocityAlertKind, detail: Record<string, unknown>): Promise<void> {
    const last = this.lastAlertAt.get(kind) ?? 0;
    const now = Date.now();
    if (now - last < ALERT_COOLDOWN_MS) return;
    this.lastAlertAt.set(kind, now);

    this.logger.warn(`payment velocity alert: ${kind}`, detail);
    this.bus.publish({
      room: STAFF_ROOM,
      event: 'payment.velocity_alert',
      payload: { kind, ...detail },
    });
    await this.audit.record({
      action: 'payment.velocity_alert',
      entity: 'Payment',
      entityId: null,
      metadata: { kind, ...detail },
    });
  }
}
