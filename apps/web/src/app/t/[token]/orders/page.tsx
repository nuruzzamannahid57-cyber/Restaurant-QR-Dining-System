'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { HoldButton } from '@/components/tracker';
import { CookingScene, EtaRing } from '@/components/tracker';
import { api, describeError } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { usePolledResource } from '@/lib/hooks';
import { useI18n, type TranslationKey } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import type { Order, WaiterCall } from '@/lib/types';

const STEPS: Order['status'][] = ['PLACED', 'ACCEPTED', 'COOKING', 'READY', 'SERVED'];

/**
 * The tracker.
 *
 * The status is the server's, never a local guess, and it is re-read every eight
 * seconds without a spinner (a spinner between two states of the same page would
 * make the kitchen look slower than it is). The progress bar is decorative for a
 * screen reader — the status is also in text, because a colour-only progress
 * indicator is unreadable to a large minority of guests.
 */
export default function OrdersPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t, locale, pick } = useI18n();
  const { sessionToken } = useGuest();
  const [callState, setCallState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [callError, setCallError] = useState<string | null>(null);

  const orders = usePolledResource<Order[]>(
    useCallback(() => api<Order[]>('/orders/current', { sessionToken }), [sessionToken]),
    { intervalMs: 8000, enabled: Boolean(sessionToken) },
  );

  const calls = usePolledResource<WaiterCall[]>(
    useCallback(() => api<WaiterCall[]>('/waiter-calls/current', { sessionToken }), [sessionToken]),
    { intervalMs: 10_000, enabled: Boolean(sessionToken) },
  );

  const liveCall = (calls.data ?? []).find(
    (call) => call.status === 'PENDING' || call.status === 'ACKNOWLEDGED',
  );

  const callWaiter = async () => {
    setCallState('sending');
    setCallError(null);
    try {
      await api('/waiter-calls', {
        method: 'POST',
        body: { reason: 'GUEST_REQUEST' },
        sessionToken,
      });
      setCallState('sent');
      await calls.reload();
    } catch (error) {
      setCallState('error');
      setCallError(describeError(error).message);
    }
  };

  const list = orders.data ?? [];

  return (
    <GuestFrame title={t('orders.title')} requireSession={Boolean(sessionToken)}>
      {orders.error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{orders.error.message}</span>
        </div>
      )}

      {list.length === 0 && !orders.loading && (
        <div className="card">
          <p>{t('orders.empty')}</p>
          <Link className="btn btn--primary" href={`/t/${token}/menu`}>
            {t('nav.menu')}
          </Link>
        </div>
      )}

      {list.map((order) => {
        const index = STEPS.indexOf(order.status);
        const readyAt = order.estimatedReadyAt ? new Date(order.estimatedReadyAt).getTime() : null;
        const minutesLeft = readyAt
          ? Math.max(0, Math.round((readyAt - Date.now()) / 60_000))
          : null;
        return (
          <section className="card" key={order.id} aria-labelledby={`order-${order.id}`}>
            <div className="row row--between">
              <h2 id={`order-${order.id}`} style={{ margin: 0 }}>
                #{order.orderNumber}
              </h2>
              <span className={`badge ${order.status === 'SERVED' ? 'badge--ok' : ''}`}>
                {t(`orders.status.${order.status}` as TranslationKey)}
              </span>
            </div>

            {/* The progress rail stays for screen readers and for the case where the
                illustration fails to paint; the scene is the glanceable version. */}
            <div className="progress" aria-hidden="true">
              {STEPS.map((step, stepIndex) => (
                <span
                  key={step}
                  className={`progress__step ${
                    stepIndex < index
                      ? 'progress__step--done'
                      : stepIndex === index
                        ? 'progress__step--active'
                        : ''
                  }`}
                />
              ))}
            </div>

            <CookingScene status={order.status} />
            <EtaRing
              minutesLeft={minutesLeft}
              totalMinutes={Math.max(order.estimatedMinutes ?? 25, 1)}
              done={order.status === 'READY' || order.status === 'SERVED'}
            />

            <ul style={{ listStyle: 'none', padding: 0, margin: '0.5rem 0' }}>
              {order.items.map((item) => (
                <li key={item.id} className="line">
                  <span>
                    {item.quantity} × {pick(item.nameEnSnapshot, item.nameBnSnapshot)}
                    {item.spicyLabelSnapshot ? (
                      <span className="muted"> · {item.spicyLabelSnapshot}</span>
                    ) : null}
                  </span>
                  <span className="price">{formatMoney(item.lineTotal, locale)}</span>
                </li>
              ))}
            </ul>
            <div className="line line--total" style={{ fontSize: '1rem' }}>
              <span>{t('bill.total')}</span>
              <span className="price">{formatMoney(order.total, locale)}</span>
            </div>
          </section>
        );
      })}

      {sessionToken && (
        <div className="card">
          <h2>{t('orders.waiter')}</h2>
          {liveCall ? (
            <p className="badge badge--ok">{t('orders.waiterSent')}</p>
          ) : (
            <HoldButton
              label={t('orders.waiter')}
              waitingLabel={t('orders.waiterSent')}
              blockedLabel={callState === 'sending' ? t('common.loading') : undefined}
              disabled={callState === 'sending'}
              onCommit={callWaiter}
            />
          )}
          {callState === 'sent' && <p className="small muted">{t('orders.waiterSent')}</p>}
          {callError && <p className="error small">{callError}</p>}
        </div>
      )}
    </GuestFrame>
  );
}
