import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { Gallery } from './gallery';

export const metadata: Metadata = { title: 'Component gallery', robots: { index: false } };

/**
 * The living gallery.
 *
 * A design system that is not exercised in one place rots: a token gets overridden in
 * a screen, a state is never designed, Bangla is tested only where someone remembered
 * to type it. This route renders every primitive, every state and both languages in
 * both motion modes — and it is compiled into the production bundle only if someone
 * asks for it, because a guest should not download the gallery.
 */
export default function GalleryPage(): ReactNode {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_GALLERY !== '1') {
    notFound();
  }
  return <Gallery />;
}
