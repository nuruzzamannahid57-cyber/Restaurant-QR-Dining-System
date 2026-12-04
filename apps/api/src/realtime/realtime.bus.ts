import { Injectable, Logger } from '@nestjs/common';
import { Subject, filter, Observable } from 'rxjs';

/**
 * In-process fan-out for realtime events.
 *
 * Domain services publish; the Socket.IO gateway is the only subscriber that
 * speaks to clients. Keeping it a subject (not a direct gateway call) means the
 * ordering code has no dependency on the transport — which is also what makes
 * "games/analytics must not break ordering" trivial to honour: a slow or broken
 * socket layer cannot block an order, because publishing is synchronous and
 * non-blocking.
 */
export interface RealtimeEvent<T = unknown> {
  /** Room that should receive it: `table:<id>`, `kitchen`, or `staff`. */
  readonly room: string;
  readonly event: string;
  readonly payload: T;
}

@Injectable()
export class RealtimeBus {
  private readonly logger = new Logger(RealtimeBus.name);
  private readonly events = new Subject<RealtimeEvent>();

  publish<T>(event: RealtimeEvent<T>): void {
    try {
      this.events.next(event as RealtimeEvent);
    } catch (error) {
      // Realtime is best-effort: a broken subscriber must never fail the order.
      this.logger.warn(`realtime publish failed: ${(error as Error).message}`);
    }
  }

  subscribe(): Observable<RealtimeEvent> {
    return this.events.asObservable();
  }

  subscribeTo(room: string): Observable<RealtimeEvent> {
    return this.events.pipe(filter((event) => event.room === room));
  }
}

export function tableRoom(tableId: string): string {
  return `table:${tableId}`;
}

export const KITCHEN_ROOM = 'kitchen';
export const STAFF_ROOM = 'staff';
