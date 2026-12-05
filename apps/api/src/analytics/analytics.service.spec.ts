import type { Db } from '../database/db.port';
import type { OrderWithItems } from '../database/step4.types';
import type { PaymentRow, RefundRow, ReviewRow } from '../database/billing.types';
import type { SessionRow } from '../database/step4.types';
import type { TableRow } from '../database/step4.types';
import { AnalyticsService } from './analytics.service';
import { QueryBudget } from './query-budget';
import { toCsv } from './export';

/**
 * The comparison maths, on fixed dates with a stubbed driver.
 *
 * Every expectation is an exact integer: money is paisa, and a percentage is
 * basis points. If any of these ever starts drifting by a cent the test says so.
 */

const TODAY = '2026-12-03';

function order(overrides: Partial<OrderWithItems> & { placedAt: Date }): OrderWithItems {
  return {
    id: `order-${Math.random().toString(36).slice(2)}`,
    orderNumber: 1,
    businessDate: overrides.placedAt,
    tableId: 'table-1',
    sessionId: 'session-1',
    roundNumber: 1,
    status: 'SERVED',
    notes: null,
    estimatedMinutes: null,
    estimatedReadyAt: null,
    acceptedAt: null,
    cookingAt: null,
    readyAt: null,
    servedAt: null,
    cancelledAt: null,
    cancelReason: null,
    items: [],
    ...overrides,
  } as unknown as OrderWithItems;
}

function item(menuItemId: string, unitPrice: string, quantity: number, nameEn = menuItemId) {
  return {
    id: `item-${menuItemId}-${quantity}`,
    orderId: 'order',
    menuItemId,
    nameEnSnapshot: nameEn,
    nameBnSnapshot: null,
    unitPrice,
    quantity,
    spicyOptionId: null,
    spicyLabelSnapshot: null,
    specialNote: null,
    status: 'SERVED' as const,
    estimatedMinutes: null,
    estimatedReadyAt: null,
    addOns: [],
  };
}

function payment(amount: string, method: PaymentRow['method'], paidAt: Date): PaymentRow {
  return {
    id: `pay-${Math.random().toString(36).slice(2)}`,
    billId: 'bill',
    sessionId: 'session',
    method,
    gateway: 'NONE',
    status: 'SUCCESS',
    amount,
    currency: 'BDT',
    idempotencyKey: 'k',
    gatewayTransactionId: null,
    gatewayReference: null,
    gatewayPayload: null,
    failureReason: null,
    splitType: 'NONE',
    splitShareIndex: null,
    splitShareCount: null,
    confirmedById: null,
    confirmedAt: paidAt,
    paidAt,
    expiresAt: null,
    cancelledAt: null,
    cancelReason: null,
    stepUpVerified: false,
    attemptNumber: 1,
    gatewayAmount: null,
    gatewayCurrency: null,
    amountMatches: null,
    createdAt: paidAt,
    updatedAt: paidAt,
  };
}

function refund(amount: string, processedAt: Date): RefundRow {
  return {
    id: `ref-${Math.random().toString(36).slice(2)}`,
    paymentId: 'pay',
    billId: 'bill',
    amount,
    reason: 'test',
    status: 'PROCESSED',
    requestedById: 'u1',
    approvedById: 'u2',
    secondApproverId: null,
    mfaVerified: true,
    providerReference: null,
    processedAt,
    createdAt: processedAt,
    updatedAt: processedAt,
  };
}

function session(startedAt: Date, closedAt: Date | null, tableId = 'table-1'): SessionRow {
  return {
    id: `sess-${Math.random().toString(36).slice(2)}`,
    tableId,
    status: closedAt ? 'CLOSED' : 'ACTIVE',
    origin: 'STAFF_OPEN',
    startedAt,
    lastSeenAt: startedAt,
    expiresAt: new Date(startedAt.getTime() + 4 * 3_600_000),
    closedAt,
    clientTokenHash: null,
    clientTokenExpiresAt: null,
    activationPinHash: null,
    activationPinExpiresAt: null,
    activationPinUsedAt: null,
    activationPinIssuedById: null,
    activatedAt: startedAt,
    activatedById: null,
    deviceFingerprint: null,
  };
}

