'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { StaffFrame } from '@/components/staff-frame';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import type { KitchenTicket, OrderStatus } from '@/lib/types';

const NEXT: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'COOKING',
  COOKING: 'READY',
  READY: 'SERVED',
};

function asTickets(payload: unknown): KitchenTicket[] {
  if (Array.isArray(payload)) return payload as KitchenTicket[];
  const data = (payload as { data?: KitchenTicket[] }).data;
  return Array.isArray(data) ? data : [];
}

/**
 * The kitchen display.
 *
 * Big tap targets, no scrolling to find the action, and the ticket's age shown as
 * "12 min" rather than a timestamp the cook has to subtract in their head. The
 * screen keeps the last good copy when a poll fails, because a blank kitchen screen
 * during service is worse than a stale one.
 */
export default function KitchenPage(): ReactNode {
  const { t, locale } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const queue = usePolledResource<KitchenTicket[]>(
    useCallback(async () => asTickets(await api('/kitchen/queue', {})), []),
    { intervalMs: 5000 },
  );

  const advance = async (ticket: KitchenTicket) => {
    const next = NEXT[ticket.status];
    if (!next) return;
    setBusyId(ticket.id);
    setError(null);
    try {
      await api(`/staff/orders/${ticket.id}/status`, { method: 'POST', body: { status: next } });
      await queue.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusyId(null);
    }
  };

  const tickets = queue.data ?? [];

  return (
    <StaffFrame title={t('kitchen.title')} allow={['KITCHEN']}>
      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}
      {queue.error && <p className="error">{queue.error.message}</p>}

      <div className="grid grid--two">
        {tickets.length === 0 && <p className="muted">{t('orders.empty')}</p>}
        {tickets.map((ticket) => {
          const ageMinutes = Math.max(
            0,
            Math.round((Date.now() - new Date(ticket.placedAt).getTime()) / 60_000),
          );
          const late = ageMinutes > 20;
          return (
            <section
              className="kds__ticket"
              key={ticket.id}
              data-urgent={late}
              aria-labelledby={`ticket-${ticket.id}`}
            >
              <div className="row row--between">
                <h2 id={`ticket-${ticket.id}`} className="kds__number" style={{ margin: 0 }}>
                  #{ticket.orderNumber}
                </h2>
                <span className="label">
                  {t('table.number')} {ticket.tableNumber}
                </span>
                <span className={`badge ${late ? 'badge--danger' : 'badge'}`}>
                  {ageMinutes} {t('menu.minutes')}
                </span>
              </div>
              {/* The only motion on the kitchen screen: the age bar, which is the
                  one thing an expediter must see without reading. */}
              <div
                className="kds__timer"
                role="img"
                aria-label={`${ageMinutes} ${t('menu.minutes')}`}
              >
                <span style={{ transform: `scaleX(${Math.min(1, ageMinutes / 30)})` }} />
              </div>
              <p className="small muted">
                {t(`orders.status.${ticket.status}` as 'orders.status.PLACED')}
              </p>
              <ul style={{ listStyle: 'none', padding: 0, margin: '0.5rem 0' }}>
                {ticket.items.map((item) => (
                  <li key={item.id} className="line">
                    <span>
                      <strong>{item.quantity}×</strong>{' '}
                      {locale === 'bn' && item.nameBnSnapshot
                        ? item.nameBnSnapshot
                        : item.nameEnSnapshot}
                      {item.specialNote ? <em className="muted"> — {item.specialNote}</em> : null}
                    </span>
                    <span className="badge">
                      {t(`orders.status.${item.status}` as 'orders.status.PLACED')}
                    </span>
                  </li>
                ))}
              </ul>
              {NEXT[ticket.status] && (
                <button
                  type="button"
                  className="btn btn--primary btn--block"
                  disabled={busyId === ticket.id}
                  onClick={() => void advance(ticket)}
                >
                  {busyId === ticket.id
                    ? t('common.loading')
                    : t(`orders.status.${NEXT[ticket.status]}` as 'orders.status.PLACED')}
                </button>
              )}
            </section>
          );
        })}
      </div>
    </StaffFrame>
  );
}
