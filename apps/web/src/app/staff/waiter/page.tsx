'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { StaffFrame } from '@/components/staff-frame';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import type { FloorTable, WaiterCall } from '@/lib/types';

function asList<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const data = (payload as { data?: T[] }).data;
  return Array.isArray(data) ? data : [];
}

interface SeatingRequest {
  id: string;
  tableNumber: number;
  partySize: number | null;
  note: string | null;
  status: string;
  createdAt: string;
}

/** The floor console: calls, seating requests, and who is sitting where. */
export default function WaiterPage(): ReactNode {
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const calls = usePolledResource<WaiterCall[]>(
    useCallback(async () => asList<WaiterCall>(await api('/staff/waiter-calls')), []),
    { intervalMs: 5000 },
  );
  const seating = usePolledResource<SeatingRequest[]>(
    useCallback(async () => asList<SeatingRequest>(await api('/staff/seating-requests')), []),
    { intervalMs: 5000 },
  );
  const tables = usePolledResource<FloorTable[]>(
    useCallback(async () => asList<FloorTable>(await api('/staff/tables')), []),
    { intervalMs: 8000 },
  );

  const act = async (key: string, run: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await run();
      await Promise.all([calls.reload(), seating.reload(), tables.reload()]);
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(null);
    }
  };

  const openCalls = (calls.data ?? []).filter(
    (call) => call.status === 'PENDING' || call.status === 'ACKNOWLEDGED',
  );
  const pendingSeating = (seating.data ?? []).filter((request) => request.status === 'PENDING');

  return (
    <StaffFrame title={t('waiter.title')} allow={['WAITER']}>
      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}

      <section className="card">
        <h2>
          {t('waiter.calls')} ({openCalls.length})
        </h2>
        {openCalls.length === 0 && <p className="muted">{t('orders.empty')}</p>}
        {openCalls.map((call) => (
          <div
            key={call.id}
            className="row row--between"
            style={{ borderTop: '1px solid var(--line)', padding: '0.5rem 0' }}
          >
            <span>
              T{call.tableNumber ?? '—'} · {call.reason ?? '—'}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={busy !== null || call.status !== 'PENDING'}
                onClick={() =>
                  void act(call.id, () =>
                    api(`/staff/waiter-calls/${call.id}/ack`, { method: 'POST' }),
                  )
                }
              >
                {locale === 'bn' ? 'স্বীকৃতি' : 'Ack'}
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy !== null}
                onClick={() =>
                  void act(call.id, () =>
                    api(`/staff/waiter-calls/${call.id}/done`, { method: 'POST' }),
                  )
                }
              >
                {locale === 'bn' ? 'সম্পন্ন' : 'Done'}
              </button>
            </div>
          </div>
        ))}
      </section>

      <section className="card">
        <h2>
          {t('waiter.seating')} ({pendingSeating.length})
        </h2>
        {pendingSeating.length === 0 && <p className="muted">{t('orders.empty')}</p>}
        {pendingSeating.map((request) => (
          <div
            key={request.id}
            className="row row--between"
            style={{ borderTop: '1px solid var(--line)', padding: '0.5rem 0' }}
          >
            <span>
              T{request.tableNumber}
              {request.partySize ? ` · ${request.partySize}` : ''}
              {request.note ? ` · ${request.note}` : ''}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn btn--secondary"
                disabled={busy !== null}
                onClick={() =>
                  void act(request.id, () =>
                    api(`/staff/seating-requests/${request.id}/decline`, {
                      method: 'POST',
                      body: {},
                    }),
                  )
                }
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={busy !== null}
                onClick={() =>
                  void act(request.id, () =>
                    api(`/staff/seating-requests/${request.id}/approve`, {
                      method: 'POST',
                      body: {},
                    }),
                  )
                }
              >
                {t('table.verified')}
              </button>
            </div>
          </div>
        ))}
      </section>

      <section className="card">
        <h2>{t('waiter.title')}</h2>
        <table className="table-list">
          <caption className="sr-only">{t('waiter.title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('table.number')}</th>
              <th scope="col">{t('admin.settings')}</th>
            </tr>
          </thead>
          <tbody>
            {(tables.data ?? []).map((table) => (
              <tr key={table.id}>
                <td>T{table.number}</td>
                <td>
                  <span
                    className={`badge ${table.status === 'FREE' ? '' : table.status === 'BILL_REQUESTED' ? 'badge--warn' : 'badge--ok'}`}
                  >
                    {table.status}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </StaffFrame>
  );
}
