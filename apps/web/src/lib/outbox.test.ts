import { beforeEach, describe, expect, it } from 'vitest';
import { enqueue, flushOutbox, loadOutbox, newIdempotencyKey } from './outbox';

const TABLE = 'tok_test';

describe('offline outbox', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps an order that could not be sent, and retries it with the same key', async () => {
    enqueue(TABLE, { items: [{ menuItemId: 'x', quantity: 1 }] });
    const [queued] = loadOutbox(TABLE);
    expect(queued).toBeDefined();

    const seen: string[] = [];
    const first = await flushOutbox(TABLE, async (order) => {
      seen.push(order.idempotencyKey);
      return 'retry';
    });
    expect(first.sent).toBe(0);
    expect(first.remaining).toHaveLength(1);
    expect(loadOutbox(TABLE)[0]!.idempotencyKey).toBe(seen[0]);
    expect(loadOutbox(TABLE)[0]!.attempts).toBe(1);

    const second = await flushOutbox(TABLE, async (order) => {
      seen.push(order.idempotencyKey);
      return 'sent';
    });
    expect(second.sent).toBe(1);
    expect(loadOutbox(TABLE)).toHaveLength(0);
    // The retry carried the *same* idempotency key, so the API deduplicates it.
    expect(seen[0]).toBe(seen[1]);
  });

  it('stops at a rejected order instead of hammering the API', async () => {
    enqueue(TABLE, { items: [] });
    enqueue(TABLE, { items: [] });
    const result = await flushOutbox(TABLE, async () => 'drop');
    expect(result.rejected).toHaveLength(1);
    expect(result.remaining).toHaveLength(1);
  });

  it('mints keys that are unique and URL-safe', () => {
    const keys = new Set(Array.from({ length: 100 }, () => newIdempotencyKey()));
    expect(keys.size).toBe(100);
    for (const key of keys) expect(key).toMatch(/^ord_[0-9a-f]{36}$/);
  });
});
