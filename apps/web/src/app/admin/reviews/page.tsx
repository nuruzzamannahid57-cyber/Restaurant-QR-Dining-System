'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';

interface ReviewRow {
  id: string;
  rating: number;
  comment: string | null;
  moderationStatus: string;
  createdAt: string;
}

/**
 * Review moderation. Comments are rendered as text — never as HTML — because this
 * is the one screen in the back office that shows text a stranger typed.
 */
export default function AdminReviewsPage(): ReactNode {
  const { t } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reviews = usePolledResource<ReviewRow[]>(
    useCallback(async () => {
      const payload = await api<ReviewRow[] | { data: ReviewRow[] }>('/staff/reviews');
      return Array.isArray(payload) ? payload : payload.data;
    }, []),
  );

  const moderate = async (review: ReviewRow, status: 'APPROVED' | 'REJECTED') => {
    setBusy(review.id);
    setError(null);
    try {
      await api(`/staff/reviews/${review.id}/moderate`, { method: 'POST', body: { status } });
      await reviews.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card">
      <h2>{t('admin.reviews')}</h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {(reviews.data ?? []).length === 0 && <p className="muted">{t('orders.empty')}</p>}
      {(reviews.data ?? []).map((review) => (
        <article
          key={review.id}
          style={{ borderTop: '1px solid var(--line)', padding: '0.75rem 0' }}
        >
          <div className="row row--between">
            <span className="badge">{'★'.repeat(Math.max(0, Math.min(5, review.rating)))}</span>
            <span className="badge">{review.moderationStatus}</span>
          </div>
          {review.comment && (
            <p style={{ whiteSpace: 'pre-wrap', margin: '0.5rem 0' }}>{review.comment}</p>
          )}
          <div className="row">
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy === review.id || review.moderationStatus === 'APPROVED'}
              onClick={() => void moderate(review, 'APPROVED')}
            >
              ✓
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy === review.id || review.moderationStatus === 'REJECTED'}
              onClick={() => void moderate(review, 'REJECTED')}
            >
              ✕
            </button>
          </div>
        </article>
      ))}
    </section>
  );
}
