import Link from 'next/link';
import { Wordmark } from '@/components/wordmark';
import type { ReactNode } from 'react';

/**
 * The landing page: no menu, no data, no session.
 *
 * Everything a guest needs is behind their table's QR token, so this page is only a
 * signpost — scan the sticker at the table, or sign in if you work here. It is
 * static and cached, because a hundred phones hitting it while a queue forms should
 * cost nothing.
 */
export default function LandingPage(): ReactNode {
  return (
    <main className="shell" id="main" style={{ maxWidth: '28rem' }}>
      <header className="topbar">
        <Wordmark size="md" />
      </header>
      <section className="card">
        <h1>Scan. Order. Eat.</h1>
        <p>
          Point your camera at the QR code on your table to see the menu, order, call a waiter and
          pay — in English or বাংলা. There is no app to install.
        </p>
        <p className="small muted">
          The QR sticker carries the table number. Every screen shows the restaurant name and your
          table number, so you can be sure you are ordering at the table you are sitting at.
        </p>
      </section>
      <p className="small">
        <Link href="/staff/login">Staff sign in →</Link>
      </p>
    </main>
  );
}
