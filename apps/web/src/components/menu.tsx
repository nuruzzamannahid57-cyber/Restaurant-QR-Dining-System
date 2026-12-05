'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { NewCartLine } from '@/lib/cart';
import { useI18n } from '@/lib/i18n';
import { formatMoney, toPaisa, fromPaisa } from '@/lib/money';
import type { MenuCategory, MenuItem } from '@/lib/types';
import { DishMedia } from './dish-media';
import { MEDIA_SIZES } from '@/lib/media';
import { Icon } from './icons';
import {
  DURATION,
  EASING,
  flyToCart,
  haptic,
  prefersReducedMotion,
  withViewTransition,
} from '@/lib/motion';

/**
 * The menu a guest actually uses.
 *
 * The interaction contract is unchanged from step 7 — same roles, same labels, same
 * server-side prices — because this step is presentation only. What is new is the
 * *feel*: a printed ticket of a page, dish rows that step in and out like a set text,
 * a spice ladder that fills as you choose, and a cart that receives what you add.
 *
 * Accessibility is deliberate rather than incidental: the category strip is a real
 * `aria-pressed` toggle, the dish sheet is a native `<dialog>` (focus trap and Escape
 * for free), the spice ladder is a radio-ish group of buttons with `aria-pressed`,
 * and every animation has a calm alternative when the guest asks for one.
 */

