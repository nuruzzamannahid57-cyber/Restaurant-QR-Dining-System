/**
 * The brand, in one place.
 *
 * Everything a restaurateur would want to change before opening — the name, the
 * wordmark, the story, the cuisine and the palette — lives here and nowhere else. The
 * components read these values; `globals.css` keeps matching defaults so a page that is
 * rendered without the layout still has the right ground, and `brandCssVariables()`
 * overrides them on `<html>` from this file at request time. There is no hard-coded
 * brand string anywhere else in the app (a test enforces that for the name).
 *
 * EVERYTHING HERE IS A PLACEHOLDER until the owner supplies the real values: this is
 * the file to edit, and it is the only file to edit.
 */

export interface Brand {
  /** Trading name, Latin script. */
  readonly name: string;
  /** Trading name, Bangla script. */
  readonly nameBn: string;
  /** Cuisine, one line — used in the share card and the empty states. */
  readonly cuisine: { readonly en: string; readonly bn: string };
  /** The story, 1–2 sentences, in the owner's voice. */
  readonly story: { readonly en: string; readonly bn: string };
  /** Tone words the copy was written against. */
  readonly tone: readonly string[];
  /** Wordmark: a self-hosted file if the owner has one, otherwise set in type. */
  readonly logo: { readonly src: string | null; readonly width: number; readonly height: number };
  /** Named colours. These are the only colour values in the product. */
  readonly palette: {
    readonly paper: string;
    readonly paperDeep: string;
    readonly surface: string;
    readonly ink: string;
    readonly inkMuted: string;
    readonly line: string;
    readonly lineStrong: string;
    readonly primary: string;
    readonly primaryInk: string;
    readonly accent: string;
    readonly success: string;
    readonly danger: string;
  };
  /** Dark-mode overrides; only the roles that must change are listed. */
  readonly paletteDark: Partial<Brand['palette']>;
}

export const brand: Brand = {
  name: 'BhojonDine',
  nameBn: 'ভোজনডাইন',
  cuisine: {
    en: 'Old-Dhaka rice house — kacchi, borhani, kebabs.',
    bn: 'পুরান ঢাকার ভাতের বাড়ি — কাচ্চি, বোরহানি, কাবাব।',
  },
  story: {
    en: 'One kitchen, one fire, family recipes from Puran Dhaka. Nothing fusion, nothing frozen.',
    bn: 'এক রান্নাঘর, এক আঁচ, পুরান ঢাকার পারিবারিক রেসিপি। ফিউশন নেই, ফ্রোজেন নেই।',
  },
  tone: ['warm', 'precise', 'alive'],
  // No logo file has been supplied. When one arrives it goes in `public/brand/` and this
  // becomes { src: '/brand/logo.svg', width: 132, height: 32 } — the wordmark component
  // switches over without a code change.
  logo: { src: null, width: 132, height: 32 },
  palette: {
    paper: '#f7f1e6',
    paperDeep: '#efe6d6',
    surface: '#fffdf8',
    ink: '#16120e',
    inkMuted: '#6e6353',
    line: '#dcd2c0',
    lineStrong: '#b9a98f',
    primary: '#b23a1f',
    primaryInk: '#fffaf3',
    accent: '#d99a2b',
    success: '#1e5b4a',
    danger: '#a4161a',
  },
  paletteDark: {
    paper: '#14110d',
    paperDeep: '#1d1913',
    surface: '#211c16',
    ink: '#f7f1e6',
    inkMuted: '#bcaf9a',
    line: '#3a332a',
    lineStrong: '#5b5145',
    primary: '#e8785f',
    primaryInk: '#2a0f08',
    accent: '#e8b256',
    success: '#7fd3b0',
    danger: '#f08a8a',
  },
};

/**
 * The palette as CSS custom properties, applied to `<html>` by the layout.
 *
 * Inline style attributes are permitted by the CSP (`style-src 'self' 'unsafe-inline'`,
 * a documented concession for Next's streaming style attribute) and, unlike an inline
 * `<script>`, they cannot execute anything. This is why the brand can be data rather
 * than markup.
 */
export function brandCssVariables(): Record<string, string> {
  const { palette } = brand;
  return {
    '--brand-name': `"${brand.name}"`,
    '--paper': palette.paper,
    '--paper-deep': palette.paperDeep,
    '--surface': palette.surface,
    '--ink': palette.ink,
    '--ink-muted': palette.inkMuted,
    '--line': palette.line,
    '--line-strong': palette.lineStrong,
    '--ember': palette.primary,
    '--ember-ink': palette.primaryInk,
    '--saffron': palette.accent,
    '--moss': palette.success,
    '--danger': palette.danger,
  };
}

/** Dark-mode variable block, emitted as a data attribute rather than a media query. */
export function brandDarkCssVariables(): Record<string, string> {
  const palette = { ...brand.palette, ...brand.paletteDark };
  return {
    '--paper': palette.paper,
    '--paper-deep': palette.paperDeep,
    '--surface': palette.surface,
    '--ink': palette.ink,
    '--ink-muted': palette.inkMuted,
    '--line': palette.line,
    '--line-strong': palette.lineStrong,
    '--ember': palette.primary,
    '--ember-ink': palette.primaryInk,
    '--saffron': palette.accent,
    '--moss': palette.success,
    '--danger': palette.danger,
  };
}
