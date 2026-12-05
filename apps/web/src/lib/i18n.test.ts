import { describe, expect, it } from 'vitest';
import { dictionary } from './i18n';

/**
 * Bilingual means both languages, everywhere.
 *
 * A missing Bangla string is invisible to an English reviewer and immediately
 * obvious to the guest it fails, so the parity check lives in CI rather than in a
 * spreadsheet.
 */
describe('dictionary', () => {
  it('has a non-empty Bangla string for every English key', () => {
    for (const [key, value] of Object.entries(dictionary)) {
      expect(value.en.trim().length, key).toBeGreaterThan(0);
      expect(value.bn.trim().length, key).toBeGreaterThan(0);
    }
  });

  it('does not leave English copy in the Bangla column', () => {
    const suspicious = Object.entries(dictionary).filter(([key, value]) => {
      // The two columns are separate literal unions, so compare through `String`
      // rather than asking TypeScript to prove a `never` overlap.
      const same = String(value.bn) === String(value.en);
      return same && !key.startsWith('pay.') && !key.startsWith('admin.');
    });
    expect(suspicious.map(([key]) => key)).toEqual([]);
  });
});
