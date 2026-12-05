'use client';

import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { NewCartLine } from '@/lib/cart';
import { useI18n } from '@/lib/i18n';
import { formatMoney, toPaisa, fromPaisa } from '@/lib/money';
import type { MenuCategory, MenuItem } from '@/lib/types';

/**
 * The menu a guest actually uses.
 *
 * Search is client-side; the category chips are a real `aria-pressed` toggle so a
 * screen reader announces the filter. A dish that is not available right now stays
 * visible with its reason but cannot be added — hiding it makes the menu look
 * broken and the guest asks a waiter anyway.
 */
export function MenuBrowser({
  categories,
  onAdd,
}: {
  categories: readonly MenuCategory[];
  onAdd: (line: NewCartLine) => void;
}): ReactNode {
  const { t, locale, pick } = useI18n();
  const [query, setQuery] = useState('');
  const [categoryId, setCategoryId] = useState<string | 'all'>('all');
  const [selected, setSelected] = useState<MenuItem | null>(null);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return categories
      .filter((category) => categoryId === 'all' || category.id === categoryId)
      .map((category) => ({
        ...category,
        items: category.items.filter((item) => {
          if (!needle) return true;
          return (
            item.nameEn.toLowerCase().includes(needle) ||
            item.nameBn.includes(needle) ||
            (item.descriptionEn ?? '').toLowerCase().includes(needle) ||
            (item.descriptionBn ?? '').includes(needle)
          );
        }),
      }))
      .filter((category) => category.items.length > 0);
  }, [categories, categoryId, query]);

  return (
    <div>
      <label className="field">
        <span className="sr-only">{t('menu.search')}</span>
        <input
          className="input"
          type="search"
          inputMode="search"
          placeholder={t('menu.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          autoComplete="off"
        />
      </label>

      <div className="tabs" role="group" aria-label={t('menu.title')}>
        <button
          type="button"
          className="chip"
          aria-pressed={categoryId === 'all'}
          onClick={() => setCategoryId('all')}
        >
          {t('menu.title')}
        </button>
        {categories.map((category) => (
          <button
            key={category.id}
            type="button"
            className="chip"
            aria-pressed={categoryId === category.id}
            onClick={() => setCategoryId(category.id)}
          >
            {pick(category.nameEn, category.nameBn)}
          </button>
        ))}
      </div>

      {filtered.length === 0 && <p className="muted">{t('menu.empty')}</p>}

      {filtered.map((category) => (
        <section key={category.id} aria-labelledby={`cat-${category.id}`}>
          <h2 id={`cat-${category.id}`} style={{ marginTop: '1.25rem' }}>
            {pick(category.nameEn, category.nameBn)}
          </h2>
          {category.items.map((item) => (
            <article className="dish" key={item.id} data-testid="dish">
              <div>
                <h3 className="dish__name">{pick(item.nameEn, item.nameBn)}</h3>
                {(locale === 'bn' ? item.descriptionBn : item.descriptionEn) && (
                  <p className="small" style={{ margin: 0 }}>
                    {pick(item.descriptionEn ?? '', item.descriptionBn)}
                  </p>
                )}
                <div className="dish__meta">
                  <span>{formatMoney(item.price, locale)}</span>
                  <span>
                    · {item.prepTimeMinutes} {t('menu.minutes')}
                  </span>
                  {item.isVeg && <span>· {t('menu.veg')}</span>}
                  {!item.availableNow && (
                    <span className="badge badge--warn">{t('menu.unavailable')}</span>
                  )}
                </div>
              </div>
              <button
                type="button"
                className="btn btn--primary"
                disabled={!item.availableNow}
                onClick={() => setSelected(item)}
                aria-label={`${t('menu.add')}: ${pick(item.nameEn, item.nameBn)}`}
              >
                {t('menu.add')}
              </button>
            </article>
          ))}
        </section>
      ))}

      {selected && (
        <DishDialog
          item={selected}
          onClose={() => setSelected(null)}
          onConfirm={(line) => {
            onAdd(line);
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

function DishDialog({
  item,
  onClose,
  onConfirm,
}: {
  item: MenuItem;
  onClose: () => void;
  onConfirm: (line: NewCartLine) => void;
}): ReactNode {
  const { t, pick, locale } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [spicyOptionId, setSpicyOptionId] = useState<string | null>(
    item.spicyOptions.find((option) => option.isDefault)?.id ?? item.spicyOptions[0]?.id ?? null,
  );
  const [addOnIds, setAddOnIds] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');

  // A native <dialog> brings focus trapping, Escape and an inert backdrop from the
  // browser instead of a hand-written key handler that forgets one of them.
  const opened = useRef(false);

  const spicy = item.spicyOptions.find((option) => option.id === spicyOptionId) ?? null;
  const addOns = item.addOns.filter((addOn) => addOnIds.includes(addOn.id));
  const unitPaisa =
    toPaisa(item.price) + addOns.reduce((sum, addOn) => sum + toPaisa(addOn.price), 0);

  return (
    <dialog
      ref={(node) => {
        dialogRef.current = node;
        if (node && !opened.current) {
          opened.current = true;
          node.showModal();
        }
      }}
      aria-labelledby="dish-dialog-title"
      onClose={onClose}
    >
      <h2 id="dish-dialog-title">{pick(item.nameEn, item.nameBn)}</h2>
      <p className="muted">{formatMoney(item.price, locale)}</p>

      {item.spicyOptions.length > 0 && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 0.75rem' }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: '0.35rem' }}>
            {t('menu.spicy')}
          </legend>
          <div className="tabs">
            {item.spicyOptions.map((option) => (
              <button
                key={option.id}
                type="button"
                className="chip"
                aria-pressed={spicyOptionId === option.id}
                onClick={() => setSpicyOptionId(option.id)}
              >
                {pick(option.nameEn, option.nameBn)}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      {item.addOns.length > 0 && (
        <fieldset style={{ border: 0, padding: 0, margin: '0 0 0.75rem' }}>
          <legend className="small" style={{ fontWeight: 600, marginBottom: '0.35rem' }}>
            {t('menu.addOns')}
          </legend>
          {item.addOns.map((addOn) => (
            <label key={addOn.id} className="row" style={{ minHeight: 44 }}>
              <input
                type="checkbox"
                checked={addOnIds.includes(addOn.id)}
                onChange={(event) =>
                  setAddOnIds((current) =>
                    event.target.checked
                      ? [...current, addOn.id]
                      : current.filter((id) => id !== addOn.id),
                  )
                }
              />
              <span style={{ flex: 1 }}>{pick(addOn.nameEn, addOn.nameBn)}</span>
              <span className="price">{formatMoney(addOn.price, locale)}</span>
            </label>
          ))}
        </fieldset>
      )}

      <label className="field">
        <span>{t('cart.note')}</span>
        <textarea
          className="textarea"
          maxLength={200}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      <div className="row row--between" style={{ marginBottom: '0.75rem' }}>
        <div className="stepper">
          <button
            type="button"
            onClick={() => setQuantity((value) => Math.max(1, value - 1))}
            aria-label="−"
          >
            −
          </button>
          <span aria-live="polite" style={{ minWidth: '2rem', textAlign: 'center' }}>
            {quantity}
          </span>
          <button
            type="button"
            onClick={() => setQuantity((value) => Math.min(20, value + 1))}
            aria-label="+"
          >
            +
          </button>
        </div>
        <span className="price">{formatMoney(fromPaisa(unitPaisa * quantity), locale)}</span>
      </div>

      <div className="row">
        <button type="button" className="btn btn--secondary" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          style={{ flex: 1 }}
          onClick={() =>
            onConfirm({
              menuItemId: item.id,
              nameEn: item.nameEn,
              nameBn: item.nameBn,
              unitPrice: item.price,
              quantity,
              spicyOptionId,
              spicyLabelEn: spicy?.nameEn ?? null,
              spicyLabelBn: spicy?.nameBn ?? null,
              addOnIds,
              addOnLabels: addOns.map((addOn) => ({
                en: addOn.nameEn,
                bn: addOn.nameBn,
                price: addOn.price,
              })),
              specialNote: note.trim().length > 0 ? note.trim() : null,
            })
          }
        >
          {t('menu.add')}
        </button>
      </div>
    </dialog>
  );
}
