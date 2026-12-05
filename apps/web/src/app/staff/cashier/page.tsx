'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { StaffFrame } from '@/components/staff-frame';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { useStaff } from '@/lib/staff';
import type { Bill, FloorTable, Payment } from '@/lib/types';

const STATUS_LABEL: Record<string, string> = {
  FREE: 'cashier.free',
  OCCUPIED: 'cashier.occupied',
  BOOKED: 'cashier.booked',
  BILL_REQUESTED: 'cashier.billRequested',
};

/**
 * The cashier console.
 *
 * Table-first: the floor grid shows Free / Occupied / Booked / Bill requested, and
 * tapping a table loads its open bill and its payments. Confirming cash is a
 * step-up action, so the till asks for the operator's password and TOTP right
 * there — the token is minted for the single confirmation, not cached.
 */
export default function CashierPage(): ReactNode {
  const { t, locale } = useI18n();
  const { stepUp } = useStaff();
  const [selected, setSelected] = useState<FloorTable | null>(null);
  const [bill, setBill] = useState<{ bill: Bill; payments: Payment[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');

  const floor = usePolledResource<FloorTable[]>(
    useCallback(async () => {
      const payload = await api<FloorTable[] | { data: FloorTable[] }>('/staff/tables');
      return Array.isArray(payload) ? payload : payload.data;
    }, []),
    { intervalMs: 8000 },
  );

  const loadBill = useCallback(async (table: FloorTable) => {
    setSelected(table);
    setBill(null);
    setError(null);
    try {
      const result = await api<{ bill: Bill; payments: Payment[] }>(
        `/staff/tables/${table.id}/bill`,
      );
      setBill(result);
    } catch (caught) {
      setError(describeError(caught).message);
    }
  }, []);

  // Keep the selected table's bill fresh while it is open.
  useEffect(() => {
    if (!selected) return;
    const timer = setInterval(() => void loadBill(selected), 10_000);
    return () => clearInterval(timer);
  }, [selected, loadBill]);

  const confirmCash = async (payment: Payment) => {
    setBusy(true);
    setError(null);
    try {
      const token = await stepUp(password, totp, 'CASH_CONFIRM');
      await api(`/staff/payments/${payment.id}/cash-confirm`, {
        method: 'POST',
        headers: { 'X-Step-Up-Token': token },
      });
      setPassword('');
      setTotp('');
      if (selected) await loadBill(selected);
      await floor.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(false);
    }
  };

  const pendingCash = (bill?.payments ?? []).filter(
    (payment) =>
      payment.method === 'CASH' && (payment.status === 'INITIATED' || payment.status === 'PENDING'),
  );

  return (
    <StaffFrame title={t('cashier.title')} allow={['CASHIER']}>
      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}

      {/* The floor, as a plan: a cashier standing at the till reads a room, not a
          list. Status is in the badge text as well as the colour, so the map is not
          colour-only. */}
      <div className="floor" role="group" aria-label={t('cashier.title')}>
        {(floor.data ?? []).map((table) => (
          <button
            key={table.id}
            type="button"
            className="floor__table"
            data-status={table.status}
            style={{
              textAlign: 'start',
              outline: selected?.id === table.id ? '2px solid var(--ember)' : undefined,
              outlineOffset: 2,
            }}
            onClick={() => void loadBill(table)}
            aria-pressed={selected?.id === table.id}
            aria-label={`${t('table.number')} ${table.number} · ${t(
              STATUS_LABEL[table.status] as 'cashier.free',
            )}`}
          >
            <span className="floor__number">{table.number}</span>
            <span
              className={`badge ${table.status === 'BILL_REQUESTED' ? 'badge--warn' : table.status === 'FREE' ? '' : 'badge--ok'}`}
            >
              {t(STATUS_LABEL[table.status] as 'cashier.free')}
            </span>
          </button>
        ))}
      </div>

      {selected && (
        <section className="card" style={{ marginTop: '1rem' }}>
          <h2>
            {t('table.number')} {selected.number}
          </h2>
          {!bill && !error && <p className="muted">{t('common.loading')}</p>}

          {bill && (
            <>
              <div className="line">
                <span>{t('cart.subtotal')}</span>
                <span className="price">{formatMoney(bill.bill.subtotal, locale)}</span>
              </div>
              <div className="line">
                <span>
                  {t('bill.vat')} ({bill.bill.vatPercent}%)
                </span>
                <span className="price">{formatMoney(bill.bill.vatAmount, locale)}</span>
              </div>
              <div className="line">
                <span>{t('bill.service')}</span>
                <span className="price">{formatMoney(bill.bill.serviceChargeAmount, locale)}</span>
              </div>
              {Number(bill.bill.discountAmount) > 0 && (
                <div className="line">
                  <span>{t('bill.discount')}</span>
                  <span className="price">−{formatMoney(bill.bill.discountAmount, locale)}</span>
                </div>
              )}
              <div className="line line--total">
                <span>{t('bill.total')}</span>
                <span className="price">{formatMoney(bill.bill.total, locale)}</span>
              </div>

              {pendingCash.length > 0 && (
                <div style={{ marginTop: '1rem' }}>
                  <h3>{t('cashier.confirmCash')}</h3>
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
                  {pendingCash.map((payment) => (
                    <button
                      key={payment.id}
                      type="button"
                      className="btn btn--primary btn--block"
                      style={{ marginBottom: '0.5rem' }}
                      disabled={busy || password.length === 0 || totp.length < 6}
                      onClick={() => void confirmCash(payment)}
                    >
                      {t('cashier.confirmCash')} · {formatMoney(payment.amount, locale)}
                    </button>
                  ))}
                </div>
              )}

              {pendingCash.length === 0 && <p className="small muted">{t('bill.requested')}</p>}
            </>
          )}
        </section>
      )}
    </StaffFrame>
  );
}
