import { Inject, Injectable, Logger } from '@nestjs/common';
import { fromPaisa, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { AppConfigService } from '../config/config.module';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import { PaymentRow, ReconciliationRow } from '../database/billing.types';
import { RealtimeBus, STAFF_ROOM } from '../realtime/realtime.bus';
import {
  SETTLEMENT_REPORT_SOURCE,
  SettlementLine,
  SettlementReportSource,
} from './settlement-report.port';

export interface Mismatch {
  readonly kind: 'MISSING_AT_GATEWAY' | 'MISSING_IN_LEDGER' | 'AMOUNT_DIFFERS' | 'CURRENCY_DIFFERS';
  readonly reference: string;
  readonly expected: string | null;
  readonly settled: string | null;
}

export interface ReconciliationView {
  readonly businessDate: string;
  readonly provider: ReconciliationRow['provider'];
  readonly expectedAmount: string;
  readonly settledAmount: string;
  readonly paymentCount: number;
  readonly mismatchCount: number;
  readonly status: ReconciliationRow['status'];
  readonly mismatches: Mismatch[];
}

/**
 * Daily reconciliation: our settled payments against the aggregator's report.
 *
 * The comparison is by **reference**, not by total, because two offsetting errors
 * cancel out in a total and hide both. Anything that appears on one side only, or
 * whose amount or currency differs, is a mismatch; a mismatch is an alert (audit
 * entry, staff broadcast, error log) and never a silent adjustment — the ledger is
 * not rewritten to agree with the report, or the report becomes unfalsifiable.
 */
/** After this long without an ingested settlement report, the admin is told. */
const REPORT_MAX_AGE_HOURS = 48;

@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);
  private lastOverdueAlertDay: string | null = null;

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(SETTLEMENT_REPORT_SOURCE) private readonly source: SettlementReportSource,
    private readonly audit: AuditService,
    private readonly bus: RealtimeBus,
    private readonly config: AppConfigService,
  ) {}

  async runForDate(
    businessDate: Date,
    provider: PaymentRow['gateway'],
    lines?: SettlementLine[],
  ): Promise<ReconciliationView> {
    const day = startOfUtcDay(businessDate);
    const next = new Date(day.getTime() + 24 * 60 * 60 * 1000);
    const ours = await this.db.payments.listSettledBetween(day, next, provider);

    let report: SettlementLine[];
    let sourceFailed = false;
    try {
      report = lines ?? (await this.source.load(provider, day));
    } catch (error) {
      report = [];
      sourceFailed = true;
      this.logger.error('settlement report unavailable', {
        date: day.toISOString().slice(0, 10),
        reason: error instanceof Error ? error.name : 'unknown',
      });
    }

    const mismatches = compare(ours, report);
    const expectedPaise = ours.reduce((total, payment) => total + toPaisa(payment.amount), 0);
    const settledPaise = report.reduce((total, line) => total + toPaisa(line.amount), 0);

    const status: ReconciliationRow['status'] = sourceFailed
      ? 'FAILED'
      : mismatches.length > 0
        ? 'MISMATCH'
        : 'MATCHED';

    const existing = await this.db.reconciliation.forDate(day, provider);
    const data = {
      businessDate: day,
      provider,
      expectedAmount: fromPaisa(expectedPaise),
      settledAmount: fromPaisa(settledPaise),
      currency: 'BDT',
      paymentCount: ours.length,
      mismatchCount: mismatches.length,
      status,
      details: { mismatches, sourceFailed },
      finishedAt: new Date(),
    };
    const run = existing
      ? await this.db.reconciliation.update(existing.id, data)
      : await this.db.reconciliation.create(data);

    if (status !== 'MATCHED') {
      await this.audit.record({
        action: 'reconciliation.mismatch',
        entity: 'ReconciliationRun',
        entityId: run.id,
        metadata: {
          businessDate: day.toISOString().slice(0, 10),
          provider,
          status,
          expectedAmount: data.expectedAmount,
          settledAmount: data.settledAmount,
          mismatchCount: mismatches.length,
          mismatches: mismatches.slice(0, 20),
        },
      });
      this.bus.publish({
        room: STAFF_ROOM,
        event: 'reconciliation.mismatch',
        payload: {
          runId: run.id,
          businessDate: day.toISOString().slice(0, 10),
          status,
          mismatchCount: mismatches.length,
        },
      });
      this.logger.error('payment reconciliation mismatch', {
        businessDate: day.toISOString().slice(0, 10),
        provider,
        mismatches: mismatches.length,
      });
    }

    return {
      businessDate: day.toISOString().slice(0, 10),
      provider,
      expectedAmount: data.expectedAmount,
      settledAmount: data.settledAmount,
      paymentCount: data.paymentCount,
      mismatchCount: data.mismatchCount,
      status: data.status,
      mismatches,
    };
  }

  /** Yesterday, for the daily job and for the admin "run now" button. */
  async runYesterday(
    provider: PaymentRow['gateway'] = this.gatewayOfRecord(),
  ): Promise<ReconciliationView> {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return this.runForDate(yesterday, provider);
  }

  async history(limit = 30): Promise<ReconciliationRow[]> {
    return this.db.reconciliation.listRecent(limit);
  }

  /**
   * Silence is the failure mode nobody notices (D-40).
   *
   * A reconciliation run that cannot find its settlement file is already a `FAILED`
   * run and an alert, but the quieter case is that nobody downloads the file at all:
   * the daily job keeps failing, the alerts become background noise, and the person
   * who is supposed to upload the report has left. So the age of the last *ingested*
   * report is checked on every tick, and 48 hours without one is an admin alert in
   * its own right — separate from any single day's comparison.
   */
  async reportFreshness(now: Date = new Date()): Promise<{
    lastIngestedAt: Date | null;
    hoursSince: number | null;
    overdue: boolean;
  }> {
    const runs = await this.db.reconciliation.listRecent(30);
    const ingested = runs
      .filter((run) => run.status === 'MATCHED' || run.status === 'MISMATCH')
      .map((run) => run.finishedAt ?? run.businessDate)
      .sort((left, right) => right.getTime() - left.getTime())[0];

    if (!ingested) return { lastIngestedAt: null, hoursSince: null, overdue: true };
    const hoursSince = (now.getTime() - ingested.getTime()) / 3_600_000;
    return { lastIngestedAt: ingested, hoursSince, overdue: hoursSince > REPORT_MAX_AGE_HOURS };
  }

  /** Called by the job; alerts at most once a day so the alert itself stays meaningful. */
  async checkReportFreshness(now: Date = new Date()): Promise<boolean> {
    const freshness = await this.reportFreshness(now);
    if (!freshness.overdue) return false;

    const day = now.toISOString().slice(0, 10);
    if (this.lastOverdueAlertDay === day) return false;
    this.lastOverdueAlertDay = day;

    const detail = {
      lastIngestedAt: freshness.lastIngestedAt?.toISOString() ?? null,
      hoursSince: freshness.hoursSince === null ? null : Math.round(freshness.hoursSince),
      maxAgeHours: REPORT_MAX_AGE_HOURS,
    };
    this.logger.error('no settlement report has been ingested in 48 hours', detail);
    this.bus.publish({ room: STAFF_ROOM, event: 'reconciliation.report_overdue', payload: detail });
    await this.audit.record({
      action: 'reconciliation.report_overdue',
      entity: 'ReconciliationRun',
      entityId: null,
      metadata: detail,
    });
    return true;
  }

  private gatewayOfRecord(): PaymentRow['gateway'] {
    return this.config.all.payments.gateway === 'sslcommerz' ? 'SSLCOMMERZ' : 'MOCK';
  }
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** Reference-level comparison; see the class comment for why not totals. */
export function compare(
  ours: readonly PaymentRow[],
  report: readonly SettlementLine[],
): Mismatch[] {
  const mismatches: Mismatch[] = [];
  const byReference = new Map(report.map((line) => [line.reference, line]));
  const seen = new Set<string>();

  for (const payment of ours) {
    const reference = payment.gatewayReference ?? payment.gatewayTransactionId ?? payment.id;
    seen.add(reference);
    const line = byReference.get(reference);
    if (!line) {
      mismatches.push({
        kind: 'MISSING_AT_GATEWAY',
        reference,
        expected: payment.amount,
        settled: null,
      });
      continue;
    }
    if (line.currency !== payment.currency) {
      mismatches.push({
        kind: 'CURRENCY_DIFFERS',
        reference,
        expected: payment.currency,
        settled: line.currency,
      });
      continue;
    }
    if (toPaisa(line.amount) !== toPaisa(payment.amount)) {
      mismatches.push({
        kind: 'AMOUNT_DIFFERS',
        reference,
        expected: payment.amount,
        settled: line.amount,
      });
    }
  }

  for (const line of report) {
    if (!seen.has(line.reference)) {
      mismatches.push({
        kind: 'MISSING_IN_LEDGER',
        reference: line.reference,
        expected: null,
        settled: line.amount,
      });
    }
  }

  return mismatches;
}
