import { canonicalJson } from './canonical-json';

describe('canonical JSON (audit hash input)', () => {
  it('is insensitive to key order', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
  });

  it('drops undefined but keeps null', () => {
    expect(canonicalJson({ a: undefined, b: null })).toBe('{"b":null}');
  });

  it('normalises dates to ISO strings', () => {
    const date = new Date('2026-01-02T03:04:05.678Z');
    expect(canonicalJson({ at: date })).toBe('{"at":"2026-01-02T03:04:05.678Z"}');
  });

  it('sorts nested objects and preserves array order', () => {
    expect(canonicalJson({ x: { d: 1, c: [3, 2] } })).toBe('{"x":{"c":[3,2],"d":1}}');
  });

  it('refuses values it cannot represent deterministically', () => {
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
    expect(() => canonicalJson({ f: () => 1 })).toThrow();
  });
});
