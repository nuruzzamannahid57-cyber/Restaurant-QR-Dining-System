import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PaymentRow } from '../database/billing.types';
import { SettlementLine, SettlementReportSource } from './settlement-report.port';

/** `SETTLEMENT_REPORT_DIR/sslcommerz-2026-01-31.json` → `{ "lines": [...] }`. */
export class FileSettlementReportSource implements SettlementReportSource {
  constructor(private readonly directory: string) {}

  async load(provider: PaymentRow['gateway'], businessDate: Date): Promise<SettlementLine[]> {
    const day = businessDate.toISOString().slice(0, 10);
    const path = join(this.directory, `${provider.toLowerCase()}-${day}.json`);
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as {
      lines?: Array<{ reference?: unknown; amount?: unknown; currency?: unknown }>;
    };
    const lines = parsed.lines ?? [];
    return lines.map((line) => ({
      reference: String(line.reference ?? ''),
      amount: String(line.amount ?? ''),
      currency: String(line.currency ?? 'BDT'),
    }));
  }
}