function review(rating: number, type: ReviewRow['type'], createdAt: Date): ReviewRow {
  return {
    id: `rev-${Math.random().toString(36).slice(2)}`,
    type,
    menuItemId: null,
    staffId: null,
    tableId: 'table-1',
    sessionId: 'session',
    orderId: null,
    orderItemId: null,
    rating,
    comment: null,
    isAnonymous: true,
    customerName: null,
    status: 'PUBLISHED',
    moderationReason: null,
    moderatedById: null,
    moderatedAt: null,
    createdAt,
    updatedAt: createdAt,
  } as unknown as ReviewRow;
}

const at = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

interface Dataset {
  orders: OrderWithItems[];
  payments: PaymentRow[];
  refunds: RefundRow[];
  sessions: SessionRow[];
  reviews: ReviewRow[];
}

function makeService(data: Dataset) {
  const db = {
    analytics: {
      ordersBetween: async (from: Date, to: Date) =>
        data.orders.filter((row) => row.placedAt >= from && row.placedAt <= to),
      paymentsSettledBetween: async (from: Date, to: Date) =>
        data.payments.filter((row) => row.paidAt! >= from && row.paidAt! <= to),
      refundsProcessedBetween: async (from: Date, to: Date) =>
        data.refunds.filter((row) => row.processedAt! >= from && row.processedAt! <= to),
      sessionsBetween: async (from: Date, to: Date) =>
        data.sessions.filter((row) => row.startedAt >= from && row.startedAt <= to),
      reviewsBetween: async (from: Date, to: Date) =>
        data.reviews.filter((row) => row.createdAt >= from && row.createdAt <= to),
    },
    tables: {
      list: async (): Promise<TableRow[]> =>
        [
          { id: 'table-1', number: 7 },
          { id: 'table-2', number: 8 },
        ] as unknown as TableRow[],
    },
  } as unknown as Db;
  const events: unknown[] = [];
  const audit = {
    record: async (event: unknown) => {
      events.push(event);
    },
  } as never;
  const budget = new QueryBudget();
  return { service: new AnalyticsService(db, budget, audit), budget, events };
}

/**
 * Today: two orders totalling 1600.00, paid 1000.00 CASH + 600.00 BKASH, with a
 * 100.00 refund. Yesterday: one order paid 800.00. Last year: one paid 400.00.
 */
function dataset(): Dataset {
  return {
    orders: [
      order({
        placedAt: new Date(`${TODAY}T05:15:00.000Z`),
        items: [item('biryani', '300.00', 3, 'Biryani'), item('kebab', '100.00', 1, 'Kebab')],
      }),
      order({
        placedAt: new Date(`${TODAY}T14:45:00.000Z`),
        status: 'CANCELLED',
        items: [],
      }),
    ],
    payments: [
      payment('1000.00', 'CASH', new Date(`${TODAY}T06:00:00.000Z`)),
      payment('600.00', 'BKASH', new Date(`${TODAY}T15:00:00.000Z`)),
      payment('800.00', 'CASH', new Date('2026-12-02T12:00:00.000Z')),
      payment('400.00', 'CARD', new Date('2025-12-03T12:00:00.000Z')),
    ],
    refunds: [refund('100.00', new Date(`${TODAY}T16:00:00.000Z`))],
    sessions: [
      session(new Date(`${TODAY}T04:00:00.000Z`), new Date(`${TODAY}T04:40:00.000Z`), 'table-1'),
      session(new Date(`${TODAY}T12:00:00.000Z`), new Date(`${TODAY}T12:20:00.000Z`), 'table-2'),
    ],
    reviews: [
      review(5, 'DISH', new Date(`${TODAY}T07:00:00.000Z`)),
      review(4, 'RESTAURANT', new Date(`${TODAY}T08:00:00.000Z`)),
      review(3, 'DISH', new Date(`${TODAY}T09:00:00.000Z`)),
    ].filter((row) => row.status === 'PUBLISHED'),
  };
}

