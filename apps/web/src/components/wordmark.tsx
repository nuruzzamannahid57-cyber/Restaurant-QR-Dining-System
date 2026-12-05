import type { ReactNode } from 'react';
import { brand } from '@/lib/brand';

/**
 * The wordmark: the owner's logo file if there is one, otherwise the name set in the
 * display face with the stamped rule that stands in for it. The switch is data
 * (`brand.logo.src`), not a conditional scattered through the screens.
 */
export function Wordmark({
  size = 'md',
  locale = 'en',
}: {
  size?: 'sm' | 'md' | 'lg';
  locale?: 'en' | 'bn';
}): ReactNode {
  const name = locale === 'bn' ? brand.nameBn : brand.name;
  const fontSize = size === 'lg' ? '1.6rem' : size === 'sm' ? '0.95rem' : '1.05rem';

  if (brand.logo.src) {
    return (
      <img
        src={brand.logo.src}
        alt={name}
        width={brand.logo.width}
        height={brand.logo.height}
        className="wordmark"
        decoding="async"
      />
    );
  }

  return (
    <span
      className="wordmark"
      lang={locale}
      style={{
        fontSize,
        fontFamily: 'var(--font-display)',
        fontWeight: 700,
        letterSpacing: '-0.01em',
      }}
    >
      {name}
      <span aria-hidden="true" style={{ color: 'var(--ember)' }}>
        .
      </span>
    </span>
  );
}
