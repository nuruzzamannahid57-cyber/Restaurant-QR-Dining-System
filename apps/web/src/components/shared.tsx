'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
import { formatMoney } from '@/lib/money';

export function LanguageSwitcher(): ReactNode {
  const { locale, setLocale, t } = useI18n();
  const next = locale === 'en' ? 'bn' : 'en';
  return (
    <button
      type="button"
      className="chip"
      onClick={() => setLocale(next)}
      aria-label={`${t('a11y.language')}: ${next === 'bn' ? 'বাংলা' : 'English'}`}
      lang={next}
    >
      {locale === 'en' ? 'বাংলা' : 'English'}
    </button>
  );
}

export function TopBar({
  title,
  right,
  children,
}: {
  title: string;
  right?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  return (
    <header className="topbar">
      <span className="topbar__brand">{title}</span>
      {children}
      <LanguageSwitcher />
      {right}
    </header>
  );
}

/**
 * The verified-identity banner (sticker-swap defence).
 *
 * A guest is about to trust a page that arrived from a QR sticker somebody could
 * have printed over. Showing the restaurant name and the table number from the
 * *server's* answer, on every screen and above all on the payment screen, is what
 * makes a swapped sticker useless: the wrong sticker shows the wrong table.
 */
export function VerifiedTable({
  restaurantName,
  tableNumber,
  tableLabel,
  compact = false,
}: {
  restaurantName: string;
  tableNumber: number;
  tableLabel?: string | null;
  compact?: boolean;
}): ReactNode {
  const { t } = useI18n();
  return (
    <div className="verified" role="status" data-testid="verified-table">
      <span aria-hidden="true">📍</span>
      <span>
        {restaurantName}
        <span className="muted">
          {' · '}
          {t('table.number')} {tableNumber}
          {tableLabel ? ` (${tableLabel})` : ''}
        </span>
      </span>
      {!compact && <span className="badge badge--ok">{t('table.verified')}</span>}
    </div>
  );
}

const GUEST_NAV = [
  { href: '/menu', key: 'nav.menu' },
  { href: '/orders', key: 'nav.orders' },
  { href: '/games', key: 'nav.games' },
  { href: '/bill', key: 'nav.bill' },
] as const;

export function GuestNav({ base }: { base: string }): ReactNode {
  const pathname = usePathname();
  const { t } = useI18n();
  return (
    <nav className="bottom-nav" aria-label={t('app.name')}>
      {GUEST_NAV.map((item) => {
        const href = `${base}${item.href}`;
        const active = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link key={item.href} href={href} aria-current={active ? 'page' : undefined}>
            <span aria-hidden="true">
              {item.key === 'nav.menu'
                ? '🍽'
                : item.key === 'nav.orders'
                  ? '📋'
                  : item.key === 'nav.games'
                    ? '🎲'
                    : '💳'}
            </span>
            {t(item.key)}
          </Link>
        );
      })}
    </nav>
  );
}

export function StateBlock({
  title,
  children,
  tone = 'info',
}: {
  title: string;
  children?: ReactNode;
  tone?: 'info' | 'warn' | 'error';
}): ReactNode {
  return (
    <div
      className={tone === 'warn' ? 'card notice notice--warn' : 'card'}
      role={tone === 'error' ? 'alert' : undefined}
    >
      <p
        className={tone === 'error' ? 'error' : 'muted'}
        style={{ marginBottom: children ? '0.5rem' : 0 }}
      >
        {title}
      </p>
      {children}
    </div>
  );
}

export function Money({ value, locale }: { value: string; locale?: 'en' | 'bn' }): ReactNode {
  const { locale: active } = useI18n();
  return <span className="price">{formatMoney(value, locale ?? active)}</span>;
}
