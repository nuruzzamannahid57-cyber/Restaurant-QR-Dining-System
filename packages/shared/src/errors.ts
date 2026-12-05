/**
 * Error catalogue shared by the API (to emit RFC 9457 problem documents) and the
 * web app (to render the right copy). Every API error response carries a stable
 * machine `code`; clients branch on the code, never on the prose.
 *
 * `status` is the HTTP status the API must use for that code. The runtime asserts
 * the two agree, so a controller cannot return 400 for a `code` the spec maps to 403.
 */
export interface ErrorDefinition {
  readonly status: number;
  readonly title: string;
}

export const ERROR_CODES = {
  // ── transport / generic ────────────────────────────────────────────────
  BAD_REQUEST: { status: 400, title: 'Bad Request' },
  VALIDATION_FAILED: { status: 422, title: 'Validation Failed' },
  UNAUTHORIZED: { status: 401, title: 'Unauthorized' },
  FORBIDDEN: { status: 403, title: 'Forbidden' },
  /** The request did not carry a valid Worker-signed client address (ADR D-47). */
  UNTRUSTED_EDGE: { status: 403, title: 'Untrusted edge' },
  NOT_FOUND: { status: 404, title: 'Not Found' },
  METHOD_NOT_ALLOWED: { status: 405, title: 'Method Not Allowed' },
  CONFLICT: { status: 409, title: 'Conflict' },
  PAYLOAD_TOO_LARGE: { status: 413, title: 'Payload Too Large' },
  UNSUPPORTED_MEDIA_TYPE: { status: 415, title: 'Unsupported Media Type' },
  RATE_LIMITED: { status: 429, title: 'Too Many Requests' },
  INTERNAL_ERROR: { status: 500, title: 'Internal Server Error' },

  // ── authentication ─────────────────────────────────────────────────────
  INVALID_CREDENTIALS: { status: 401, title: 'Unauthorized' },
  ACCOUNT_LOCKED: { status: 423, title: 'Locked' },
  ACCOUNT_INACTIVE: { status: 401, title: 'Unauthorized' },
  TOKEN_EXPIRED: { status: 401, title: 'Unauthorized' },
  TOKEN_INVALID: { status: 401, title: 'Unauthorized' },
  REFRESH_TOKEN_INVALID: { status: 401, title: 'Unauthorized' },
  REFRESH_REUSE_DETECTED: { status: 401, title: 'Unauthorized' },
  MFA_CHALLENGE_INVALID: { status: 401, title: 'Unauthorized' },
  MFA_CODE_INVALID: { status: 401, title: 'Unauthorized' },
  MFA_ALREADY_ENROLLED: { status: 409, title: 'Conflict' },
  MFA_NOT_ENROLLED: { status: 409, title: 'Conflict' },
  MFA_ENROLMENT_REQUIRED: { status: 403, title: 'Forbidden' },
  RECOVERY_CODE_INVALID: { status: 401, title: 'Unauthorized' },
  PASSWORD_POLICY_VIOLATION: { status: 422, title: 'Validation Failed' },
  PASSWORD_BREACHED: { status: 422, title: 'Validation Failed' },
  PASSWORD_REUSE_NOT_ALLOWED: { status: 422, title: 'Validation Failed' },
  CSRF_TOKEN_INVALID: { status: 403, title: 'Forbidden' },
  STEP_UP_REQUIRED: { status: 403, title: 'Forbidden' },
  STEP_UP_INVALID: { status: 403, title: 'Forbidden' },
  STEP_UP_PURPOSE_MISMATCH: { status: 403, title: 'Forbidden' },

  // ── accounts & settings ────────────────────────────────────────────────
  EMAIL_ALREADY_EXISTS: { status: 409, title: 'Conflict' },
  LAST_ADMIN: { status: 409, title: 'Conflict' },
  SELF_ACTION_FORBIDDEN: { status: 403, title: 'Forbidden' },
  SETTINGS_INVALID: { status: 422, title: 'Validation Failed' },

  // ── floor, menu and ordering (step 4) ──────────────────────────────────
  TABLE_NOT_FOUND: { status: 404, title: 'Not Found' },
  TABLE_TOKEN_INVALID: { status: 404, title: 'Not Found' },
  TABLE_OCCUPIED: { status: 409, title: 'Conflict' },
  TABLE_HAS_OPEN_SESSION: { status: 409, title: 'Conflict' },
  ACTIVATION_PIN_INVALID: { status: 401, title: 'Unauthorized' },
  ACTIVATION_PIN_EXPIRED: { status: 401, title: 'Unauthorized' },
  ACTIVATION_LOCKED: { status: 423, title: 'Locked' },
  SESSION_REQUIRED: { status: 401, title: 'Unauthorized' },
  SESSION_INVALID: { status: 401, title: 'Unauthorized' },
  SESSION_CLOSED: { status: 409, title: 'Conflict' },
  SEATING_REQUEST_DUPLICATE: { status: 409, title: 'Conflict' },
  SEATING_REQUEST_NOT_PENDING: { status: 409, title: 'Conflict' },
  MENU_ITEM_UNAVAILABLE: { status: 409, title: 'Conflict' },
  MENU_CATEGORY_INVALID: { status: 422, title: 'Validation Failed' },
  ADD_ON_UNAVAILABLE: { status: 409, title: 'Conflict' },
  CART_EMPTY: { status: 422, title: 'Validation Failed' },
  ORDER_INVALID_TRANSITION: { status: 409, title: 'Conflict' },
  ORDER_NOT_EDITABLE: { status: 409, title: 'Conflict' },
  WAITER_CALL_LIMITED: { status: 429, title: 'Too Many Requests' },
  UPLOAD_INFECTED: { status: 422, title: 'Validation Failed' },
  UPLOAD_REJECTED: { status: 422, title: 'Validation Failed' },
  SCANNER_UNAVAILABLE: { status: 503, title: 'Service Unavailable' },

  // ── billing and payments (step 5) ──────────────────────────────────────
  BILL_NOT_FOUND: { status: 404, title: 'Not Found' },
  BILL_EMPTY: { status: 409, title: 'Conflict' },
  BILL_NOT_OPEN: { status: 409, title: 'Conflict' },
  BILL_ALREADY_PAID: { status: 409, title: 'Conflict' },
  BILL_NOT_PAID: { status: 409, title: 'Conflict' },
  BILL_TOTAL_MISMATCH: { status: 409, title: 'Conflict' },
  DISCOUNT_EXCEEDS_TOTAL: { status: 422, title: 'Validation Failed' },
  DUAL_CONTROL_REQUIRED: { status: 409, title: 'Conflict' },
  PAYMENT_NOT_FOUND: { status: 404, title: 'Not Found' },
  PAYMENT_METHOD_UNAVAILABLE: { status: 409, title: 'Conflict' },
  PAYMENT_AMOUNT_MISMATCH: { status: 422, title: 'Validation Failed' },
  PAYMENT_CURRENCY_MISMATCH: { status: 422, title: 'Validation Failed' },
  PAYMENT_REFERENCE_MISMATCH: { status: 422, title: 'Validation Failed' },
  PAYMENT_GATEWAY_UNAVAILABLE: { status: 502, title: 'Bad Gateway' },
  PAYMENT_ALREADY_SETTLED: { status: 409, title: 'Conflict' },
  PAYMENT_EXPIRED: { status: 409, title: 'Conflict' },
  PAYMENT_NOT_PENDING: { status: 409, title: 'Conflict' },
  PAYMENT_LIMIT_EXCEEDED: { status: 429, title: 'Too Many Requests' },
  IDEMPOTENCY_KEY_REUSED: { status: 409, title: 'Conflict' },
  WEBHOOK_SIGNATURE_INVALID: { status: 401, title: 'Unauthorized' },
  WEBHOOK_REPLAYED: { status: 200, title: 'OK' },
  REFUND_NOT_ALLOWED: { status: 409, title: 'Conflict' },
  REVIEW_NOT_ALLOWED: { status: 422, title: 'Validation Failed' },
  REVIEW_ALREADY_SUBMITTED: { status: 409, title: 'Conflict' },
  EMAIL_INVALID: { status: 422, title: 'Validation Failed' },
  EMAIL_SEND_FAILED: { status: 502, title: 'Bad Gateway' },
  EMAIL_HEADER_INVALID: { status: 422, title: 'Validation Failed' },
  EMAIL_DOMAIN_NOT_ALLOWED: { status: 422, title: 'Validation Failed' },
  EMAIL_LIMIT_EXCEEDED: { status: 429, title: 'Too Many Requests' },
  EMAIL_RESEND_TOO_SOON: { status: 429, title: 'Too Many Requests' },

  // ── games (step 6) ─────────────────────────────────────────────────────
  GAMES_DISABLED: { status: 403, title: 'Forbidden' },
  GAME_NOT_FOUND: { status: 404, title: 'Not Found' },
  GAME_DISABLED: { status: 403, title: 'Forbidden' },
  GAME_ROOM_NOT_FOUND: { status: 404, title: 'Not Found' },
  GAME_ROOM_FULL: { status: 409, title: 'Conflict' },
  GAME_ROOM_CLOSED: { status: 409, title: 'Conflict' },
  GAME_SELF_JOIN: { status: 409, title: 'Conflict' },
  GAME_NOT_PLAYER: { status: 403, title: 'Forbidden' },
  GAME_NOT_YOUR_TURN: { status: 409, title: 'Conflict' },
  GAME_ILLEGAL_MOVE: { status: 422, title: 'Validation Failed' },
  GAME_ROOM_LIMIT: { status: 429, title: 'Too Many Requests' },
  GAME_REACTION_INVALID: { status: 422, title: 'Validation Failed' },
  LEADERBOARD_DATE_INVALID: { status: 422, title: 'Validation Failed' },

  // ── analytics (step 6) ─────────────────────────────────────────────────
  ANALYTICS_RANGE_TOO_LARGE: { status: 422, title: 'Validation Failed' },
  ANALYTICS_BUSY: { status: 429, title: 'Too Many Requests' },
  ANALYTICS_EXPORT_TOO_LARGE: { status: 422, title: 'Validation Failed' },

  // ── prize coupons (D-44) ───────────────────────────────────────────────
  COUPON_NOT_FOUND: { status: 404, title: 'Not Found' },
  COUPON_NOT_YOURS: { status: 403, title: 'Forbidden' },
  COUPON_ALREADY_USED: { status: 409, title: 'Conflict' },
  COUPON_EXPIRED: { status: 409, title: 'Conflict' },
  COUPON_MIN_BILL_NOT_MET: { status: 422, title: 'Validation Failed' },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_CODES;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CODES, value);
}

/** Base URI for problem `type` links (RFC 9457). Keep in sync with docs/openapi.yaml. */
export const PROBLEM_TYPE_BASE = 'https://errors.bhojondine.com';

export function problemType(code: ErrorCode): string {
  return `${PROBLEM_TYPE_BASE}/${code.toLowerCase().replace(/_/g, '-')}`;
}
