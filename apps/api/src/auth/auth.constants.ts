/**
 * Cookie names and auth constants.
 *
 * `__Host-` prefix (B4): the cookie is only accepted over HTTPS, has no Domain
 * attribute and Path=/ — it cannot be set or overwritten by a sibling subdomain.
 * In local development over plain HTTP browsers drop such cookies, so the name
 * falls back to `qrrefresh`; production always uses the `__Host-` form.
 */
export const REFRESH_COOKIE_SECURE = '__Host-qrrefresh';
export const REFRESH_COOKIE_INSECURE = 'qrrefresh';
export const CSRF_COOKIE = 'qrcsrf';
/** The refresh cookie is scoped to the auth routes only — it is never sent to menu/order APIs. */
export const REFRESH_COOKIE_PATH = '/auth';
export const CSRF_HEADER = 'x-csrf-token';
export const STEP_UP_HEADER = 'x-step-up-token';
/** Signed, short-lived tokens we mint ourselves. `typ` prevents cross-use. */
export const TOKEN_TYPE = {
  ACCESS: 'access',
  MFA_CHALLENGE: 'mfa_challenge',
  STEP_UP: 'step_up',
} as const;

export const ACCESS_TOKEN_AUDIENCE = 'qrdining-api';
export const ACCESS_TOKEN_ISSUER = 'qrdining';

/** Five consecutive wrong TOTP codes invalidate a challenge (openapi). */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
/** Recovery codes are 12 base32 characters ≈ 60 bits, argon2id-hashed at rest. */
export const RECOVERY_CODE_COUNT = 10;
export const RECOVERY_CODE_LENGTH = 12;
