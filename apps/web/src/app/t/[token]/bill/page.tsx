'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { api, describeError } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import type { Bill } from '@/lib/types';

/**
 * The bill.
 *
 * The guest can ask for it, apply a prize code they won at the table, and pay.
 * Every figure comes from the server; the screen adds nothing up itself, because a
 * bill the guest can see must be the bill the cashier can see.
 */
export default function BillPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t, locale, pick } = useI18n();
  const { sessionToken } = useGuest();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'request' | 'prize' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(
    null,
  );

  const bill = usePolledResource<Bill>(
    useCallback(() => api<Bill>('/bills/current', { sessionToken }), [sessionToken]),
    { intervalMs: 10_000, enabled: Boolean(sessionToken) },
  );

  const requestBill = async () => {
    setBusy('request');
    setNotice(null);
    try {
      await api('/bills/request', { method: 'POST', sessionToken });
      setNotice({ tone: 'ok', text: t('bill.requested') });
      await bill.reload();
    } catch (error) {
      setNotice({ tone: 'error', text: describeError(error).message });
    } finally {
      setBusy(null);
    }
  };

  const applyPrize = async () => {
    if (code.trim().length < 4) return;
    setBusy('prize');
    setNotice(null);
    try {
      await api('/bills/coupon', { method: 'POST', body: { code: code.trim() }, sessionToken });
      setNotice({ tone: 'ok', text: t('bill.applyPrize') });
      setCode('');
      await bill.reload();
    } catch (error) {
      setNotice({ tone: 'error', text: describeError(error).message });
    } finally {
      setBusy(null);
    }
  };

  const data = bill.data;

  return (
    <GuestFrame title={t('bill.title')} requireSession={Boolean(sessionToken)}>
      {notice && (
        <div className={notice.tone === 'ok' ? 'notice' : 'notice notice--warn'} role="status">
          <span className={notice.tone === 'error' ? 'error' : undefined}>{notice.text}</span>
        </div>
      )}

      {bill.error && (
        <div className="card">
          <p className="muted">{bill.error.message}</p>
          <Link className="btn btn--secondary" href={`/t/${token}/menu`}>
            {t('nav.menu')}
          </Link>
        </div>
      )}

      {data && (
        <div className="card">
          <h2>{t('bill.title')}</h2>
          <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 0.5rem' }}>
            {(data.lines ?? []).map((line) => (
              <li key={line.id} className="line">
                <span>
                  {line.quantity} × {pick(line.nameEn, line.nameBn)}
                </span>
                <span className="price">{formatMoney(line.lineTotal, locale)}</span>
              </li>
            ))}
          </ul>
          <div className="line">
            <span>{t('cart.subtotal')}</span>
            <span className="price">{formatMoney(data.subtotal, locale)}</span>
          </div>
          <div className="line">
            <span>
              {t('bill.vat')} ({data.vatPercent}%)
            </span>
            <span className="price">{formatMoney(data.vatAmount, locale)}</span>
          </div>
          <div className="line">
            <span>
              {t('bill.service')} ({data.serviceChargePercent}%)
            </span>
            <span className="price">{formatMoney(data.serviceChargeAmount, locale)}</span>
          </div>
          {Number(data.discountAmount) > 0 && (
            <div className="line">
              <span>{t('bill.discount')}</span>
              <span className="price">−{formatMoney(data.discountAmount, locale)}</span>
            </div>
          )}
          <div className="line line--total">
            <span>{t('bill.total')}</span>
            <span className="price">{formatMoney(data.total, locale)}</span>
          </div>

          <div className="row" style={{ marginTop: '1rem' }}>
            <button
              type="button"
              className="btn btn--secondary"
              onClick={requestBill}
              disabled={busy !== null}
            >
              {busy === 'request' ? t('common.loading') : t('bill.request')}
            </button>
            <Link className="btn btn--primary" href={`/t/${token}/pay`} style={{ flex: 1 }}>
              {t('pay.title')}
            </Link>
          </div>
        </div>
      )}

      {data && (
        <div className="card">
          <label className="field">
            <span>{t('bill.prize')}</span>
            <input
              className="input"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="GIFT-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={applyPrize}
            disabled={busy !== null || code.trim().length < 4}
          >
            {busy === 'prize' ? t('common.loading') : t('bill.applyPrize')}
          </button>
        </div>
      )}
    </GuestFrame>
  );
}