interface DishSelection {
  spicyOptionId: string | null;
  addOnIds: string[];
  quantity: number;
  note: string;
}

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
  const cartRef = useRef<HTMLSpanElement | null>(null);
  const thumbs = useRef<Record<string, HTMLDivElement | null>>({});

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
            (item.descriptionBn ?? '').toLowerCase().includes(needle)
          );
        }),
      }))
      .filter((category) => category.items.length > 0);
  }, [categories, categoryId, query]);

  /**
   * Open the dish sheet with a shared-element transition.
   *
   * The thumbnail takes the `dish-hero` name for exactly one frame, then hands it to
   * the sheet's hero image inside the View Transition update — that hand-over is what
   * turns "a sheet appears" into "this photograph grows into place". Where View
   * Transitions are unavailable, or the guest prefers reduced motion, the sheet simply
   * opens: no fallback animation pretends otherwise.
   */
  const openDish = useCallback((item: MenuItem, thumb: HTMLElement | null) => {
    const canTransition =
      typeof document !== 'undefined' &&
      typeof (document as { startViewTransition?: unknown }).startViewTransition === 'function' &&
      !prefersReducedMotion();
    // Without View Transitions there is nothing to hand the name to, so the sheet opens
    // in the same tick — a deferred open would feel like a dropped tap.
    if (!thumb || !canTransition) {
      withViewTransition(() => setSelected(item));
      return;
    }
    thumb.style.viewTransitionName = 'dish-hero';
    requestAnimationFrame(() => {
      withViewTransition(() => {
        thumb.style.viewTransitionName = '';
        setSelected(item);
      });
    });
  }, []);

  /** The cause→effect moment: what you tapped travels to the cart it lands in. */
  const flyToCartFrom = useCallback((origin: Element | null) => {
    const cart = cartRef.current;
    if (!origin || !cart) return;
    const from = origin.getBoundingClientRect();
    const to = cart.getBoundingClientRect();
    flyToCart(
      { x: from.left + from.width / 2, y: from.top + from.height / 2 },
      { x: to.left + to.width / 2, y: to.top + to.height / 2 },
    );
  }, []);

  return (
    <div className="stack">
      <header className="menu-hero menu-parallax">
        <p className="label">{t('menu.title')}</p>
        <h1 className="menu-hero__line">
          {pick('Order from your table', 'টেবिल থেকেই অর্ডার করুন')}
        </h1>
        <div className="row row--between">
          <label className="field" style={{ flex: 1 }}>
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
          <span ref={cartRef} className="cart-badge stamp" aria-hidden="true">
            <Icon name="cart" size={18} />
          </span>
        </div>
      </header>

      <div className="tabs" role="group" aria-label={t('menu.title')}>
        <button
          type="button"
          className="chip"
          aria-pressed={categoryId === 'all'}
          onClick={() => {
            haptic('tap');
            setCategoryId('all');
          }}
        >
          {t('menu.title')}
        </button>
        {categories.map((category) => (
          <button
            key={category.id}
            type="button"
            className="chip"
            aria-pressed={categoryId === category.id}
            onClick={() => {
              haptic('tap');
              setCategoryId(category.id);
            }}
          >
            {pick(category.nameEn, category.nameBn)}
          </button>
        ))}
      </div>

      {filtered.length === 0 && (
        <div className="card" role="status">
          <p className="label">{t('menu.empty')}</p>
          <p className="muted small" style={{ margin: 0 }}>
            {pick(
              'Try a shorter word, or just browse the sections above.',
              'ছোট শব্দে খুঁজুন, অথবা উপরের বিভাগগুলো দেখুন।',
            )}
          </p>
        </div>
      )}

      {filtered.map((category) => (
        <section key={category.id} aria-labelledby={`cat-${category.id}`}>
          <div className="rule">
            <h2 id={`cat-${category.id}`} className="rule__label" style={{ margin: 0 }}>
              {pick(category.nameEn, category.nameBn)}
            </h2>
          </div>
          {category.items.map((item) => {
            const name = pick(item.nameEn, item.nameBn);
            return (
              <article className="dish dish--media" key={item.id} data-testid="dish">
                {/* The thumbnail is the shared element: it is what grows into the sheet. */}
                <div
                  className="dish__thumb"
                  ref={(element) => {
                    thumbs.current[item.id] = element;
                  }}
                >
                  <DishMedia
                    src={item.imageUrl}
                    alt={name}
                    sizes={MEDIA_SIZES.thumb}
                    initial={name.slice(0, 1)}
                  />
                </div>
                <div>
                  <h3 className="dish__name">{name}</h3>
                  {item.descriptionEn || item.descriptionBn ? (
                    <p className="small muted" style={{ margin: '2px 0 0' }}>
                      {pick(item.descriptionEn ?? '', item.descriptionBn ?? '')}
                    </p>
                  ) : null}
                  <div className="dish__meta">
                    <span className="price">{formatMoney(item.price, locale)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {item.prepTimeMinutes} {t('menu.minutes')}
                    </span>
                    {item.isVeg && <span>· {t('menu.veg')}</span>}
                    {!item.availableNow && (
                      <span className="badge badge--warn">{t('menu.unavailable')}</span>
                    )}
                    {item.spicyOptions.length > 0 && (
                      <span className="badge" aria-hidden="true">
                        <Icon name="flame" size={12} /> {item.spicyOptions.length}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn--primary dish__add"
                  disabled={!item.availableNow}
                  aria-label={`${t('menu.add')}: ${name}`}
                  onClick={() => openDish(item, thumbs.current[item.id] ?? null)}
                >
                  <Icon name="arrow-right" size={18} />
                </button>
              </article>
            );
          })}
        </section>
      ))}

      {selected && (
        <DishSheet
          item={selected}
          onClose={() => setSelected(null)}
          onAdd={(selection, trigger) => {
            // The full line, exactly as the reducer expects: the sheet owns the
            // labels and the snapshot price, because the server re-prices anyway and
            // the cart must show what the guest saw.
            const spicy = selected.spicyOptions.find(
              (option) => option.id === selection.spicyOptionId,
            );
            const addOns = selected.addOns.filter((addOn) => selection.addOnIds.includes(addOn.id));
            onAdd({
              menuItemId: selected.id,
              nameEn: selected.nameEn,
              nameBn: selected.nameBn,
              unitPrice: selected.price,
              quantity: selection.quantity,
              spicyOptionId: selection.spicyOptionId,
              spicyLabelEn: spicy?.nameEn ?? null,
              spicyLabelBn: spicy?.nameBn ?? null,
              addOnIds: selection.addOnIds,
              addOnLabels: addOns.map((addOn) => ({
                en: addOn.nameEn,
                bn: addOn.nameBn,
                price: addOn.price,
              })),
              specialNote: selection.note.trim() || null,
            });
            haptic('commit');
            if (prefersReducedMotion()) {
              cartRef.current?.setAttribute('data-pulse', 'true');
              window.setTimeout(
                () => cartRef.current?.removeAttribute('data-pulse'),
                DURATION.base + 40,
              );
            } else {
              flyToCartFrom(trigger);
            }
            setSelected(null);
          }}
        />
      )}
    </div>
  );
}

/**
 * The dish sheet.
 *
 * A native `<dialog>`: the browser gives focus containment, Escape and the backdrop
 * without a library. It rises as a ticket with a perforated top edge, and the spice
 * ladder underneath is the signature control — each level is a button with
 * `aria-pressed`, so a screen reader hears "Hot, pressed" rather than "level 3".
 */
function DishSheet({
  item,
  onClose,
  onAdd,
}: {
  item: MenuItem;
  onClose: () => void;
  onAdd: (selection: DishSelection, trigger: Element | null) => void;
}) {
  const { t, locale, pick } = useI18n();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const [spicyOptionId, setSpicyOptionId] = useState<string | null>(
    item.spicyOptions.find((option) => option.isDefault)?.id ?? item.spicyOptions[0]?.id ?? null,
  );
  const [addOnIds, setAddOnIds] = useState<string[]>([]);
  const [quantity, setQuantity] = useState(1);
  const [note, setNote] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    return () => {
      if (dialog?.open && typeof dialog.close === 'function') dialog.close();
    };
  }, []);

  const unitPaisa = toPaisa(item.price);
  const totalPaisa =
    unitPaisa * quantity +
    addOnIds.reduce((sum, id) => {
      const addOn = item.addOns.find((candidate) => candidate.id === id);
      return sum + (addOn ? toPaisa(addOn.price) : 0);
    }, 0);

  return (
    <dialog
      ref={dialogRef}
      className="card"
      style={{ width: 'min(560px, 100%)', padding: 0, border: '1px solid var(--line)' }}
      aria-labelledby="dish-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div style={{ padding: 'var(--sp-5) var(--sp-4) var(--sp-4)' }}>
        <div className="row row--between" style={{ alignItems: 'flex-start' }}>
          <div>
            <p className="label" style={{ margin: 0 }}>
              {pick('On the menu', 'মেনুতে আছে')}
            </p>
            <h2 id="dish-dialog-title" style={{ margin: '2px 0 var(--sp-2)' }}>
              {pick(item.nameEn, item.nameBn)}
            </h2>
          </div>
          <button
            type="button"
            className="btn btn--ghost"
            aria-label={t('common.cancel')}
            onClick={onClose}
          >
            <Icon name="close" />
          </button>
        </div>

        <div style={{ marginBottom: 'var(--sp-3)' }}>
          <DishMedia
            src={item.imageUrl}
            alt={pick(item.nameEn, item.nameBn)}
            sizes={MEDIA_SIZES.hero}
            priority
            className="sheet-hero"
            transitionName="dish-hero"
            initial={pick(item.nameEn, item.nameBn).slice(0, 1)}
          />
        </div>

        <div className="row row--between" style={{ marginBottom: 'var(--sp-3)' }}>
          <span className="price" style={{ fontSize: '1.2rem' }}>
            {formatMoney(item.price, locale)}
          </span>
          <span className="small muted">
            {item.prepTimeMinutes} {t('menu.minutes')}
          </span>
        </div>

        {item.spicyOptions.length > 0 && (
          <fieldset style={{ border: 0, padding: 0, margin: '0 0 var(--sp-4)' }}>
            <legend className="label" style={{ marginBottom: 'var(--sp-2)' }}>
              {t('menu.spicy')}
            </legend>
            <div className="spice">
              <div className="spice__track">
                {item.spicyOptions.map((option, index) => (
                  <button
                    key={option.id}
                    type="button"
                    className="spice__step"
                    aria-pressed={spicyOptionId === option.id}
                    onClick={() => {
                      haptic('tap');
                      setSpicyOptionId(option.id);
                    }}
                  >
                    <span style={{ display: 'flex', gap: 1 }} aria-hidden="true">
                      {Array.from({ length: Math.min(index + 1, 4) }, (_, flame) => (
                        <Icon key={flame} name="flame" size={14} className="spice__flame" />
                      ))}
                    </span>
                    {pick(option.nameEn, option.nameBn)}
                  </button>
                ))}
              </div>
            </div>
          </fieldset>
        )}

        {item.addOns.length > 0 && (
          <fieldset style={{ border: 0, padding: 0, margin: '0 0 var(--sp-4)' }}>
            <legend className="label" style={{ marginBottom: 'var(--sp-2)' }}>
              {t('menu.addOns')}
            </legend>
            <div className="row row--wrap">
              {item.addOns.map((addOn) => {
                const checked = addOnIds.includes(addOn.id);
                return (
                  <label
                    key={addOn.id}
                    className="chip"
                    data-checked={checked}
                    style={{ minHeight: 44, cursor: 'pointer' }}
                    aria-pressed={checked}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {
                        haptic('tap');
                        setAddOnIds((current) =>
                          current.includes(addOn.id)
                            ? current.filter((id) => id !== addOn.id)
                            : [...current, addOn.id],
                        );
                      }}
                      style={{ accentColor: 'var(--ember)', width: 18, height: 18 }}
                    />
                    {pick(addOn.nameEn, addOn.nameBn)}
                    <span className="price small">{formatMoney(addOn.price, locale)}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <label className="field" style={{ marginBottom: 'var(--sp-4)' }}>
          <span>{t('cart.note')}</span>
          <textarea
            className="textarea"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={2}
            maxLength={140}
          />
        </label>

        <div className="row row--between" style={{ marginBottom: 'var(--sp-4)' }}>
          <div className="stepper">
            <button
              type="button"
              aria-label="−"
              onClick={() => {
                haptic('tap');
                setQuantity((value) => Math.max(1, value - 1));
              }}
            >
              −
            </button>
            <span aria-live="polite" style={{ minWidth: '2rem', textAlign: 'center' }}>
              {quantity}
            </span>
            <button
              type="button"
              aria-label="+"
              onClick={() => {
                haptic('tap');
                setQuantity((value) => Math.min(20, value + 1));
              }}
            >
              +
            </button>
          </div>
          <span className="price">{formatMoney(fromPaisa(totalPaisa), locale)}</span>
        </div>

        <div className="row">
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            ref={addRef}
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => onAdd({ spicyOptionId, addOnIds, quantity, note }, addRef.current)}
          >
            {t('menu.add')}
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** Kept for the gallery and for tests that need the timing constants. */
export const MENU_MOTION = { sheet: DURATION.base, fly: 350, easing: EASING.out } as const;
