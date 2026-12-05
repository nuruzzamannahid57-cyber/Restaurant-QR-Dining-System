import { Inject, Injectable } from '@nestjs/common';
import { comparePaisa, fromPaisaBig, toPaisa } from '@qrdining/shared';
import { AuditService } from '../audit/audit.service';
import { ApiError } from '../common/problem';
import { businessWeekdayHour, businessDayLabel } from '../common/business-time';
import { DB } from '../database/database.module';
import { Db } from '../database/db.port';
import type { OrderWithItems, SessionRow } from '../database/step4.types';
import type { PaymentRow, RefundRow, ReviewRow } from '../database/billing.types';
import { ExportSheet } from './export';
import { AnalyticsRange, MAX_EXPORT_ROWS, QueryBudget } from './query-budget';

export interface Change {
  /** Basis points (1/100 of a percent) — exact integer arithmetic. */
  readonly changeBp: number | null;
  /** `changeBp` as a 2-decimal percentage string, or null when the base is 0. */
  readonly changePercent: string | null;
}

export interface MoneyTotals {
  readonly orders: number;
  readonly revenue: string;
  readonly refunds: string;
  readonly aov: string;
}

export interface Comparison {
  readonly range: { from: string; to: string };
  readonly previous: MoneyTotals;
  readonly current: MoneyTotals;
  readonly change: { orders: Change; revenue: Change; aov: Change };
}

interface WindowData {
  readonly orders: OrderWithItems[];
  readonly payments: PaymentRow[];
  readonly refunds: RefundRow[];
  readonly sessions: SessionRow[];
  readonly reviews: ReviewRow[];
}

