'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useReducer, useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { api, ApiError, describeError } from '@/lib/api';
import { cartReducer, cartSubtotalPaisa, loadCart, saveCart, toOrderRequest } from '@/lib/cart';
import { useGuest } from '@/lib/guest';
import { useI18n } from '@/lib/i18n';
import { formatPaisa, formatMoney, toPaisa } from '@/lib/money';
import {
  enqueue,
  flushOutbox,
  loadOutbox,
  newIdempotencyKey,
  type QueuedOrder,
} from '@/lib/outbox';

export default function CartPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { t, locale, pick } = useI18n();
  const { sessionToken } = useGuest();
  const [cart, dispatch] = useReducer(cartReducer, undefined, () => loadCart(token));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(
    null,
  );
  const [queued, setQueued] = useState<QueuedOrder[]>(() => loadOutbox(token));

  const subtotal = cartSubtotalPaisa(cart);

  useEffect(() => {
    saveCart(token, cart);
  }, [cart, token]);

  const send = useCallback(
    async (order: QueuedOrder): Promise<'sent' | 'retry' | 'drop'> => {
      try {
        await api('/orders', {
          method: 'POST',
          body: order.body,
          sessionToken,
          idempotencyKey: order.idempotencyKey,
        });
        return 'sent';
      } catch (caught) {
        if (caught instanceof ApiError && caught.status === 0) return 'retry';
        // A rejected order is shown to the guest; retrying it forever would just
        // hammer the API with the same invalid body.
        return 'drop';
      }
    },
    [sessionToken],
  );

  const flush = useCallback(async () => {
    if (loadOutbox(token).length === 0) return;
    const result = await flushOutbox(token, send);
    setQueued(result.remaining);
    if (result.sent > 0) {
      setNotice({ tone: 'ok', text: t('cart.queued') });
    }
    if (result.rejected.length > 0) {
      setNotice({
        tone: 'error',
        text: describeError(
          new ApiError(
            { type: 'about:blank', title: 'rejected', status: 422, code: 'ORDER_REJECTED' },
            422,
          ),
        ).message,
      });
    }
  }, [send, t, token]);

  // Retry the queue when connectivity returns, and once on mount.
  useEffect(() => {
    void flush();
    const onOnline = () => void flush();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flush]);

  const placeOrder = async () => {
    if (!sessionToken || cart.lines.length === 0) return;
    setBusy(true);
    setNotice(null);
    const body = toOrderRequest(cart);
    const idempotencyKey = newIdempotencyKey();
    try {
      await api('/orders', { method: 'POST', body, sessionToken, idempotencyKey });
      dispatch({ type: 'clear' });
      router.push(`/t/${token}/orders`);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 0) {
        setQueued(enqueue(token, body));
        setNotice({ tone: 'warn', text: t('cart.queued') });
      } else {
        setNotice({ tone: 'error', text: describeError(caught).message });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <GuestFrame title={t('cart.title')} requireSession={Boolean(sessionToken)}>
      {queued.length > 0 && (
        <div className="notice notice--warn" role="status">
          <strong>{t('common.offline')}</strong>
          <p className="small" style={{ margin: '0.25rem 0 0' }}>
            {queued.length} × · {t('cart.queued')}
          </p>
        </div>
      )}
      {notice && (
        <div className={notice.tone === 'ok' ? 'notice' : 'notice notice--warn'} role="status">
          <span className={notice.tone === 'error' ? 'error' : undefined}>{notice.text}</span>
        </div>
      )}

      {cart.lines.length === 0 ? (
        <div className="card">
          <p>{t('cart.empty')}</p>
          <Link className="btn btn--primary" href={`/t/${token}/menu`}>
            {t('nav.menu')}
          </Link>
        </div>
      ) : (
        <>
          <div className="card">
            {cart.lines.map((line) => {
              const addOns = line.addOnLabels.reduce((sum, addOn) => sum + toPaisa(addOn.price), 0);
              return (
                <div
                  key={line.key}
                  className="stack"
                  style={{ padding: '0.6rem 0', borderBottom: '1px solid var(--line)' }}
                >
                  <div className="row row--between">
                    <strong>{pick(line.nameEn, line.nameBn)}</strong>
                    <span className="price">
                      {formatMoney(
                        String(
                          (((toPaisa(line.unitPrice) + addOns) * line.quantity) / 100).toFixed(2),
                        ),
                        locale,
                      )}
                    </span>
                  </div>
                  {(line.spicyLabelEn || line.spicyLabelBn) && (
                    <span className="small muted">
                      {pick(line.spicyLabelEn ?? '', line.spicyLabelBn)}
                    </span>
                  )}
                  {line.addOnLabels.length > 0 && (
                    <span className="small muted">
                      + {line.addOnLabels.map((addOn) => pick(addOn.en, addOn.bn)).join(', ')}
                    </span>
                  )}
                  {line.specialNote && <span className="small muted">“{line.specialNote}”</span>}
                  <div className="row row--between">
                    <div className="stepper">
                      <button
                        type="button"
                        aria-label={`− ${pick(line.nameEn, line.nameBn)}`}
                        onClick={() =>
                          dispatch({
                            type: 'setQuantity',
                            key: line.key,
                            quantity: line.quantity - 1,
                          })
                        }
                      >
                        −
                      </button>
                      <span aria-live="polite" style={{ minWidth: '2rem', textAlign: 'center' }}>
                        {line.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`+ ${pick(line.nameEn, line.nameBn)}`}
                        onClick={() =>
                          dispatch({
                            type: 'setQuantity',
                            key: line.key,
                            quantity: line.quantity + 1,
                          })
                        }
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      onClick={() => dispatch({ type: 'remove', key: line.key })}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              );
            })}

            <label className="field" style={{ marginTop: '1rem' }}>
              <span>{t('cart.note')}</span>
              <textarea
                className="textarea"
                maxLength={300}
                value={cart.notes}
                onChange={(event) => dispatch({ type: 'note', text: event.target.value })}
              />
            </label>

            <div className="line line--total">
              <span>{t('cart.subtotal')}</span>
              <span className="price">{formatPaisa(subtotal, locale)}</span>
            </div>
          </div>

          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={placeOrder}
            disabled={busy || !sessionToken}
          >
            {busy ? t('common.loading') : t('cart.place')}
          </button>
        </>
      )}
    </GuestFrame>
  );
}
