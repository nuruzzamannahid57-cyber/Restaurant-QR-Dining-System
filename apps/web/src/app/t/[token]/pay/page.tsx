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
import { newIdempotencyKey } from '@/lib/outbox';
import type { Bill, Payment } from '@/lib/types';

/**
 * Payment.
 *
 * Before anything is charged, the screen repeats the restaurant name and table
 * number from the server's own answer. A sticker swapped onto another table's QR
 * then leads a guest to pay the wrong table's bill with their own money — and they
 * see the wrong number while doing it.
 *
 * The idempotency key is minted once per attempt and reused on retry, so a flaky
 * connection cannot produce two payments for one bill.
 */
export default function PayPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t, locale, pick } = useI18n();
  const { sessionToken, bootstrap } = useGuest();
  const [pending, setPending] = useState<{ payment: Payment; key: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const bill = usePolledResource<Bill>(
    useCallback(() => api<Bill>('/bills/current', { sessionToken }), [sessionToken]),
    { enabled: Boolean(sessionToken) },
  );

  const start = async (method: 'CASH' | 'BKASH' | 'CARD') => {
    setBusy(method);
    setError(null);
    const key = pending?.key ?? newIdempotencyKey();
    try {
      const payment = await api<Payment>('/payments', {
        method: 'POST',
        body: { method },
        sessionToken,
        idempotencyKey: key,
      });
      setPending({ payment, key });
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(null);
    }
  };

  const total = bill.data?.total;

  return (
    <GuestFrame title={t('pay.title')} requireSession={Boolean(sessionToken)}>
      {bootstrap && (
        <div className="card" data-testid="pay-table-banner">
          <p className="small muted" style={{ marginBottom: '0.25rem' }}>
            {t('pay.confirmTable')}
          </p>
          <p style={{ margin: 0, fontWeight: 700 }}>
            {t('pay.atTable')}: {pick(bootstrap.restaurant.nameEn, bootstrap.restaurant.nameBn)} ·{' '}
            {t('table.number')} {bootstrap.table.number}
          </p>
        </div>
      )}

      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}

      {total && (
        <div className="card">
          <div className="line line--total" style={{ borderTop: 0, marginTop: 0, paddingTop: 0 }}>
            <span>{t('bill.total')}</span>
            <span className="price">{formatMoney(total, locale)}</span>
          </div>
        </div>
      )}

      {pending ? (
        <div className="card">
          <h2>{t('pay.title')}</h2>
          <p className="muted">
            {pending.payment.method} · {formatMoney(pending.payment.amount, locale)}
          </p>
          <p className="badge badge--warn">{pending.payment.status}</p>
          {pending.payment.method === 'CASH' && <p className="small muted">{t('pay.cash')}</p>}
        </div>
      ) : (
        <div className="grid">
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => start('BKASH')}
            disabled={busy !== null || !total}
          >
            {busy === 'BKASH' ? t('common.loading') : 'bKash / Nagad / Rocket'}
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={() => start('CARD')}
            disabled={busy !== null || !total}
          >
            {busy === 'CARD' ? t('common.loading') : 'Card / Bank'}
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={() => start('CASH')}
            disabled={busy !== null || !total}
          >
            {busy === 'CASH' ? t('common.loading') : t('pay.cash')}
          </button>
        </div>
      )}

      <p style={{ marginTop: '1rem' }}>
        <Link href={`/t/${token}/review`}>{t('review.title')}</Link>
      </p>
    </GuestFrame>
  );
}
