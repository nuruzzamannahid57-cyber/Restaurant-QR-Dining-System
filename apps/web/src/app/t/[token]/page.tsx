'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { StateBlock } from '@/components/shared';
import { describeError } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { useI18n } from '@/lib/i18n';

/**
 * The landing screen: prove which table you are at, then decide how to get seated.
 *
 * Two ways in, both server-decided: the restaurant either runs "I'm seated"
 * requests that a waiter approves, or it hands out a six-digit PIN when it seats
 * you. The screen shows one of them, never both, because the server told it which.
 */
export default function GuestHome(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t, pick } = useI18n();
  const { bootstrap, session, activate, requestSeating } = useGuest();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'info' | 'warn' | 'error'; text: string } | null>(
    null,
  );

  if (session && bootstrap) {
    return (
      <GuestFrame
        title={pick(bootstrap.restaurant.nameEn, bootstrap.restaurant.nameBn)}
        requireSession={false}
      >
        <div className="card">
          <h1>{t('menu.title')}</h1>
          <p>{t('app.tagline')}</p>
          <div className="grid">
            <Link className="btn btn--primary btn--block" href={`/t/${token}/menu`}>
              {t('nav.menu')}
            </Link>
            <Link className="btn btn--secondary btn--block" href={`/t/${token}/orders`}>
              {t('nav.orders')}
            </Link>
            <Link className="btn btn--secondary btn--block" href={`/t/${token}/bill`}>
              {t('nav.bill')}
            </Link>
          </div>
        </div>
      </GuestFrame>
    );
  }

  if (!bootstrap) {
    return (
      <GuestFrame title={t('app.name')} requireSession={false}>
        <p className="muted">{t('common.loading')}</p>
      </GuestFrame>
    );
  }

  const needsPin = bootstrap.session.active && bootstrap.session.requiresPin;

  const submitPin = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await activate(pin.trim());
    } catch (error) {
      setMessage({ tone: 'error', text: describeError(error).message });
    } finally {
      setBusy(false);
    }
  };

  const askToBeSeated = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await requestSeating();
      setMessage({ tone: 'info', text: t('table.seatRequested') });
    } catch (error) {
      setMessage({ tone: 'warn', text: describeError(error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <GuestFrame
      title={pick(bootstrap.restaurant.nameEn, bootstrap.restaurant.nameBn)}
      requireSession={false}
    >
      <div className="card">
        <h1>{needsPin ? t('pin.title') : t('table.notSeated')}</h1>
        <p>{needsPin ? t('pin.help') : t('table.askSeat')}</p>

        {message && (
          <div
            className={message.tone === 'error' ? 'notice notice--warn' : 'notice'}
            role="status"
          >
            <span className={message.tone === 'error' ? 'error' : undefined}>{message.text}</span>
          </div>
        )}

        {needsPin ? (
          <form onSubmit={submitPin}>
            <label className="field">
              <span>{t('pin.title')}</span>
              <input
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]*"
                maxLength={6}
                value={pin}
                onChange={(event) => setPin(event.target.value.replace(/\D/g, ''))}
                aria-describedby="pin-help"
                required
                autoFocus
              />
            </label>
            <p id="pin-help" className="small muted">
              {t('pin.help')}
            </p>
            <button
              type="submit"
              className="btn btn--primary btn--block"
              disabled={busy || pin.length < 4}
            >
              {busy ? t('common.loading') : t('pin.submit')}
            </button>
          </form>
        ) : (
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={askToBeSeated}
            disabled={busy}
          >
            {busy ? t('common.loading') : t('table.askSeat')}
          </button>
        )}
      </div>

      <StateBlock title={t('table.verified')}>
        <p className="small">
          {pick(bootstrap.restaurant.nameEn, bootstrap.restaurant.nameBn)} · {t('table.number')}{' '}
          {bootstrap.table.number}
        </p>
      </StateBlock>
    </GuestFrame>
  );
}
