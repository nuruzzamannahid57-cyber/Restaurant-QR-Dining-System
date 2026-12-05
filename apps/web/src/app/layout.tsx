import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { I18nProvider, type Locale } from '@/lib/i18n';
import './globals.css';

/**
 * The document shell.
 *
 * `referrer: 'no-referrer'` is not cosmetic: the guest's session token lives in
 * `sessionStorage` and never in a URL, and this is the second lock — even if a link
 * to another host were rendered, that host would learn nothing about the page the
 * guest came from. `dynamic = 'force-dynamic'` keeps the locale cookie and the
 * per-request CSP nonce from being frozen into a cached document.
 */
export const metadata: Metadata = {
  title: 'Bhojondine — QR dining',
  description: 'Scan the QR at your table to see the menu, order, and pay.',
  applicationName: 'Bhojondine',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Bhojondine' },
  icons: { icon: '/icons/icon.svg', apple: '/icons/icon.svg' },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fbfaf7' },
    { media: '(prefers-color-scheme: dark)', color: '#14120f' },
  ],
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const locale: Locale = cookieStore.get('locale')?.value === 'bn' ? 'bn' : 'en';

  return (
    <html lang={locale}>
      <body>
        <a className="skip-link" href="#main">
          {locale === 'bn' ? 'মূল অংশে যান' : 'Skip to content'}
        </a>
        <I18nProvider initialLocale={locale}>{children}</I18nProvider>
      </body>
    </html>
  );
}
