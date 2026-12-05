'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { useStaff } from '@/lib/staff';

interface Settings {
  nameEn: string;
  nameBn: string;
  vatPercent: string;
  serviceChargePercent: string;
  gamesEnabled: boolean;
  gamePrizesEnabled: boolean;
  gamePrizeWinsPerDay: number;
  gamePrizeMinBillAmount: string;
  gamePrizeMaxDiscountAmount: string;
  gamePrizeDailyBudgetCount: number;
  gamePrizeDailyBudgetAmount: string;
  gamePrizeBudgetAlertPercent: number;
}

/**
 * Settings, including the prize switches.
 *
 * Prize settings are grouped and labelled with their consequence: they are the only
 * switches on this screen that spend money, so the operator sees the daily budget
 * (count and value) next to the toggle that turns payouts on. The API validates
 * every value again; this form only makes the policy legible.
 */
export default function AdminSettingsPage(): ReactNode {
  const { t } = useI18n();
  const { stepUp } = useStaff();
  const [draft, setDraft] = useState<Settings | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');

  const settings = usePolledResource<Settings>(
    useCallback(async () => {
      const data = await api<Settings>('/admin/settings');
      setDraft((current) => current ?? data);
      return data;
    }, []),
  );

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const token = await stepUp(password, totp, 'SETTINGS');
      await api('/admin/settings', {
        method: 'PATCH',
        headers: { 'X-Step-Up-Token': token },
        body: {
          nameEn: draft.nameEn,
          nameBn: draft.nameBn,
          vatPercent: Number(draft.vatPercent),
          serviceChargePercent: Number(draft.serviceChargePercent),
          gamesEnabled: draft.gamesEnabled,
          gamePrizesEnabled: draft.gamePrizesEnabled,
          gamePrizeWinsPerDay: draft.gamePrizeWinsPerDay,
          gamePrizeMinBillAmount: Number(draft.gamePrizeMinBillAmount),
          gamePrizeMaxDiscountAmount: Number(draft.gamePrizeMaxDiscountAmount),
          gamePrizeDailyBudgetCount: draft.gamePrizeDailyBudgetCount,
          gamePrizeDailyBudgetAmount: Number(draft.gamePrizeDailyBudgetAmount),
          gamePrizeBudgetAlertPercent: draft.gamePrizeBudgetAlertPercent,
        },
      });
      setNotice(t('admin.settings'));
      setPassword('');
      setTotp('');
      await settings.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const update = <K extends keyof Settings>(key: K, value: Settings[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));

  return (
    <section className="card">
      <h2>{t('admin.settings')}</h2>
      {settings.error && <p className="error">{settings.error.message}</p>}
      {draft && (
        <>
          <div className="grid grid--two">
            <label className="field">
              <span>Name (EN)</span>
              <input
                className="input"
                value={draft.nameEn}
                onChange={(event) => update('nameEn', event.target.value)}
              />
            </label>
            <label className="field">
              <span>নাম (বাংলা)</span>
              <input
                className="input"
                value={draft.nameBn}
                onChange={(event) => update('nameBn', event.target.value)}
              />
            </label>
            <label className="field">
              <span>VAT %</span>
              <input
                className="input"
                inputMode="decimal"
                value={draft.vatPercent}
                onChange={(event) => update('vatPercent', event.target.value)}
              />
            </label>
            <label className="field">
              <span>Service %</span>
              <input
                className="input"
                inputMode="decimal"
                value={draft.serviceChargePercent}
                onChange={(event) => update('serviceChargePercent', event.target.value)}
              />
            </label>
          </div>

          <h3>{t('nav.games')}</h3>
          <label className="row" style={{ minHeight: 44 }}>
            <input
              type="checkbox"
              checked={draft.gamesEnabled}
              onChange={(event) => update('gamesEnabled', event.target.checked)}
            />
            {t('games.title')}
          </label>
          <label className="row" style={{ minHeight: 44 }}>
            <input
              type="checkbox"
              checked={draft.gamePrizesEnabled}
              onChange={(event) => update('gamePrizesEnabled', event.target.checked)}
            />
            {t('admin.prizeBudget')}
          </label>

          <div className="grid grid--two">
            <label className="field">
              <span>{t('bill.prize')}</span>
              <input
                className="input"
                inputMode="decimal"
                value={draft.gamePrizeMaxDiscountAmount}
                onChange={(event) => update('gamePrizeMaxDiscountAmount', event.target.value)}
              />
            </label>
            <label className="field">
              <span>{t('cart.subtotal')}</span>
              <input
                className="input"
                inputMode="decimal"
                value={draft.gamePrizeMinBillAmount}
                onChange={(event) => update('gamePrizeMinBillAmount', event.target.value)}
              />
            </label>
            <label className="field">
              <span>{t('admin.orders')}</span>
              <input
                className="input"
                inputMode="numeric"
                value={draft.gamePrizeDailyBudgetCount}
                onChange={(event) =>
                  update('gamePrizeDailyBudgetCount', Number(event.target.value))
                }
              />
            </label>
            <label className="field">
              <span>{t('admin.revenue')}</span>
              <input
                className="input"
                inputMode="decimal"
                value={draft.gamePrizeDailyBudgetAmount}
                onChange={(event) => update('gamePrizeDailyBudgetAmount', event.target.value)}
              />
            </label>
          </div>

          <div className="row row--wrap">
            <label className="field" style={{ flex: 1 }}>
              <span>{t('staff.password')}</span>
              <input
                className="input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span>{t('staff.totp')}</span>
              <input
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                value={totp}
                onChange={(event) => setTotp(event.target.value)}
              />
            </label>
          </div>

          {notice && (
            <p className="badge badge--ok" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={busy || password.length === 0 || totp.length < 6}
            onClick={() => void save()}
          >
            {busy ? t('common.loading') : t('admin.settings')}
          </button>
        </>
      )}
    </section>
  );
}
