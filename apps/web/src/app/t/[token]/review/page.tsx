'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { api, describeError } from '@/lib/api';
import { useGuest } from '@/lib/guest';
import { useI18n } from '@/lib/i18n';

export default function ReviewPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t } = useI18n();
  const { sessionToken } = useGuest();
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setState('sending');
    setError(null);
    try {
      await api('/reviews', {
        method: 'POST',
        body: { rating, comment: comment.trim().length > 0 ? comment.trim() : undefined },
        sessionToken,
      });
      setState('sent');
    } catch (caught) {
      setState('idle');
      setError(describeError(caught).message);
    }
  };

  return (
    <GuestFrame title={t('review.title')} requireSession={Boolean(sessionToken)}>
      {state === 'sent' ? (
        <div className="card">
          <h2>{t('review.thanks')}</h2>
          <a className="btn btn--secondary" href={`/t/${token}/menu`}>
            {t('nav.menu')}
          </a>
        </div>
      ) : (
        <form className="card" onSubmit={submit}>
          <fieldset style={{ border: 0, padding: 0, margin: '0 0 1rem' }}>
            <legend className="small" style={{ fontWeight: 700, marginBottom: '0.5rem' }}>
              {t('review.title')}
            </legend>
            <div className="row row--wrap">
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  className="chip"
                  aria-pressed={rating === value}
                  aria-label={`${value} / 5`}
                  onClick={() => setRating(value)}
                >
                  {value === rating ? '★' : '☆'} {value}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="field">
            <span>{t('review.comment')}</span>
            <textarea
              className="textarea"
              maxLength={1000}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
          </label>

          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            className="btn btn--primary btn--block"
            disabled={state === 'sending'}
          >
            {state === 'sending' ? t('common.loading') : t('review.submit')}
          </button>
        </form>
      )}
    </GuestFrame>
  );
}
