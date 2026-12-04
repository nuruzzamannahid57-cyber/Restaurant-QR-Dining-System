/**
 * Log scrubbing. Two jobs:
 *  1. Never let a credential (bearer token, JWT, session cookie, password field)
 *     reach a log sink — logs are shipped, copied into tickets and read by more
 *     people than the database is.
 *  2. Reduce card-number-shaped digits to the last four, which is the only part
 *     anyone is allowed to see (PCI SAQ A still forbids storing a PAN; a log line
 *     is storage).
 *
 * The scrubber is deliberately boring and total: it runs on every string that
 * leaves the process through the logger.
 */

const REDACTED = '[redacted]';

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_PATTERN = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_ASSIGNMENT_PATTERN =
  /\b([A-Za-z0-9]*(?:password|passwd|pwd)|secret|token|api[_-]?key|authorization|totp|otp|code|pin)\b(["']?\s*[:=]\s*)(["']?)([^\s,"'&}]{3,})\3/gi;
/**
 * Environment-style secret names. `\bpassword\b` above cannot match
 * `SMTP_PASSWORD=` because `_` is a word character, and that is exactly the shape a
 * configuration dump or a startup error takes. Upper-case names only, so ordinary
 * prose is untouched.
 */
const ENV_SECRET_PATTERN =
  /\b([A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY))\b(\s*[=:]\s*)(["']?)([^\s,"'&}]{3,})\3/g;
const COOKIE_PATTERN = /\b(__Host-[A-Za-z0-9_-]+|qrsess|qrrefresh|csrf)=([^;,\s]+)/g;
const PAN_PATTERN = /\b(?:\d[ -]?){12,18}\d\b/g;
const EMAIL_PATTERN = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;
const PHONE_BD_PATTERN = /\b(?:\+?880|0)1[3-9]\d{8}\b/g;

function maskPan(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13) return raw;
  return `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
}

export function scrubString(input: string): string {
  let value = input;
  value = value.replace(BEARER_PATTERN, (_match, scheme: string) => `${scheme} ${REDACTED}`);
  value = value.replace(JWT_PATTERN, REDACTED);
  value = value.replace(COOKIE_PATTERN, (_match, name: string) => `${name}=${REDACTED}`);
  value = value.replace(SECRET_ASSIGNMENT_PATTERN, (_m, key: string, sep: string) => {
    return `${key}${sep}${REDACTED}`;
  });
  value = value.replace(ENV_SECRET_PATTERN, (_m, key: string, sep: string) => {
    return `${key}${sep}${REDACTED}`;
  });
  value = value.replace(
    EMAIL_PATTERN,
    (_m, first: string, domain: string) => `${first}***@${domain}`,
  );
  value = value.replace(PHONE_BD_PATTERN, (match) => `***${match.slice(-4)}`);
  value = value.replace(PAN_PATTERN, (match) => maskPan(match));
  return value;
}

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'newpassword',
  'currentpassword',
  'totp',
  'otp',
  'code',
  'recoverycode',
  'mfasecretencrypted',
  'secret',
  'access_token',
  'accesstoken',
  'refreshtoken',
  'refreshtokenhash',
  'token',
  'authorization',
  'cookie',
  'set-cookie',
  'csrf',
  'jwtsecret',
  'mfaencryptionkey',
  'databaseurl',
  // Mail credentials. The SMTP password is the one secret this application holds
  // that belongs to somebody else's server, and it must never reach a log line.
  'smtppassword',
  'smtppass',
  'mailpassword',
]);

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(key.toLowerCase());
}

/**
 * Recursively scrub a value for logging: sensitive keys are replaced wholesale,
 * strings are pattern-scrubbed, depth and breadth are bounded so a hostile
 * payload cannot turn a log line into a disk fill.
 */
export function scrubValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (depth > 6) return '[depth-limit]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubString(value).slice(0, 2000);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return { name: value.name, message: scrubString(value.message).slice(0, 500) };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((entry) => scrubValue(entry, depth + 1, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value as object)) return '[circular]';
    seen.add(value as object);
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 50);
    for (const [key, entry] of entries) {
      out[key] = isSensitiveKey(key) ? REDACTED : scrubValue(entry, depth + 1, seen);
    }
    return out;
  }
  return '[unserialisable]';
}
