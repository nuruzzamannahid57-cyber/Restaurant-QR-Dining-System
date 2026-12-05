'use client';

import { useCallback } from 'react';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';

interface Change {
  changeBp: number | null;
  changePercent: string | null;
}

interface Summary {
  range: { from: string; to: string; days: number };
  current: { orders: number; revenue: string; refunds: string; aov: string };
  comparisons: { dod: { change: { orders: Change; revenue: Change; aov: Change } } };
}

interface Budget {
  budget: { maxCount: number; maxValue: string };
  used: { count: number; value: string };
  alertPercent: number;
}

const dayRange = (): string => {
  const to = new Date();
  const from = new Date(to.getTime() - 6 * 86_400_000);
  return `from=${from.toISOString().slice(0, 10)}&to=${to.toISOString().slice(0, 10)}`;
};

/** Today at a glance: money, orders, and how much prize budget is left. */
export default function AdminDashboard(): ReactNode {
  const { t, locale } = useI18n();

  const summary = usePolledResource<Summary>(
    useCallback(() => api(`/admin/analytics/summary?${dayRange()}`), []),
    { intervalMs: 60_000 },
  );
  const prizes = usePolledResource<Budget>(
    useCallback(() => api('/admin/prizes/budget'), []),
    { intervalMs: 60_000 },
  );

  const change = (value: Change | undefined): string => {
    if (!value || value.changePercent === null) return '—';
    const sign = (value.changeBp ?? 0) >= 0 ? '+' : '';
    return `${sign}${value.changePercent}%`;
  };

  const usedPercent =
    prizes.data && Number(prizes.data.budget.maxValue) > 0
      ? Math.min(
          100,
          Math.round((Number(prizes.data.used.value) / Number(prizes.data.budget.maxValue)) * 100),
        )
      : 0;

  return (
    <div className="grid grid--two">
      <section className="card">
        <h2>{t('admin.analytics')}</h2>
        {summary.error && <p className="error">{summary.error.message}</p>}
        {summary.data && (
          <>
            <p className="small muted">
              {summary.data.range.from} → {summary.data.range.to}
            </p>
            <div className="line line--total" style={{ fontSize: '1.25rem' }}>
              <span>{t('admin.revenue')}</span>
              <span className="price">{formatMoney(summary.data.current.revenue, locale)}</span>
            </div>
            <div className="line">
              <span>{t('admin.orders')}</span>
              <span className="price">{summary.data.current.orders}</span>
            </div>
            <div className="line">
              <span>AOV</span>
              <span className="price">{formatMoney(summary.data.current.aov, locale)}</span>
            </div>
            <div className="line">
              <span>DoD</span>
              <span className="price">{change(summary.data.comparisons.dod.change.revenue)}</span>
            </div>
          </>
        )}
      </section>

      <section className="card">
        <h2>{t('admin.prizeBudget')}</h2>
        {prizes.data ? (
          <>
            <p className="small muted">
              {prizes.data.used.count} / {prizes.data.budget.maxCount} ·{' '}
              {formatMoney(prizes.data.used.value, locale)} /{' '}
              {formatMoney(prizes.data.budget.maxValue, locale)}
            </p>
            <div className="progress" aria-hidden="true">
              <span
                className="progress__step progress__step--done"
                style={{ flex: Math.max(usedPercent, 1) }}
              />
              <span className="progress__step" style={{ flex: Math.max(100 - usedPercent, 1) }} />
            </div>
            {usedPercent >= prizes.data.alertPercent && (
              <p className="badge badge--warn">
                {usedPercent}% ≥ {prizes.data.alertPercent}%
              </p>
            )}
          </>
        ) : (
          <p className="muted">{t('common.loading')}</p>
        )}
      </section>
    </div>
  );
}
