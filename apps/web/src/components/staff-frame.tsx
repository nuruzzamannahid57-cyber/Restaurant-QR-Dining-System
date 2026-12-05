'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { useI18n } from '@/lib/i18n';
import { useStaff, type StaffUser } from '@/lib/staff';
import { LanguageSwitcher } from './shared';

const LINKS: { href: string; label: { en: string; bn: string }; roles: StaffUser['role'][] }[] = [
  { href: '/staff/kitchen', label: { en: 'Kitchen', bn: 'রান্নাঘর' }, roles: ['KITCHEN', 'ADMIN'] },
  { href: '/staff/waiter', label: { en: 'Floor', bn: 'ফ্লোর' }, roles: ['WAITER', 'ADMIN'] },
  { href: '/staff/cashier', label: { en: 'Cashier', bn: 'ক্যাশিয়ার' }, roles: ['CASHIER', 'ADMIN'] },
  { href: '/admin', label: { en: 'Admin', bn: 'অ্যাডমিন' }, roles: ['ADMIN'] },
];

/**
 * The staff frame, and the only client-side role gate.
 *
 * It is a convenience, not a security boundary: every route behind it is enforced
 * by the API's authorization matrix, and this check exists so a waiter is not shown
 * a link that will 403. A user who edits their way past it still meets the server.
 */
export function StaffFrame({
  title,
  children,
  allow,
}: {
  title: string;
  children: ReactNode;
  allow?: StaffUser['role'][];
}): ReactNode {
  const { user, ready, logout } = useStaff();
  const { t, locale, pick } = useI18n();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (ready && !user) router.replace('/staff/login');
  }, [ready, user, router]);

  if (!ready)
    return (
      <main className="shell">
        <p className="muted">{t('common.loading')}</p>
      </main>
    );
  if (!user)
    return (
      <main className="shell">
        <p className="muted">{t('common.loading')}</p>
      </main>
    );

  const permitted = !allow || user.role === 'ADMIN' || allow.includes(user.role);
  const nav = LINKS.filter((link) => user.role === 'ADMIN' || link.roles.includes(user.role));

  return (
    <>
      <main className="shell shell--wide" id="main">
        <header className="topbar">
          <span className="topbar__brand">{title}</span>
          <LanguageSwitcher />
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => void logout().then(() => router.replace('/staff/login'))}
          >
            {locale === 'bn' ? 'সাইন আউট' : 'Sign out'}
          </button>
        </header>

        <nav className="tabs" aria-label={title} style={{ marginBottom: '1rem' }}>
          {nav.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="chip"
              aria-current={pathname === link.href ? 'page' : undefined}
            >
              {pick(link.label.en, link.label.bn)}
            </Link>
          ))}
        </nav>

        <p className="small muted" style={{ marginTop: 0 }}>
          {user.name} · {user.role}
        </p>

        {permitted ? children : <p className="error">{t('a11y.skip')}</p>}
      </main>
    </>
  );
}
