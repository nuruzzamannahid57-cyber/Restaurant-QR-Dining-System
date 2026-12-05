'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { ReactNode } from 'react';
import { GuestFrame } from '@/components/guest-frame';
import { MenuBrowser } from '@/components/menu';
import { useGuest } from '@/lib/guest';
import {
  cartCount,
  cartReducer,
  cartSubtotalPaisa,
  loadCart,
  saveCart,
  type NewCartLine,
} from '@/lib/cart';
import { useI18n } from '@/lib/i18n';
import { formatPaisa } from '@/lib/money';
import { api, describeError } from '@/lib/api';
import type { MenuCategory } from '@/lib/types';

export default function MenuPage(): ReactNode {
  const { token } = useParams<{ token: string }>();
  const { t, locale } = useI18n();
  const { sessionToken } = useGuest();
  const [cart, dispatch] = useReducer(cartReducer, undefined, () => loadCart(token));
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    api<{ data: MenuCategory[] }>(`/t/${encodeURIComponent(token)}/menu`)
      .then((result) => {
        if (!cancelled) setCategories(result.data);
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(describeError(caught).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Persist on every change: a reload in a restaurant is one accidental swipe away.
  useEffect(() => {
    saveCart(token, cart);
  }, [cart, token]);

  const count = useMemo(() => cartCount(cart), [cart]);
  const subtotal = useMemo(() => cartSubtotalPaisa(cart), [cart]);

  const add = useCallback((line: NewCartLine) => dispatch({ type: 'add', line }), []);

  return (
    <GuestFrame title={t('menu.title')} requireSession={Boolean(sessionToken)}>
      {error && (
        <div className="notice notice--warn" role="alert">
          <span className="error">{error}</span>
        </div>
      )}
      {loading ? (
        <p className="muted">{t('common.loading')}</p>
      ) : (
        <MenuBrowser categories={categories} onAdd={add} />
      )}

      {count > 0 && (
        <div
          className="card"
          style={{
            position: 'sticky',
            bottom: 'calc(4.5rem + env(safe-area-inset-bottom))',
            marginTop: '1rem',
          }}
        >
          <div className="row row--between">
            <span>
              {count} × · <span className="price">{formatPaisa(subtotal, locale)}</span>
            </span>
            <Link className="btn btn--primary" href={`/t/${token}/cart`}>
              {t('cart.title')}
            </Link>
          </div>
        </div>
      )}
    </GuestFrame>
  );
}