/**
 * Read-only analytics over the operational tables.
 *
 * Money never becomes a float: every amount is converted to integer paisa,
 * summed as `BigInt`, and only then turned back into a decimal string. Percent
 * changes are basis points for the same reason — a 12.345 % change is either
 * exactly representable or it is not, and rounding at the edge is honest about
 * it.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly budget: QueryBudget,
    private readonly audit: AuditService,
  ) {}

  async summary(range: AnalyticsRange): Promise<{
    range: { from: string; to: string; days: number };
    current: MoneyTotals;
    comparisons: { dod: Comparison; mom: Comparison; yoy: Comparison };
  }> {
    return this.budget.run(async () => {
      const [current, dod, mom, yoy] = await Promise.all([
        this.totals(range),
        this.totals(this.budget.previousWindow(range)),
        this.totals(this.budget.shifted(range, -1)),
        this.totals(this.shiftedYears(range, -1)),
      ]);
      return {
        range: { from: range.fromLabel, to: range.toLabel, days: range.days },
        current,
        comparisons: {
          dod: this.comparison(current, dod, this.budget.previousWindow(range)),
          mom: this.comparison(current, mom, this.budget.shifted(range, -1)),
          yoy: this.comparison(current, yoy, this.shiftedYears(range, -1)),
        },
      };
    });
  }

  async timeseries(range: AnalyticsRange): Promise<{
    range: { from: string; to: string; days: number };
    points: { date: string; orders: number; revenue: string; refunds: string }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const buckets = new Map<string, { orders: number; revenue: bigint; refunds: bigint }>();
      for (let day = 0; day < range.days; day += 1) {
        const label = businessDayLabel(new Date(range.from.getTime() + day * 86_400_000));
        buckets.set(label, { orders: 0, revenue: 0n, refunds: 0n });
      }
      for (const order of data.orders) {
        if (order.status === 'CANCELLED') continue;
        const label = businessDayLabel(order.placedAt);
        const bucket = buckets.get(label);
        if (!bucket) continue;
        bucket.orders += 1;
        bucket.revenue += orderRevenue(order);
      }
      for (const refund of data.refunds) {
        const label = businessDayLabel(refund.processedAt ?? refund.createdAt);
        const bucket = buckets.get(label);
        if (bucket) bucket.refunds += BigInt(toPaisa(refund.amount));
      }
      return {
        range: { from: range.fromLabel, to: range.toLabel, days: range.days },
        points: [...buckets.entries()].map(([date, bucket]) => ({
          date,
          orders: bucket.orders,
          revenue: fromPaisaBig(bucket.revenue),
          refunds: fromPaisaBig(bucket.refunds),
        })),
      };
    });
  }

  async topItems(
    range: AnalyticsRange,
    limit: number,
  ): Promise<{
    range: { from: string; to: string };
    items: {
      menuItemId: string;
      name: { en: string; bn: string | null };
      quantity: number;
      revenue: string;
    }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const totals = new Map<
        string,
        { nameEn: string; nameBn: string | null; quantity: number; revenue: bigint }
      >();
      for (const order of data.orders) {
        if (order.status === 'CANCELLED') continue;
        for (const item of order.items) {
          if (item.status === 'CANCELLED') continue;
          const entry = totals.get(item.menuItemId) ?? {
            nameEn: item.nameEnSnapshot,
            nameBn: item.nameBnSnapshot,
            quantity: 0,
            revenue: 0n,
          };
          entry.quantity += item.quantity;
          entry.revenue += BigInt(toPaisa(item.unitPrice)) * BigInt(item.quantity);
          totals.set(item.menuItemId, entry);
        }
      }
      const items = [...totals.entries()]
        .sort(
          ([, left], [, right]) =>
            right.quantity - left.quantity || Number(right.revenue - left.revenue),
        )
        .slice(0, limit)
        .map(([menuItemId, entry]) => ({
          menuItemId,
          name: { en: entry.nameEn, bn: entry.nameBn },
          quantity: entry.quantity,
          revenue: fromPaisaBig(entry.revenue),
        }));
      return { range: { from: range.fromLabel, to: range.toLabel }, items };
    });
  }

  async peakHours(range: AnalyticsRange): Promise<{
    range: { from: string; to: string };
    buckets: { weekday: number; hour: number; orders: number; revenue: string }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const buckets = new Map<
        string,
        { weekday: number; hour: number; orders: number; revenue: bigint }
      >();
      for (const order of data.orders) {
        if (order.status === 'CANCELLED') continue;
        const { weekday, hour } = businessWeekdayHour(order.placedAt);
        const key = `${weekday}:${hour}`;
        const bucket = buckets.get(key) ?? { weekday, hour, orders: 0, revenue: 0n };
        bucket.orders += 1;
        bucket.revenue += orderRevenue(order);
        buckets.set(key, bucket);
      }
      return {
        range: { from: range.fromLabel, to: range.toLabel },
        buckets: [...buckets.values()]
          .sort((left, right) => left.weekday - right.weekday || left.hour - right.hour)
          .map((bucket) => ({
            weekday: bucket.weekday,
            hour: bucket.hour,
            orders: bucket.orders,
            revenue: fromPaisaBig(bucket.revenue),
          })),
      };
    });
  }

  async paymentMethods(range: AnalyticsRange): Promise<{
    range: { from: string; to: string };
    methods: { method: string; payments: number; amount: string; share: string }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const totals = new Map<string, { payments: number; amount: bigint }>();
      let grand = 0n;
      for (const payment of data.payments) {
        const entry = totals.get(payment.method) ?? { payments: 0, amount: 0n };
        entry.payments += 1;
        entry.amount += BigInt(toPaisa(payment.amount));
        grand += BigInt(toPaisa(payment.amount));
        totals.set(payment.method, entry);
      }
      return {
        range: { from: range.fromLabel, to: range.toLabel },
        methods: [...totals.entries()]
          .sort(([, left], [, right]) => comparePaisa(right.amount, left.amount))
          .map(([method, entry]) => ({
            method,
            payments: entry.payments,
            amount: fromPaisaBig(entry.amount),
            share: grand === 0n ? '0.00' : basisPoints(entry.amount, grand),
          })),
      };
    });
  }

  async tableTurnover(range: AnalyticsRange): Promise<{
    range: { from: string; to: string };
    overall: { sessions: number; tables: number; averageMinutes: number; sessionsPerTable: string };
    tables: {
      tableId: string;
      tableNumber: number | null;
      sessions: number;
      averageMinutes: number;
    }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const tables = new Map(
        (await this.db.tables.list()).map((table) => [table.id, table.number]),
      );
      const perTable = new Map<string, { sessions: number; totalMinutes: number }>();
      let totalMinutes = 0;
      for (const session of data.sessions) {
        const minutes = sessionMinutes(session);
        totalMinutes += minutes;
        const entry = perTable.get(session.tableId) ?? { sessions: 0, totalMinutes: 0 };
        entry.sessions += 1;
        entry.totalMinutes += minutes;
        perTable.set(session.tableId, entry);
      }
      return {
        range: { from: range.fromLabel, to: range.toLabel },
        overall: {
          sessions: data.sessions.length,
          tables: perTable.size,
          averageMinutes:
            data.sessions.length === 0 ? 0 : Math.round(totalMinutes / data.sessions.length),
          sessionsPerTable:
            perTable.size === 0 ? '0.00' : (data.sessions.length / perTable.size).toFixed(2),
        },
        tables: [...perTable.entries()]
          .sort(([, left], [, right]) => right.sessions - left.sessions)
          .map(([tableId, entry]) => ({
            tableId,
            tableNumber: tables.get(tableId) ?? null,
            sessions: entry.sessions,
            averageMinutes: Math.round(entry.totalMinutes / entry.sessions),
          })),
      };
    });
  }

  async ratings(range: AnalyticsRange): Promise<{
    range: { from: string; to: string };
    average: string;
    count: number;
    distribution: Record<'1' | '2' | '3' | '4' | '5', number>;
    byType: { type: string; count: number; average: string }[];
  }> {
    return this.budget.run(async () => {
      const data = await this.load(range);
      const distribution: Record<'1' | '2' | '3' | '4' | '5', number> = {
        '1': 0,
        '2': 0,
        '3': 0,
        '4': 0,
        '5': 0,
      };
      const byType = new Map<string, { count: number; total: number }>();
      let total = 0;
      let count = 0;
      for (const review of data.reviews) {
        const bucket = String(review.rating) as keyof typeof distribution;
        distribution[bucket] = (distribution[bucket] ?? 0) + 1;
        total += review.rating;
        count += 1;
        const entry = byType.get(review.type) ?? { count: 0, total: 0 };
        entry.count += 1;
        entry.total += review.rating;
        byType.set(review.type, entry);
      }
      return {
        range: { from: range.fromLabel, to: range.toLabel },
        // Integer average, 2 decimals: 4.33 rather than 4.3333333333.
        average: count === 0 ? '0.00' : (total / count).toFixed(2),
        count,
        distribution,
        byType: [...byType.entries()].map(([type, entry]) => ({
          type,
          count: entry.count,
          average: (entry.total / entry.count).toFixed(2),
        })),
      };
    });
  }

  /** The exported sheets, capped by row count before anything is serialised. */
  async exportSheets(range: AnalyticsRange): Promise<ExportSheet[]> {
    const data = await this.budget.run(() => this.load(range));
    const rows = data.orders.length + data.payments.length + data.refunds.length;
    if (rows > MAX_EXPORT_ROWS) {
      throw new ApiError(
        'ANALYTICS_EXPORT_TOO_LARGE',
        `That range has ${rows} rows; narrow it to under ${MAX_EXPORT_ROWS}.`,
      );
    }

    const daily = new Map<string, { orders: number; revenue: bigint; refunds: bigint }>();
    for (const order of data.orders) {
      if (order.status === 'CANCELLED') continue;
      const label = businessDayLabel(order.placedAt);
      const bucket = daily.get(label) ?? { orders: 0, revenue: 0n, refunds: 0n };
      bucket.orders += 1;
      bucket.revenue += orderRevenue(order);
      daily.set(label, bucket);
    }
    for (const refund of data.refunds) {
      const label = businessDayLabel(refund.processedAt ?? refund.createdAt);
      const bucket = daily.get(label);
      if (bucket) bucket.refunds += BigInt(toPaisa(refund.amount));
    }

    const items = await this.topItemsUnbudgeted(data, 100);
    const methodTotals = new Map<string, { payments: number; amount: bigint }>();
    for (const payment of data.payments) {
      const entry = methodTotals.get(payment.method) ?? { payments: 0, amount: 0n };
      entry.payments += 1;
      entry.amount += BigInt(toPaisa(payment.amount));
      methodTotals.set(payment.method, entry);
    }

    return [
      {
        name: 'Daily',
        header: ['Date', 'Orders', 'Revenue (BDT)', 'Refunds (BDT)', 'Net (BDT)'],
        rows: [...daily.entries()]
          .sort(([left], [right]) => (left < right ? -1 : 1))
          .map(([date, bucket]) => [
            date,
            bucket.orders,
            fromPaisaBig(bucket.revenue),
            fromPaisaBig(bucket.refunds),
            signedPaisa(bucket.revenue - bucket.refunds),
          ]),
      },
      {
        name: 'Top items',
        header: ['Item', 'Item (BN)', 'Quantity', 'Revenue (BDT)'],
        rows: items.map((item) => [item.name.en, item.name.bn, item.quantity, item.revenue]),
      },
      {
        name: 'Payments',
        header: ['Method', 'Payments', 'Amount (BDT)'],
        rows: [...methodTotals.entries()]
          .sort(([, left], [, right]) => comparePaisa(right.amount, left.amount))
          .map(([method, entry]) => [method, entry.payments, fromPaisaBig(entry.amount)]),
      },
    ];
  }

  async recordExport(range: AnalyticsRange, format: string, actorId: string): Promise<void> {
    await this.audit.record({
      action: 'analytics.exported',
      entity: 'Analytics',
      entityId: `${range.fromLabel}_${range.toLabel}`,
      actorId,
      metadata: { format, from: range.fromLabel, to: range.toLabel, days: range.days },
    });
  }

  // ── internals ────────────────────────────────────────────────────────

  private async load(range: AnalyticsRange): Promise<WindowData> {
    const from = range.from;
    const to = range.to;
    const [orders, payments, refunds, sessions, reviews] = await Promise.all([
      this.db.analytics.ordersBetween(from, to),
      this.db.analytics.paymentsSettledBetween(from, to),
      this.db.analytics.refundsProcessedBetween(from, to),
      this.db.analytics.sessionsBetween(from, to),
      this.db.analytics.reviewsBetween(from, to),
    ]);
    return { orders, payments, refunds, sessions, reviews };
  }

  private async totals(range: AnalyticsRange): Promise<MoneyTotals> {
    const data = await this.load(range);
    const orders = data.orders.filter((order) => order.status !== 'CANCELLED');
    const revenue = data.payments.reduce(
      (total, payment) => total + BigInt(toPaisa(payment.amount)),
      0n,
    );
    const refunds = data.refunds.reduce(
      (total, refund) => total + BigInt(toPaisa(refund.amount)),
      0n,
    );
    const net = revenue - refunds;
    return {
      orders: orders.length,
      revenue: fromPaisaBig(revenue),
      refunds: fromPaisaBig(refunds),
      aov: orders.length === 0 ? '0.00' : fromPaisaBig(roundedDiv(net, BigInt(orders.length))),
    };
  }

  private comparison(
    current: MoneyTotals,
    previous: MoneyTotals,
    range: AnalyticsRange,
  ): Comparison {
    const base = previous;
    return {
      range: { from: range.fromLabel, to: range.toLabel },
      previous: base,
      current,
      change: {
        orders: change(BigInt(current.orders), BigInt(base.orders)),
        revenue: change(BigInt(toPaisa(current.revenue)), BigInt(toPaisa(base.revenue))),
        aov: change(BigInt(toPaisa(current.aov)), BigInt(toPaisa(base.aov))),
      },
    };
  }

  private shiftedYears(range: AnalyticsRange, years: number): AnalyticsRange {
    const shift = (date: Date) => {
      const copy = new Date(date);
      copy.setUTCFullYear(copy.getUTCFullYear() + years);
      return copy;
    };
    return {
      ...range,
      from: shift(range.from),
      to: shift(range.to),
      fromLabel: iso(shift(range.from)),
      toLabel: iso(shift(range.to)),
    };
  }

  private async topItemsUnbudgeted(
    data: WindowData,
    limit: number,
  ): Promise<{ name: { en: string; bn: string | null }; quantity: number; revenue: string }[]> {
    const totals = new Map<
      string,
      { nameEn: string; nameBn: string | null; quantity: number; revenue: bigint }
    >();
    for (const order of data.orders) {
      if (order.status === 'CANCELLED') continue;
      for (const item of order.items) {
        if (item.status === 'CANCELLED') continue;
        const entry = totals.get(item.menuItemId) ?? {
          nameEn: item.nameEnSnapshot,
          nameBn: item.nameBnSnapshot,
          quantity: 0,
          revenue: 0n,
        };
        entry.quantity += item.quantity;
        entry.revenue += BigInt(toPaisa(item.unitPrice)) * BigInt(item.quantity);
        totals.set(item.menuItemId, entry);
      }
    }
    return [...totals.values()]
      .sort(
        (left, right) =>
          right.quantity - left.quantity || comparePaisa(right.revenue, left.revenue),
      )
      .slice(0, limit)
      .map((entry) => ({
        name: { en: entry.nameEn, bn: entry.nameBn },
        quantity: entry.quantity,
        revenue: fromPaisaBig(entry.revenue),
      }));
  }
}

