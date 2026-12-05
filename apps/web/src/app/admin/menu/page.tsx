'use client';

import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { api, describeError } from '@/lib/api';
import { usePolledResource } from '@/lib/hooks';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';
import { DishMedia } from '@/components/dish-media';
import type { MenuItem } from '@/lib/types';

/** Menu administration: the one thing a restaurateur changes mid-service. */
export default function AdminMenuPage(): ReactNode {
  const { t, locale, pick } = useI18n();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const items = usePolledResource<MenuItem[]>(
    useCallback(async () => {
      const payload = await api<MenuItem[] | { data: MenuItem[] }>('/admin/menu/items');
      return Array.isArray(payload) ? payload : payload.data;
    }, []),
    { intervalMs: 30_000 },
  );

  /**
   * Upload a dish photograph.
   *
   * It goes through the platform's only upload path — `POST /admin/uploads`, which
   * enforces step-up auth, rate limits, size and type checks, a live ClamAV scan and a
   * re-encode to a normalised WebP — and never through a bespoke handler. The image only
   * reaches the menu once the scanner has returned CLEAN and the item has been patched
   * to point at it, so a rejected file changes nothing.
   */
  const uploadPhoto = async (item: MenuItem, file: File) => {
    setBusy(item.id);
    setError(null);
    try {
      const body = new FormData();
      body.append('file', file);
      const stored = await api<{ url: string }>('/admin/uploads?purpose=MENU_ITEM', {
        method: 'POST',
        body,
      });
      await api(`/admin/menu/items/${item.id}`, {
        method: 'PATCH',
        body: { imageUrl: stored.url },
      });
      await items.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (item: MenuItem) => {
    setBusy(item.id);
    setError(null);
    try {
      await api('/admin/menu/items/availability', {
        method: 'PATCH',
        body: { itemIds: [item.id], isAvailable: !item.isAvailable },
      });
      await items.reload();
    } catch (caught) {
      setError(describeError(caught).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="card">
      <h2>{t('admin.menu')}</h2>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <table className="table-list">
        <thead>
          <tr>
            <th scope="col">{t('menu.title')}</th>
            <th scope="col">{t('menu.photo')}</th>
            <th scope="col">{t('bill.total')}</th>
            <th scope="col">{t('menu.unavailable')}</th>
          </tr>
        </thead>
        <tbody>
          {(items.data ?? []).map((item) => (
            <tr key={item.id}>
              <td>{pick(item.nameEn, item.nameBn)}</td>
              <td>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--sp-2)' }}>
                  <div
                    style={{
                      width: 56,
                      height: 56,
                      borderRadius: 'var(--r-sm)',
                      overflow: 'hidden',
                    }}
                  >
                    <DishMedia
                      src={item.imageUrl}
                      alt={pick(item.nameEn, item.nameBn)}
                      sizes="56px"
                      initial={pick(item.nameEn, item.nameBn).slice(0, 1)}
                    />
                  </div>
                  <label className="chip" style={{ cursor: 'pointer', minHeight: 44 }}>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={busy === item.id}
                      style={{ width: 1, height: 1, opacity: 0, position: 'absolute' }}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void uploadPhoto(item, file);
                      }}
                    />
                    {busy === item.id ? t('common.loading') : t('admin.photo')}
                  </label>
                </div>
              </td>
              <td className="price">{formatMoney(item.price, locale)}</td>
              <td>
                <button
                  type="button"
                  className="chip"
                  aria-pressed={item.isAvailable}
                  disabled={busy === item.id}
                  onClick={() => void toggle(item)}
                >
                  {item.isAvailable ? 'ON' : 'OFF'}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
