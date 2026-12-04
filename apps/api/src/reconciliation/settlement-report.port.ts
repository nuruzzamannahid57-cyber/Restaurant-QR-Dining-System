import type { PaymentRow } from '../database/billing.types';

/** One line of the aggregator's settlement report. */
export interface SettlementLine {
  readonly reference: string;
  readonly amount: string;
  readonly currency: string;
}

export interface SettlementReport {
  readonly provider: PaymentRow['gateway'];
  readonly businessDate: Date;
  readonly lines: SettlementLine[];
}

export const SETTLEMENT_REPORT_SOURCE = Symbol('SETTLEMENT_REPORT_SOURCE');

/**
 * Where the aggregator's report comes from.
 *
 * SSLCommerz does not push a settlement file; a human downloads the day's report
 * from the merchant panel. The adapter therefore reads it from
 * `SETTLEMENT_REPORT_DIR` (one JSON file per provider and date), and a missing file
 * is a **FAILED** run with an alert — not a silent "everything matched", which is
 * how a reconciliation job becomes decorative.
 */
export interface SettlementReportSource {
  load(provider: PaymentRow['gateway'], businessDate: Date): Promise<SettlementLine[]>;
}
