import { describe, expect, it } from 'vitest';
import { galleryEnabled } from '@/lib/gallery-gate';

describe('gallery gate', () => {
  it('is available in development and test builds', () => {
    expect(galleryEnabled('development', undefined)).toBe(true);
    expect(galleryEnabled('test', undefined)).toBe(true);
  });

  it('is a 404 in a production build unless explicitly enabled', () => {
    expect(galleryEnabled('production', undefined)).toBe(false);
    expect(galleryEnabled('production', '0')).toBe(false);
    expect(galleryEnabled('production', '')).toBe(false);
  });

  it('can be switched on for a production smoke check', () => {
    expect(galleryEnabled('production', '1')).toBe(true);
  });

  it('defaults to the real environment when called with no arguments', () => {
    expect(typeof galleryEnabled()).toBe('boolean');
  });
});
