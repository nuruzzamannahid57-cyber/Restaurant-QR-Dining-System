import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import type { ReactNode } from 'react';
import { I18nProvider, type Locale } from '@/lib/i18n';
import { MotionProvider } from '@/components/motion-provider';
import { brand, brandCssVariables } from '@/lib/brand';

/*
 * Self-hosted type. Four families, all woff2, shipped from our own origin as part of
 * the bundle — no fonts.googleapis.com, no CDN, so the CSP (`font-src 'self'`) is not
 * a promise we have to trust a third party to keep. The Bangla pair is loaded from
 * the same origin for the same reason, and `display: swap` comes from @fontsource.
 */
/* The `wght` builds carry the weight axis only — the optical-size and SOFT/`WONK`
 * axes double the file for refinements nobody can see at 16 px. */
import '@fontsource-variable/fraunces/wght.css';
import '@fontsource-variable/public-sans/wght.css';
import '@fontsource-variable/baloo-da-2/wght.css';
import '@fontsource/hind-siliguri/400.css';
import '@fontsource/hind-siliguri/600.css';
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
  title: `${brand.name} — QR dining`,
  description: `Scan the QR at your table to see the menu, order, and pay at ${brand.name}.`,
  applicationName: brand.name,
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
  manifest: '/manifest.webmanifest',
  appleWebApp: { capable: true, statusBarStyle: 'default', title: brand.name },
  icons: { icon: '/icons/icon.svg', apple: '/icons/icon.svg' },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f1e6' },
    { media: '(prefers-color-scheme: dark)', color: '#14110d' },
  ],
};

export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const locale: Locale = cookieStore.get('locale')?.value === 'bn' ? 'bn' : 'en';

  return (
    // The brand palette is applied here, from the one file that defines it.
    <html lang={locale} style={brandCssVariables()}>
      <body>
        <a className="skip-link" href="#main">
          {locale === 'bn' ? 'মূল অংশে যান' : 'Skip to content'}
        </a>
        <MotionProvider>
          <I18nProvider initialLocale={locale}>{children}</I18nProvider>
        </MotionProvider>
      </body>
    </html>
  );
}