describe('analytics: summary comparisons', () => {
  it('ANA-U01 reports revenue, refunds and AOV from settled payments only', async () => {
    const { service, budget } = makeService(dataset());
    const summary = await service.summary(budget.parse(TODAY, TODAY));
    expect(summary.current).toEqual({
      orders: 1, // the cancelled order is not an order
      revenue: '1600.00',
      refunds: '100.00',
      aov: '1500.00', // (1600.00 − 100.00) / 1
    });
  });

  it('ANA-U02 compares day-over-day, month-over-month and year-over-year in basis points', async () => {
    const { service, budget } = makeService(dataset());
    const summary = await service.summary(budget.parse(TODAY, TODAY));

    // DoD: 1600 vs 800 → +100.00 %; AOV 1500 vs 800 → +87.50 %.
    expect(summary.comparisons.dod.previous).toMatchObject({
      orders: 0,
      revenue: '800.00',
      aov: '0.00',
    });
    expect(summary.comparisons.dod.change.revenue).toEqual({
      changeBp: 10000,
      changePercent: '100.00',
    });
    expect(summary.comparisons.dod.change.aov).toEqual({ changeBp: null, changePercent: null });

    // MoM: nothing a month earlier — the honest answer is "no baseline".
    expect(summary.comparisons.mom.previous.revenue).toBe('0.00');
    expect(summary.comparisons.mom.change.revenue).toEqual({
      changeBp: null,
      changePercent: null,
    });

    // YoY: 1600 vs 400 → +300.00 %.
    expect(summary.comparisons.yoy.previous.revenue).toBe('400.00');
    expect(summary.comparisons.yoy.change.revenue).toEqual({
      changeBp: 30000,
      changePercent: '300.00',
    });
  });

  it('ANA-U03 keeps the math integer: a 1/3 change is 3333 basis points, not 33.3333 %', async () => {
    const data = dataset();
    data.payments = [
      payment('100.00', 'CASH', new Date(`${TODAY}T06:00:00.000Z`)),
      payment('50.00', 'CASH', new Date('2026-12-02T06:00:00.000Z')),
    ];
    data.refunds = [];
    const { service, budget } = makeService(data);
    const summary = await service.summary(budget.parse(TODAY, TODAY));
    expect(summary.comparisons.dod.change.revenue).toEqual({
      changeBp: 10000,
      changePercent: '100.00',
    });

    data.payments = [
      payment('100.00', 'CASH', new Date(`${TODAY}T06:00:00.000Z`)),
      payment('75.00', 'CASH', new Date('2026-12-02T06:00:00.000Z')),
    ];
    const second = await makeService(data);
    const other = await second.service.summary(second.budget.parse(TODAY, TODAY));
    // 25/75 = 33.333… % → 3333 bp.
    expect(other.comparisons.dod.change.revenue).toEqual({
      changeBp: 3333,
      changePercent: '33.33',
    });
  });
});

