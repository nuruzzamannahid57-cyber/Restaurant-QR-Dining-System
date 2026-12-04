import { AsyncLocalStorage } from 'node:async_hooks';

export type TrafficClass = 'VENUE' | 'OFF_SITE';

export interface RequestContext {
  requestId: string;
  /** Canonical client address after trusted-proxy resolution (D-26). */
  clientIp: string | null;
  trafficClass: TrafficClass;
  method: string;
  path: string;
  startedAt: number;
  userId?: string;
  role?: string;
  /** Set once the request has authenticated, so audit rows carry the actor. */
  actorType?: 'STAFF' | 'GUEST' | 'SYSTEM';
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/**
 * Request id for the caller. Falls back to a placeholder only when there is no
 * active request (startup logs, cron); it never invents a value that looks like
 * a client-supplied id.
 */
export function currentRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}

export function annotateContext(patch: Partial<RequestContext>): void {
  const context = storage.getStore();
  if (context) Object.assign(context, patch);
}
