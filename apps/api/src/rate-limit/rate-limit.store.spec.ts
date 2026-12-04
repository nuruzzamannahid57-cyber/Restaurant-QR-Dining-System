import { MemoryRateLimitStore, MemoryTtlStore } from './rate-limit.store';

describe('sliding-window rate-limit store', () => {
  it('allows up to the limit then refuses with a retry hint', () => {
    const store = new MemoryRateLimitStore();
    const start = 1_000_000;
    for (let index = 0; index < 3; index += 1) {
      expect(store.hit('k', 3, 1000, start + index).allowed).toBe(true);
    }
    const blocked = store.hit('k', 3, 1000, start + 10);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);
    // After the window slides, the oldest hits fall out.
    expect(store.hit('k', 3, 1000, start + 1001).allowed).toBe(true);
  });

  it('keeps keys independent', () => {
    const store = new MemoryRateLimitStore();
    expect(store.hit('a', 1, 1000, 0).allowed).toBe(true);
    expect(store.hit('a', 1, 1000, 0).allowed).toBe(false);
    expect(store.hit('b', 1, 1000, 0).allowed).toBe(true);
  });

  it('sweeps expired buckets', () => {
    const store = new MemoryRateLimitStore();
    store.hit('k', 1, 1000, 0);
    expect(store.size).toBe(1);
    store.sweep(5000);
    expect(store.size).toBe(0);
  });

  it('resets a single key', () => {
    const store = new MemoryRateLimitStore();
    store.hit('k', 1, 1000, 0);
    store.reset('k');
    expect(store.hit('k', 1, 1000, 0).allowed).toBe(true);
  });

  it('bounds the stored timestamps to the limit', () => {
    const store = new MemoryRateLimitStore();
    for (let index = 0; index < 5; index += 1) store.hit('k', 5, 60_000, index);
    expect(store.hit('k', 5, 60_000, 100).allowed).toBe(false);
  });
});

describe('TTL store', () => {
  it('expires entries and counts increments with a fixed window', () => {
    const store = new MemoryTtlStore();
    jest.useFakeTimers();
    store.set('k', 'v', 1000);
    expect(store.get('k')).toBe('v');
    jest.advanceTimersByTime(1500);
    expect(store.get('k')).toBeUndefined();

    expect(store.increment('n', 1000)).toBe(1);
    expect(store.increment('n', 1000)).toBe(2);
    jest.advanceTimersByTime(1500);
    expect(store.increment('n', 1000)).toBe(1);
    jest.useRealTimers();
  });
});