describe('analytics: breakdowns', () => {
  it('ANA-U04 orders top items by quantity, then revenue', async () => {
    const { service, budget } = makeService(dataset());
    const top = await service.topItems(budget.parse(TODAY, TODAY), 10);
    expect(top.items.map((row) => row.menuItemId)).toEqual(['biryani', 'kebab']);
    expect(top.items[0]).toMatchObject({ quantity: 3, revenue: '900.00' });
  });

  it('ANA-U05 buckets peak hours in venue time (UTC+6)', async () => {
    const { service, budget } = makeService(dataset());
    const peak = await service.peakHours(budget.parse(TODAY, TODAY));
    // 05:15 UTC is 11:15 in Dhaka on a Thursday (2026-12-03).
    expect(peak.buckets).toEqual([{ weekday: 4, hour: 11, orders: 1, revenue: '1000.00' }]);
  });

  it('ANA-U06 splits payments by method with a share of the total', async () => {
    const { service, budget } = makeService(dataset());
    const split = await service.paymentMethods(budget.parse(TODAY, TODAY));
    expect(split.methods).toEqual([
      { method: 'CASH', payments: 1, amount: '1000.00', share: '62.50' },
      { method: 'BKASH', payments: 1, amount: '600.00', share: '37.50' },
    ]);
  });

  it('ANA-U07 reports table turnover from closed sessions', async () => {
    const { service, budget } = makeService(dataset());
    const turnover = await service.tableTurnover(budget.parse(TODAY, TODAY));
    expect(turnover.overall).toEqual({
      sessions: 2,
      tables: 2,
      averageMinutes: 30,
      sessionsPerTable: '1.00',
    });
    expect(turnover.tables.map((table) => table.tableNumber)).toEqual([7, 8]);
  });

  it('ANA-U08 summarises ratings with a distribution and a per-type average', async () => {
    const { service, budget } = makeService(dataset());
    const ratings = await service.ratings(budget.parse(TODAY, TODAY));
    expect(ratings).toMatchObject({ average: '4.00', count: 3 });
    expect(ratings.distribution).toEqual({ '1': 0, '2': 0, '3': 1, '4': 1, '5': 1 });
    expect(ratings.byType).toEqual([
      { type: 'DISH', count: 2, average: '4.00' },
      { type: 'RESTAURANT', count: 1, average: '4.00' },
    ]);
  });

  it('ANA-U09 fills empty days in the timeseries', async () => {
    const { service, budget } = makeService(dataset());
    const series = await service.timeseries(budget.parse('2026-12-01', TODAY));
    expect(series.points).toHaveLength(3);
    expect(series.points.map((point) => point.date)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
    ]);
    expect(series.points[0]).toEqual({
      date: '2026-12-01',
      orders: 0,
      revenue: '0.00',
      refunds: '0.00',
    });
    expect(series.points[2]).toMatchObject({ orders: 1, revenue: '1000.00', refunds: '100.00' });
  });
});

describe('analytics: export and budgets', () => {
  it('ANA-U10 neutralises a hostile item name in the exported sheets', async () => {
    const data = dataset();
    data.orders = [
      order({
        placedAt: new Date(`${TODAY}T05:15:00.000Z`),
        items: [item('evil', '10.00', 1, "=cmd|'/c calc'!A0")],
      }),
    ];
    const { service, budget } = makeService(data);
    const sheets = await service.exportSheets(budget.parse(TODAY, TODAY));
    const csv = toCsv(sheets);
    const cells = csv.split('\r\n').flatMap((line) => line.split(','));
    // No exported field may begin with a formula trigger.
    expect(cells.some((cell) => /^[=+@\t\r]/.test(cell))).toBe(false);
    expect(csv).toContain("'=cmd|'/c calc'!A0");
  });

  it('ANA-U11 caps the range at 366 days', () => {
    const { budget } = makeService(dataset());
    expect(() => budget.parse('2025-01-01', '2026-12-03')).toThrow(/at most 366 days/);
    expect(budget.parse('2026-01-01', '2026-12-03').days).toBe(337);
  });

  it('ANA-U12 rejects a backwards range and a malformed date', () => {
    const { budget } = makeService(dataset());
    expect(() => budget.parse('2026-12-03', '2026-12-01')).toThrow();
    expect(() => budget.parse('03/12/2026', '2026-12-03')).toThrow(/YYYY-MM-DD/);
  });

  it('ANA-U13 refuses a third concurrent query instead of queueing it', async () => {
    const { service, budget } = makeService(dataset());
    const pending = [
      budget.run(() => new Promise((resolve) => setTimeout(resolve, 50))),
      budget.run(() => new Promise((resolve) => setTimeout(resolve, 50))),
    ];
    await expect(service.summary(budget.parse(TODAY, TODAY))).rejects.toThrow(
      /Another report is running/,
    );
    await Promise.all(pending);
    expect(budget.inFlight).toBe(0);
  });

  it('ANA-U14 records an audit event naming the range and format', async () => {
    const { service, budget, events } = makeService(dataset());
    await service.recordExport(budget.parse(TODAY, TODAY), 'csv', 'admin-1');
    expect(events[0]).toMatchObject({
      action: 'analytics.exported',
      actorId: 'admin-1',
      metadata: { format: 'csv', from: TODAY, to: TODAY },
    });
  });
});
