'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import { useGuest } from '@/lib/guest';
import { useI18n } from '@/lib/i18n';
import { GuestNav, StateBlock, TopBar, VerifiedTable } from './shared';

/**
 * The frame every guest screen sits in: the verified restaurant+table banner, a
 * title bar with the language switch, the screen itself, and the bottom nav.
 */
export function GuestFrame({
  title,
  children,
  requireSession = true,
  right,
}: {
  title: string;
  children: ReactNode;
  requireSession?: boolean;
  right?: ReactNode;
}): ReactNode {
  const { t, pick } = useI18n();
  const { tableToken, bootstrap, session, loading, error } = useGuest();
  const base = `/t/${tableToken}`;

  if (loading)
    return (
      <main className="shell">
        <p className="muted">{t('common.loading')}</p>
      </main>
    );

  if (error) {
    return (
      <main className="shell" id="main">
        <StateBlock title={error.message} tone="error">
          <p className="small">{error.code === 'TABLE_NOT_FOUND' ? t('table.notSeated') : ''}</p>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => window.location.reload()}
          >
            {t('common.retry')}
          </button>
        </StateBlock>
      </main>
    );
  }

  if (!bootstrap) return null;

  return (
    <>
      <main className="shell" id="main">
        <TopBar title={title} right={right} />
        <VerifiedTable
          restaurantName={pick(bootstrap.restaurant.nameEn, bootstrap.restaurant.nameBn)}
          tableNumber={bootstrap.table.number}
          tableLabel={bootstrap.table.label}
        />
        {requireSession && !session ? (
          <StateBlock title={t('table.notSeated')}>
            <Link className="btn btn--primary" href={base}>
              {t('pin.title')}
            </Link>
          </StateBlock>
        ) : (
          children
        )}
      </main>
      {session && <GuestNav base={base} />}
    </>
  );
}