/** Money strings are non-negative by contract; a net figure can be negative. */
export function signedPaisa(paisa: bigint): string {
  return paisa < 0n ? `-${fromPaisaBig(-paisa)}` : fromPaisaBig(paisa);
}

function orderRevenue(order: OrderWithItems): bigint {
  return order.items
    .filter((item) => item.status !== 'CANCELLED')
    .reduce((total, item) => total + BigInt(toPaisa(item.unitPrice)) * BigInt(item.quantity), 0n);
}

function sessionMinutes(session: SessionRow): number {
  const end = session.closedAt ?? new Date();
  return Math.max(0, Math.round((end.getTime() - session.startedAt.getTime()) / 60_000));
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Rounds half away from zero, on integers only. */
function roundedDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) return 0n;
  const negative = numerator < 0n !== denominator < 0n;
  const absNumerator = numerator < 0n ? -numerator : numerator;
  const absDenominator = denominator < 0n ? -denominator : denominator;
  const rounded = (absNumerator * 2n + absDenominator) / (absDenominator * 2n);
  return negative ? -rounded : rounded;
}

function change(current: bigint, previous: bigint): Change {
  if (previous === 0n) {
    return { changeBp: null, changePercent: null };
  }
  const bp = roundedDiv((current - previous) * 10_000n, previous);
  return { changeBp: Number(bp), changePercent: percentString(bp) };
}

/** Basis points → "-12.34" / "0.00". */
export function percentString(bp: bigint): string {
  const negative = bp < 0n;
  const abs = negative ? -bp : bp;
  const whole = abs / 100n;
  const fraction = abs % 100n;
  return `${negative ? '-' : ''}${whole}.${fraction.toString().padStart(2, '0')}`;
}

/** `part / total` as a percentage string with 2 decimals, integer arithmetic. */
function basisPoints(part: bigint, total: bigint): string {
  // part/total as a percentage: basis points, then the same 2-dp formatter.
  return percentString(roundedDiv(part * 10_000n, total));
}
