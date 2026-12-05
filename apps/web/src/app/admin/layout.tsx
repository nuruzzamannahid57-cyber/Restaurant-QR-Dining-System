'use client';

import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { LanguageSwitcher } from '@/components/shared';
import { useI18n } from '@/lib/i18n';
import { useStaff } from '@/lib/staff';

const LINKS = [
  { href: '/admin', key: 'admin.analytics' },
  { href: '/admin/menu', key: 'admin.menu' },
  { href: '/admin/users', key: 'admin.users' },
  { href: '/admin/settings', key: 'admin.settings' },
  { href: '/admin/reviews', key: 'admin.reviews' },
] as const;

/**
 * The admin back office.
 *
 * One frame, five screens, and a client-side ADMIN gate. The gate is a courtesy —
 * every API call behind these screens is checked by the authorization matrix, so a
 * non-admin who reaches a page still gets 403s instead of data.
 */
export default function AdminLayout({ children }: { children: ReactNode }): ReactNode {
  const { t } = useI18n();
  const { user, ready, logout } = useStaff();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (ready && !user) router.replace('/staff/login');
  }, [ready, user, router]);

  if (!ready || !user) {
    return (
      <main className="shell">
        <p className="muted">{t('common.loading')}</p>
      </main>
    );
  }

  if (user.role !== 'ADMIN') {
    return (
      <main className="shell" id="main">
        <p className="error">
          {t('admin.title')}: {t('common.cancel')}
        </p>
      </main>
    );
  }

  return (
    <main className="shell shell--wide" id="main">
      <header className="topbar">
        <span className="topbar__brand">{t('admin.title')}</span>
        <LanguageSwitcher />
        <button
          type="button"
          className="btn btn--secondary"
          onClick={() => void logout().then(() => router.replace('/staff/login'))}
        >
          {t('common.close')}
        </button>
      </header>

      <nav className="tabs" aria-label={t('admin.title')} style={{ marginBottom: '1rem' }}>
        {LINKS.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="chip"
            aria-current={pathname === link.href ? 'page' : undefined}
          >
            {t(link.key)}
          </Link>
        ))}
      </nav>

      {children}
    </main>
  );
}
