'use client';

/**
 * Offline-tolerant ordering.
 *
 * Restaurant Wi-Fi is the flakiest network a guest will use all day, so "send to
 * kitchen" must never lose an order or double it. An order that cannot be sent is
 * queued with the request body exactly as it was built, plus an idempotency key
 * minted once at queue time — so a retry after the phone reconnects is the *same*
 * request to the API, which deduplicates it, rather than a second round of food.
 *
 * The queue lives in `sessionStorage` alongside the cart: per tab, per visit, and
 * gone when the tab is. It is flushed in order, and the first non-network failure
 * stops the flush so a rejected order is shown to the guest instead of being
 * hammered at the server.
 */
export interface QueuedOrder {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly body: unknown;
  readonly queuedAt: number;
  readonly attempts: number;
}

const key = (tableToken: string): string => `qrdining.outbox.${tableToken}`;

export function newIdempotencyKey(): string {
  const bytes = new Uint8Array(18);
  if (typeof crypto !== 'undefined' && 'getRandomValues' in crypto) {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  }
  return `ord_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function loadOutbox(tableToken: string): QueuedOrder[] {
  try {
    const raw = sessionStorage.getItem(key(tableToken));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedOrder[]) : [];
  } catch {
    return [];
  }
}

export function saveOutbox(tableToken: string, queue: readonly QueuedOrder[]): void {
  try {
    if (queue.length === 0) sessionStorage.removeItem(key(tableToken));
    else sessionStorage.setItem(key(tableToken), JSON.stringify(queue));
  } catch {
    // ignore
  }
}

export function enqueue(tableToken: string, body: unknown): QueuedOrder[] {
  const queue = loadOutbox(tableToken);
  const next: QueuedOrder[] = [
    ...queue,
    {
      id: newIdempotencyKey(),
      idempotencyKey: newIdempotencyKey(),
      body,
      queuedAt: Date.now(),
      attempts: 0,
    },
  ];
  saveOutbox(tableToken, next);
  return next;
}

/**
 * Drains the queue through `send`, in order. `send` returns `'retry'` for a
 * transport failure, `'drop'` when the request is permanently rejected, and
 * `'sent'` otherwise; anything still queued stays queued.
 */
export async function flushOutbox(
  tableToken: string,
  send: (order: QueuedOrder) => Promise<'sent' | 'retry' | 'drop'>,
): Promise<{ sent: number; remaining: QueuedOrder[]; rejected: QueuedOrder[] }> {
  const queue = loadOutbox(tableToken);
  const remaining: QueuedOrder[] = [];
  const rejected: QueuedOrder[] = [];
  let sent = 0;
  let blocked = false;

  for (const order of queue) {
    if (blocked) {
      remaining.push(order);
      continue;
    }
    const result = await send({ ...order, attempts: order.attempts + 1 });
    if (result === 'sent') sent += 1;
    else if (result === 'drop') {
      rejected.push(order);
      blocked = true;
    } else {
      remaining.push({ ...order, attempts: order.attempts + 1 });
      blocked = true;
    }
  }

  saveOutbox(tableToken, remaining);
  return { sent, remaining, rejected };
}
