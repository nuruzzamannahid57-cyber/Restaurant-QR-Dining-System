import type { SVGProps } from 'react';

/**
 * The icon set, drawn for this brand on a 24 px grid: 2 px stroke, round joins,
 * open counters, no filled shapes except where a filled icon means "selected".
 *
 * They are inline SVG rather than an icon font or a sprite: the CSP forbids external
 * resources, and an inline path is one paint cheaper than a network request on the
 * venue's Wi-Fi.
 */
export type IconName =
  | 'flame'
  | 'cart'
  | 'bell'
  | 'clock'
  | 'receipt'
  | 'table'
  | 'star'
  | 'check'
  | 'arrow-right'
  | 'chevron-right'
  | 'wifi'
  | 'play'
  | 'trophy'
  | 'split'
  | 'waiter'
  | 'close';

const PATHS: Record<IconName, React.ReactNode> = {
  flame: (
    <path d="M12 3c2.2 2.6 1.1 4.3.3 5.2-.7.8-.4 2 .6 2.3 1 .3 1.7-.5 1.9-1.4 1.9 1.7 2.7 3.6 2.7 5.4A6.5 6.5 0 0 1 5 14.5C5 11 7.6 8.3 12 3Z" />
  ),
  cart: (
    <>
      <path d="M3 4h2.2l2.1 9.4a2 2 0 0 0 2 1.6h7.1a2 2 0 0 0 2-1.5L20 8H6" />
      <circle cx="10" cy="19" r="1.4" />
      <circle cx="17" cy="19" r="1.4" />
    </>
  ),
  bell: (
    <>
      <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2.2H4.5L6 16Z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  receipt: (
    <>
      <path d="M6 3.5h12v17l-3-2-3 2-3-2-3 2v-17Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </>
  ),
  table: (
    <>
      <path d="M3.5 9.5h17M6 9.5V19M18 9.5V19M8 9.5V13m8-3.5V13" />
      <path d="M4.5 12.5h15" />
    </>
  ),
  star: <path d="m12 3.6 2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.9l6-.8L12 3.6Z" />,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  'arrow-right': <path d="M4 12h15m-5.5-5.5L19.5 12l-6 5.5" />,
  'chevron-right': <path d="m9 5.5 6.5 6.5L9 18.5" />,
  wifi: (
    <>
      <path d="M2.5 8.5a14 14 0 0 1 19 0M6 12.5a9 9 0 0 1 12 0M9.5 16.4a4.2 4.2 0 0 1 5 0" />
      <circle cx="12" cy="20" r="1" />
    </>
  ),
  play: <path d="M8 4.5 20 12 8 19.5v-15Z" />,
  trophy: (
    <>
      <path d="M8 4.5h8v4.2a4 4 0 0 1-8 0V4.5Z" />
      <path d="M8 6H5.5v1.6A3.4 3.4 0 0 0 9 11M16 6h2.5v1.6A3.4 3.4 0 0 1 15 11" />
      <path d="M12 12.7V16m-3 4h6" />
    </>
  ),
  split: (
    <>
      <path d="M4 6h5l9 12h3M4 18h5l3-4" />
      <path d="m18 15 3 3-3 3" />
    </>
  ),
  waiter: (
    <>
      <circle cx="12" cy="6.5" r="2.6" />
      <path d="M6 20v-2.2A4.8 4.8 0 0 1 10.8 13h2.4A4.8 4.8 0 0 1 18 17.8V20" />
      <path d="M4 11h3M17 11h3" />
    </>
  ),
  close: <path d="m6 6 12 12M18 6 6 18" />,
};

export function Icon({
  name,
  size = 20,
  filled = false,
  ...rest
}: { name: IconName; size?: number; filled?: boolean } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {PATHS[name]}
    </svg>
  );
}
