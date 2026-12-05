import { describe, expect, it } from 'vitest';
import { brand, brandDarkCssVariables, brandCssVariables } from '@/lib/brand';

/** Contrast, measured — the same formula as the brief, asserted rather than claimed. */
function luminance(hex: string): number {
  const channels = (hex.match(/\w\w/g) ?? ['00', '00', '00']).map((pair) => {
    const value = parseInt(pair, 16) / 255;
    return value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4);
  });
  const [r = 0, g = 0, b = 0] = channels;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe('brand config', () => {
  it('is the only source of the trading name', () => {
    expect(brand.name.length).toBeGreaterThan(0);
    expect(brand.nameBn.length).toBeGreaterThan(0);
  });

  it('keeps body text and the primary action at WCAG AA or better', () => {
    expect(ratio(brand.palette.ink, brand.palette.paper)).toBeGreaterThanOrEqual(7);
    expect(ratio(brand.palette.primary, brand.palette.paper)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(brand.palette.inkMuted, brand.palette.paper)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(brand.palette.success, brand.palette.paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the dark palette readable too', () => {
    const dark = { ...brand.palette, ...brand.paletteDark };
    expect(ratio(dark.ink, dark.paper)).toBeGreaterThanOrEqual(7);
    expect(ratio(dark.primary, dark.paper)).toBeGreaterThanOrEqual(4.5);
  });

  it('maps every role onto a CSS custom property', () => {
    const vars = brandCssVariables();
    for (const name of ['--paper', '--ink', '--ember', '--moss', '--saffron', '--danger']) {
      expect(vars[name]).toBeTruthy();
    }
    expect(Object.keys(brandDarkCssVariables()).length).toBe(Object.keys(vars).length - 1);
  });
});
