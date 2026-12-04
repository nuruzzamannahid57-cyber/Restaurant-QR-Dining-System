/**
 * Operational tuning for the floor domain. These are *not* secrets, so they live
 * in one small module with safe defaults instead of widening the boot-time secret
 * contract in `config/env.schema.ts`; each value is still clamped to a range so a
 * typo cannot disable a protection.
 */
function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  const value = Number.isFinite(parsed) ? parsed : fallback;
  return Math.min(max, Math.max(min, value));
}

export const FLOOR = {
  /** How long a table session may stay open before the sweeper expires it. */
  get sessionTtlMinutes(): number {
    return intFromEnv('SESSION_TTL_MINUTES', 240, 15, 720);
  },
  /** Lifetime of the guest URL session token handed out by activation. */
  get clientTokenTtlMinutes(): number {
    return intFromEnv('CLIENT_TOKEN_TTL_MINUTES', 240, 15, 720);
  },
  /** A seating PIN is short-lived and single use (D-04). */
  get pinTtlMinutes(): number {
    return intFromEnv('ACTIVATION_PIN_TTL_MINUTES', 15, 1, 30);
  },
  get pinMaxFails(): number {
    return intFromEnv('ACTIVATION_PIN_MAX_FAILS', 5, 3, 10);
  },
  get pinLockMinutes(): number {
    return intFromEnv('ACTIVATION_PIN_LOCK_MINUTES', 15, 1, 60);
  },
  get seatingRequestTtlMinutes(): number {
    return intFromEnv('SEATING_REQUEST_TTL_MINUTES', 10, 2, 30);
  },
  /**
   * How a party gets a session (D-03). `STAFF_OPEN` — the waiter seats them and the
   * console hands out the link; `GUEST_PIN` — they request seating and type the
   * one-time PIN the waiter reads out. Exposed as a venue switch here until the
   * settings screen lands (D-29); never printed on the table card either way.
   */
  get acceptanceMode(): 'STAFF_OPEN' | 'GUEST_PIN' {
    return process.env.TABLE_ACCEPTANCE_MODE === 'GUEST_PIN' ? 'GUEST_PIN' : 'STAFF_OPEN';
  },
  /** Order tracking stops being visible to a guest after this long. */
  get orderHistoryMinutes(): number {
    return intFromEnv('ORDER_VISIBLE_MINUTES', 720, 60, 1440);
  },
} as const;

/** Headers the guest app uses; kept in one place so the gateway can share them. */
export const SESSION_TOKEN_HEADER = 'x-table-session';
