import { z } from 'zod';

/**
 * Environment contract. Every variable the API reads is declared here, so a
 * missing or weak setting fails at boot with a list of variable *names* — never
 * their values — instead of surfacing as a 500 in front of a customer.
 */

export type NodeEnv = 'development' | 'test' | 'production';
export type PersistenceDriver = 'prisma' | 'memory';
export type PaymentGatewayKind = 'mock' | 'sslcommerz';

/**
 * The development default that shipped before the gateway became configurable.
 * It is published in git history, so any deployment that still uses it can be
 * forged against: it is refused at boot *and* the mock gateway refuses to be
 * constructed with it (B5).
 */
export const RETIRED_MOCK_SECRET = 'mock-gateway-secret-for-tests';

export interface SslcommerzConfig {
  readonly storeId: string;
  readonly storePassword: string;
  readonly sandbox: boolean;
}

export interface PaymentsConfig {
  readonly gateway: PaymentGatewayKind;
  /** Present only for the mock gateway; never in production. */
  readonly mockSecret: string | null;
  /** Present only when the SSLCommerz adapter is selected. */
  readonly sslcommerz: SslcommerzConfig | null;
  readonly returnBaseUrl: string;
}

export interface MailSmtpConfig {
  readonly host: string;
  readonly port: number;
  /** Implicit TLS (465). False selects STARTTLS, which is required, never optional. */
  readonly secure: boolean;
  readonly user: string;
  readonly password: string;
  readonly fromName: string;
  readonly fromAddress: string;
  readonly replyTo: string | null;
}

export interface MailConfig {
  /** `recording` is the test transport. It is never the default outside a test run. */
  readonly transport: 'smtp' | 'recording';
  /** Present only for the SMTP transport. */
  readonly smtp: MailSmtpConfig | null;
  readonly dailyLimit: number;
  readonly maxAttempts: number;
  readonly resendIntervalSeconds: number;
  readonly sendsPerBill: number;
  readonly sendsPerHour: number;
  /**
   * Domains the e-bill refuses. Throwaway addresses are where a spam run wants the
   * mail to land, and a bill is only useful to somebody who can still read it later.
   */
  readonly blockedDomains: readonly string[];
}

export interface PaymentVelocityConfig {
  readonly windowMinutes: number;
  /** Off-site: every attempt from one address. */
  readonly maxAttempts: number;
  /** Venue: failed attempts per device before that device alone is blocked. */
  readonly venueDeviceFailureLimit: number;
  /** Venue: attempts per table — generous, it bounds one table, not the room. */
  readonly venueTableMaxAttempts: number;
  /** Venue: attempts across the whole room. Crossing it alerts, it never blocks. */
  readonly venueCeilingAttempts: number;
  /** Venue: failed attempts across the room before an admin alert. */
  readonly venueFailureAlert: number;
}

export interface AppConfig {
  readonly nodeEnv: NodeEnv;
  readonly isProduction: boolean;
  readonly port: number;
  readonly persistence: PersistenceDriver;
  readonly databaseUrl: string | null;
  readonly jwtSecret: string;
  readonly mfaEncryptionKey: Buffer;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly mfaChallengeTtlSeconds: number;
  readonly stepUpTtlSeconds: number;
  readonly cookieSecure: boolean;
  readonly cookieSameSite: 'Strict' | 'Lax';
  readonly corsOrigins: readonly string[];
  readonly trustedProxyCidrs: readonly string[];
  readonly trustedProxyHops: number;
  /** Worker → Container identity: the only source of a client address we believe. */
  readonly edgeTrust: {
    readonly mode: 'off' | 'optional' | 'required';
    readonly secret: string | null;
    readonly maxSkewSeconds: number;
  };
  /**
   * Seed for `RestaurantSettings.venueIpRanges`, used only while the stored list is
   * still empty (first boot). The admin UI is authoritative afterwards: the venue
   * network changes with the venue, not with a deploy.
   */
  readonly venueIpRangesSeed: readonly string[];
  readonly logLevel: string;
  readonly hstsEnabled: boolean;
  readonly breachCheckEnabled: boolean;
  readonly argon2: {
    readonly memoryCost: number;
    readonly timeCost: number;
    readonly parallelism: number;
  };
  readonly passwordMinLength: number;
  readonly maxBodyBytes: number;
  readonly totpIssuer: string;
  readonly adminIpAllowlistEnabled: boolean;
  /** ClamAV is required in production; uploads fail closed without it. */
  readonly clamav: { readonly host: string | null; readonly port: number };
  readonly payments: PaymentsConfig;
  readonly paymentVelocity: PaymentVelocityConfig;
  readonly mail: MailConfig;
  /** Where the downloaded settlement reports live, one JSON per provider and day. */
  readonly settlementReportDir: string;
}

export class ConfigValidationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `Refusing to start: invalid or missing configuration.\n  - ${problems.join('\n  - ')}\n` +
        'See .env.example for the expected variables.',
    );
    this.name = 'ConfigValidationError';
  }
}

const PLACEHOLDER_FRAGMENTS = [
  'changeme',
  'change-me',
  'password',
  'secret',
  'example',
  'placeholder',
  'development-only',
  'insecure',
  'qwerty',
  'letmein',
  'admin123',
  'your-',
];

function distinctCharacters(value: string): number {
  return new Set(value).size;
}

/**
 * Secrets do not need a composition policy; they need entropy and to not be the
 * sample value from the README. Reject the obvious shapes early.
 */
export interface SecretRules {
  readonly minLength?: number;
  readonly checkPlaceholders?: boolean;
}

export function inspectSecret(
  name: string,
  value: string | undefined,
  rules: SecretRules = {},
): string[] {
  const minLength = rules.minLength ?? 32;
  if (!value) return [`${name} is required (min ${minLength} characters of random data)`];
  const problems: string[] = [];
  const lower = value.toLowerCase();
  if (value.length < minLength) {
    problems.push(`${name} must be at least ${minLength} characters (got ${value.length})`);
  }
  if (distinctCharacters(value) < 12) {
    problems.push(`${name} looks like a repeated pattern; use a random value`);
  }
  if (rules.checkPlaceholders !== false) {
    for (const fragment of PLACEHOLDER_FRAGMENTS) {
      if (lower.includes(fragment)) {
        problems.push(`${name} contains the placeholder fragment "${fragment}"`);
        break;
      }
    }
  }
  return problems;
}

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

const booleanish = (fallback?: boolean) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return fallback;
      if (['1', 'true', 'yes', 'on'].includes(value.toLowerCase())) return true;
      if (['0', 'false', 'no', 'off'].includes(value.toLowerCase())) return false;
      ctx.addIssue({ code: 'custom', message: 'expected a boolean (true/false)' });
      return z.NEVER;
    });

const intFromEnv = (fallback: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === '') return fallback;
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        ctx.addIssue({ code: 'custom', message: `expected an integer between ${min} and ${max}` });
        return z.NEVER;
      }
      return parsed;
    });

const cidr = /^(?:\d{1,3}\.){3}\d{1,3}\/\d{1,2}$|^[0-9a-fA-F:]+\/\d{1,3}$/;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: intFromEnv(3000, 1, 65535),
  PERSISTENCE: z.enum(['prisma', 'memory']).optional(),
  DATABASE_URL: z.string().optional(),
  JWT_SECRET: z.string().optional(),
  MFA_ENCRYPTION_KEY: z.string().optional(),
  ACCESS_TOKEN_TTL_SECONDS: intFromEnv(600, 60, 3600),
  REFRESH_TOKEN_TTL_DAYS: intFromEnv(7, 1, 30),
  MFA_CHALLENGE_TTL_SECONDS: intFromEnv(300, 60, 900),
  STEP_UP_TTL_SECONDS: intFromEnv(300, 60, 900),
  COOKIE_SECURE: booleanish(undefined),
  COOKIE_SAME_SITE: z.enum(['Strict', 'Lax']).default('Strict'),
  CORS_ORIGINS: csv,
  TRUSTED_PROXY_CIDRS: csv,
  TRUSTED_PROXY_HOPS: intFromEnv(1, 0, 5),
  // Worker → Container identity (ADR D-47). `off` is the compose/VPS path; Cloudflare
  // deployments must run `required`, because the container has no public port.
  EDGE_TRUST_MODE: z.enum(['off', 'optional', 'required']).default('off'),
  EDGE_ASSERTION_SECRET: z.string().optional(),
  EDGE_ASSERTION_MAX_SKEW_SECONDS: intFromEnv(90, 30, 300),
  VENUE_IP_RANGES: csv,
  // Uploads: an antivirus host is mandatory in production, and the two stand-ins
  // are refused there by name rather than by accident.
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: intFromEnv(3310, 1, 65_535),
  UPLOAD_SCANNER: z.enum(['clamav', 'mock-clean', 'mock-infected']).optional(),
  LOG_LEVEL: z.enum(['silent', 'trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  HSTS_ENABLED: booleanish(undefined),
  BREACH_CHECK_ENABLED: booleanish(undefined),
  ARGON2_MEMORY_KIB: intFromEnv(65536, 8192, 1048576),
  ARGON2_TIME_COST: intFromEnv(3, 2, 10),
  ARGON2_PARALLELISM: intFromEnv(1, 1, 8),
  PASSWORD_MIN_LENGTH: intFromEnv(12, 12, 64),
  MAX_REQUEST_BODY_BYTES: intFromEnv(1_048_576, 1024, 10_485_760),
  TOTP_ISSUER: z.string().default('BhojonDine'),
  ADMIN_IP_ALLOWLIST_ENABLED: booleanish(false),
  // Payments. There is deliberately no default gateway: choosing one silently is
  // how a production deployment ends up pointing at a mock.
  PAYMENT_GATEWAY: z.enum(['mock', 'sslcommerz']).optional(),
  MOCK_GATEWAY_SECRET: z.string().optional(),
  SSLCOMMERZ_STORE_ID: z.string().optional(),
  SSLCOMMERZ_STORE_PASSWORD: z.string().optional(),
  SSLCOMMERZ_SANDBOX: booleanish(undefined),
  PAYMENT_VELOCITY_WINDOW_MINUTES: intFromEnv(60, 1, 1440),
  PAYMENT_VELOCITY_MAX_ATTEMPTS: intFromEnv(20, 1, 1000),
  PAYMENT_VENUE_DEVICE_FAILURES: intFromEnv(3, 1, 50),
  PAYMENT_VENUE_TABLE_ATTEMPTS: intFromEnv(60, 1, 10_000),
  PAYMENT_VENUE_CEILING_ATTEMPTS: intFromEnv(500, 10, 100_000),
  PAYMENT_VENUE_FAILURE_ALERT: intFromEnv(20, 1, 10_000),
  PAYMENT_RETURN_BASE_URL: z.string().optional(),
  // Mail. The e-bill goes out from the restaurant's own mailbox over SMTP: no
  // third-party email service sits between the guest and the restaurant.
  MAIL_TRANSPORT: z.enum(['smtp', 'recording']).optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: intFromEnv(587, 1, 65_535),
  SMTP_SECURE: booleanish(undefined),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM_NAME: z.string().optional(),
  MAIL_FROM_ADDRESS: z.string().optional(),
  MAIL_REPLY_TO: z.string().optional(),
  MAIL_DAILY_LIMIT: intFromEnv(200, 1, 10_000),
  MAIL_MAX_ATTEMPTS: intFromEnv(5, 1, 20),
  MAIL_RESEND_INTERVAL_SECONDS: intFromEnv(600, 1, 86_400),
  MAIL_SENDS_PER_BILL: intFromEnv(2, 1, 5),
  MAIL_SENDS_PER_HOUR: intFromEnv(5, 1, 100),
  // Optional: replaces the built-in throwaway-domain list when set.
  MAIL_BLOCKED_DOMAINS: csv,
  // Reconciliation reads a file an admin downloaded from the aggregator's panel.
  SETTLEMENT_REPORT_DIR: z.string().optional(),
});

const MIN_PRODUCTION_ARGON2_MEMORY_KIB = 47_104; // OWASP floor for argon2id (46 MiB)

/**
 * Payment configuration, fail closed.
 *
 * The gateway is never guessed: production must name SSLCommerz and carry live
 * credentials, and the mock (with its HMAC secret) must not be constructible at
 * all. In development and test the mock is allowed only when it is asked for by
 * name *and* given a secret from the environment — the retired default in git
 * history is rejected explicitly, not merely by the placeholder heuristic.
 */
function validatePayments(
  e: {
    PAYMENT_GATEWAY?: PaymentGatewayKind;
    MOCK_GATEWAY_SECRET?: string;
    SSLCOMMERZ_STORE_ID?: string;
    SSLCOMMERZ_STORE_PASSWORD?: string;
    SSLCOMMERZ_SANDBOX?: boolean;
    PAYMENT_RETURN_BASE_URL?: string;
  },
  isProduction: boolean,
  problems: string[],
): PaymentsConfig {
  const gateway = e.PAYMENT_GATEWAY;

  if (!gateway) {
    problems.push(
      'PAYMENT_GATEWAY is required: "sslcommerz" in production, "mock" in development and test',
    );
  }

  if (isProduction) {
    if (gateway && gateway !== 'sslcommerz') {
      problems.push(
        `PAYMENT_GATEWAY=${gateway} cannot be used in production: only "sslcommerz" is accepted`,
      );
    }
    if (e.MOCK_GATEWAY_SECRET) {
      problems.push(
        'MOCK_GATEWAY_SECRET must not be set in production: the mock gateway is not constructible',
      );
    }
    if (!e.SSLCOMMERZ_STORE_ID) {
      problems.push('SSLCOMMERZ_STORE_ID is required in production');
    }
    if (!e.SSLCOMMERZ_STORE_PASSWORD) {
      problems.push('SSLCOMMERZ_STORE_PASSWORD is required in production');
    } else if (e.SSLCOMMERZ_STORE_PASSWORD.length < 16) {
      problems.push('SSLCOMMERZ_STORE_PASSWORD must be at least 16 characters');
    }
    if (e.SSLCOMMERZ_SANDBOX !== false) {
      problems.push('SSLCOMMERZ_SANDBOX must be explicitly false in production');
    }
    if (!e.PAYMENT_RETURN_BASE_URL) {
      problems.push('PAYMENT_RETURN_BASE_URL is required in production (public HTTPS origin)');
    }
  }

  if (!isProduction && e.PAYMENT_RETURN_BASE_URL) {
    if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(e.PAYMENT_RETURN_BASE_URL)) {
      problems.push('PAYMENT_RETURN_BASE_URL must be an http(s) origin');
    }
  }

  if (gateway === 'mock') {
    if (!e.MOCK_GATEWAY_SECRET) {
      problems.push('MOCK_GATEWAY_SECRET is required when PAYMENT_GATEWAY=mock');
    } else if (e.MOCK_GATEWAY_SECRET === RETIRED_MOCK_SECRET) {
      problems.push(
        `MOCK_GATEWAY_SECRET is the retired built-in default; generate a new one (openssl rand -hex 32)`,
      );
    } else {
      problems.push(...inspectSecret('MOCK_GATEWAY_SECRET', e.MOCK_GATEWAY_SECRET));
    }
  }

  if (gateway === 'sslcommerz') {
    if (!e.SSLCOMMERZ_STORE_ID)
      problems.push('SSLCOMMERZ_STORE_ID is required when PAYMENT_GATEWAY=sslcommerz');
    if (!e.SSLCOMMERZ_STORE_PASSWORD) {
      problems.push('SSLCOMMERZ_STORE_PASSWORD is required when PAYMENT_GATEWAY=sslcommerz');
    }
  }

  const sslcommerz =
    gateway === 'sslcommerz'
      ? {
          storeId: e.SSLCOMMERZ_STORE_ID ?? '',
          storePassword: e.SSLCOMMERZ_STORE_PASSWORD ?? '',
          sandbox: e.SSLCOMMERZ_SANDBOX ?? !isProduction,
        }
      : null;

  return {
    gateway: gateway ?? 'mock',
    mockSecret: gateway === 'mock' ? (e.MOCK_GATEWAY_SECRET ?? null) : null,
    sslcommerz,
    returnBaseUrl: e.PAYMENT_RETURN_BASE_URL ?? 'http://localhost:3000',
  };
}

/**
 * Throwaway providers. Not a security boundary — a determined sender uses their own
 * domain — but it stops the e-bill being used to fill a disposable inbox.
 */
const DEFAULT_BLOCKED_MAIL_DOMAINS = [
  'mailinator.com',
  'guerrillamail.com',
  '10minutemail.com',
  'tempmail.com',
  'yopmail.com',
  'trashmail.com',
];

const MAIL_ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{2,63})+$/;

/**
 * Mail configuration, fail closed (D-39).
 *
 * The transport is never guessed. Production must say `smtp` and carry the mailbox
 * credentials; `recording` is a test double and is refused there. Outside production
 * there is still no default: a development machine has to say which transport it
 * wants, which is what keeps the recorder from quietly becoming what ships.
 */
function validateMail(
  e: {
    MAIL_TRANSPORT?: 'smtp' | 'recording';
    SMTP_HOST?: string;
    SMTP_PORT: number;
    SMTP_SECURE?: boolean;
    SMTP_USER?: string;
    SMTP_PASSWORD?: string;
    MAIL_FROM_NAME?: string;
    MAIL_FROM_ADDRESS?: string;
    MAIL_REPLY_TO?: string;
    MAIL_DAILY_LIMIT: number;
    MAIL_MAX_ATTEMPTS: number;
    MAIL_RESEND_INTERVAL_SECONDS: number;
    MAIL_SENDS_PER_BILL: number;
    MAIL_SENDS_PER_HOUR: number;
    MAIL_BLOCKED_DOMAINS: readonly string[];
  },
  isProduction: boolean,
  isTest: boolean,
  problems: string[],
): MailConfig {
  let transport = e.MAIL_TRANSPORT ?? (isTest ? 'recording' : undefined);

  if (!transport) {
    problems.push(
      isProduction
        ? 'MAIL_TRANSPORT is required in production and must be "smtp"'
        : 'MAIL_TRANSPORT must be set explicitly: "smtp" to send, or "recording" for local work',
    );
    transport = 'smtp';
  }

  if (isProduction && transport === 'recording') {
    problems.push('MAIL_TRANSPORT=recording is a test transport and cannot be used in production');
  }

  let smtp: MailSmtpConfig | null = null;
  if (transport === 'smtp') {
    if (!e.SMTP_HOST) problems.push('SMTP_HOST is required when MAIL_TRANSPORT=smtp');
    if (!e.SMTP_USER) problems.push('SMTP_USER is required when MAIL_TRANSPORT=smtp');
    if (!e.SMTP_PASSWORD) {
      problems.push('SMTP_PASSWORD is required when MAIL_TRANSPORT=smtp');
    } else {
      problems.push(...inspectSecret('SMTP_PASSWORD', e.SMTP_PASSWORD, { minLength: 8 }));
    }
    if (e.SMTP_SECURE === undefined) {
      problems.push(
        'SMTP_SECURE must be set: true for implicit TLS on 465, false for STARTTLS on 587',
      );
    }
    if (e.SMTP_SECURE === false && e.SMTP_PORT === 465) {
      problems.push('SMTP_PORT=465 expects SMTP_SECURE=true (implicit TLS)');
    }
    if (e.SMTP_SECURE === true && e.SMTP_PORT === 587) {
      problems.push('SMTP_PORT=587 expects SMTP_SECURE=false (STARTTLS)');
    }
    if (!e.MAIL_FROM_NAME || e.MAIL_FROM_NAME.trim().length === 0) {
      problems.push('MAIL_FROM_NAME is required when MAIL_TRANSPORT=smtp');
    } else if (/[\r\n]/.test(e.MAIL_FROM_NAME)) {
      problems.push('MAIL_FROM_NAME must not contain line breaks');
    }
    if (!e.MAIL_FROM_ADDRESS) {
      problems.push('MAIL_FROM_ADDRESS is required when MAIL_TRANSPORT=smtp');
    } else if (!MAIL_ADDRESS.test(e.MAIL_FROM_ADDRESS)) {
      problems.push('MAIL_FROM_ADDRESS must be a bare email address');
    }
    if (e.MAIL_REPLY_TO && !MAIL_ADDRESS.test(e.MAIL_REPLY_TO)) {
      problems.push('MAIL_REPLY_TO must be a bare email address');
    }

    smtp = {
      host: e.SMTP_HOST ?? '',
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE ?? true,
      user: e.SMTP_USER ?? '',
      password: e.SMTP_PASSWORD ?? '',
      fromName: (e.MAIL_FROM_NAME ?? '').trim(),
      fromAddress: e.MAIL_FROM_ADDRESS ?? '',
      replyTo: e.MAIL_REPLY_TO ?? null,
    };
  }

  return Object.freeze({
    transport,
    smtp,
    dailyLimit: e.MAIL_DAILY_LIMIT,
    maxAttempts: e.MAIL_MAX_ATTEMPTS,
    resendIntervalSeconds: e.MAIL_RESEND_INTERVAL_SECONDS,
    sendsPerBill: e.MAIL_SENDS_PER_BILL,
    sendsPerHour: e.MAIL_SENDS_PER_HOUR,
    blockedDomains: Object.freeze(
      e.MAIL_BLOCKED_DOMAINS.length > 0
        ? [...e.MAIL_BLOCKED_DOMAINS]
        : [...DEFAULT_BLOCKED_MAIL_DOMAINS],
    ),
  });
}

function decodeKey(raw: string, problems: string[]): Buffer {
  const candidates: Buffer[] = [];
  if (/^[0-9a-fA-F]{64}$/.test(raw)) candidates.push(Buffer.from(raw, 'hex'));
  try {
    const b64 = Buffer.from(raw, 'base64');
    if (b64.length > 0) candidates.push(b64);
  } catch {
    /* ignore */
  }
  const key = candidates.find((candidate) => candidate.length === 32);
  if (!key) {
    problems.push(
      'MFA_ENCRYPTION_KEY must be 32 bytes, base64 or hex encoded (openssl rand -base64 32)',
    );
    return Buffer.alloc(32);
  }
  return key;
}

/**
 * Parse and validate the process environment. Pure: the same function is used by
 * `main.ts`, by the tests that assert fail-fast behaviour, and by the seed script.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  const problems: string[] = [];

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const name = issue.path.join('.') || '(env)';
      problems.push(`${name}: ${issue.message}`);
    }
    throw new ConfigValidationError(problems);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';
  const isTest = e.NODE_ENV === 'test';

  const persistence: PersistenceDriver = e.PERSISTENCE ?? (isTest ? 'memory' : 'prisma');
  if (isProduction && persistence === 'memory') {
    problems.push('PERSISTENCE=memory is a test driver and cannot be used in production');
  }
  if (persistence === 'prisma' && !e.DATABASE_URL) {
    problems.push('DATABASE_URL is required when PERSISTENCE=prisma');
  }

  problems.push(...inspectSecret('JWT_SECRET', e.JWT_SECRET));
  // A base64 key is high-entropy by nature; only its shape needs checking.
  problems.push(
    ...inspectSecret('MFA_ENCRYPTION_KEY', e.MFA_ENCRYPTION_KEY, {
      minLength: 32,
      checkPlaceholders: false,
    }),
  );
  if (e.JWT_SECRET && e.MFA_ENCRYPTION_KEY && e.JWT_SECRET === e.MFA_ENCRYPTION_KEY) {
    problems.push('JWT_SECRET and MFA_ENCRYPTION_KEY must be different values');
  }

  const mfaEncryptionKey = e.MFA_ENCRYPTION_KEY
    ? decodeKey(e.MFA_ENCRYPTION_KEY, problems)
    : Buffer.alloc(32);

  if (isProduction && e.ARGON2_MEMORY_KIB < MIN_PRODUCTION_ARGON2_MEMORY_KIB) {
    problems.push(
      `ARGON2_MEMORY_KIB must be at least ${MIN_PRODUCTION_ARGON2_MEMORY_KIB} in production`,
    );
  }
  if (isProduction && e.ARGON2_TIME_COST < 3) {
    problems.push('ARGON2_TIME_COST must be at least 3 in production');
  }

  for (const entry of e.TRUSTED_PROXY_CIDRS) {
    if (!cidr.test(entry)) problems.push(`TRUSTED_PROXY_CIDRS: "${entry}" is not a CIDR block`);
  }

  // ── production hardening ────────────────────────────────────────────────
  // Everything below refuses to boot rather than degrading quietly: a stack that
  // starts with a weakened control looks healthy and is not.
  if (isProduction) {
    if (e.COOKIE_SECURE === false) {
      problems.push(
        'COOKIE_SECURE=false is refused in production (session cookies must be HTTPS-only)',
      );
    }
    if (e.LOG_LEVEL === 'trace' || e.LOG_LEVEL === 'debug') {
      problems.push(
        `LOG_LEVEL=${e.LOG_LEVEL} is refused in production: it logs request bodies and tokens`,
      );
    }
    if (e.TRUSTED_PROXY_CIDRS.length === 0) {
      problems.push(
        'TRUSTED_PROXY_CIDRS is required in production: without it every request looks like the proxy and the venue/off-site split is meaningless',
      );
    }
    if (!e.CLAMAV_HOST) {
      problems.push(
        'CLAMAV_HOST is required in production: menu uploads fail closed without a scanner',
      );
    }
    if (e.UPLOAD_SCANNER && e.UPLOAD_SCANNER !== 'clamav') {
      problems.push(
        `UPLOAD_SCANNER=${e.UPLOAD_SCANNER} is a test stand-in and cannot be used in production`,
      );
    }
    if (e.PAYMENT_RETURN_BASE_URL && !e.PAYMENT_RETURN_BASE_URL.startsWith('https://')) {
      problems.push('PAYMENT_RETURN_BASE_URL must be https in production');
    }
  }
  for (const entry of e.VENUE_IP_RANGES) {
    if (!cidr.test(entry)) problems.push(`VENUE_IP_RANGES: "${entry}" is not a CIDR block`);
  }
  if (isProduction) {
    for (const origin of e.CORS_ORIGINS) {
      if (!origin.startsWith('https://')) {
        problems.push(`CORS_ORIGINS: "${origin}" must be https in production`);
      }
    }
  }

  if (isProduction && e.CORS_ORIGINS.length === 0) {
    problems.push('CORS_ORIGINS must list the web origin(s) in production');
  }
  for (const origin of e.CORS_ORIGINS) {
    if (!/^https?:\/\/[A-Za-z0-9.-]+(?::\d+)?$/.test(origin)) {
      problems.push(`CORS_ORIGINS: "${origin}" is not an http(s) origin`);
    }
  }

  if (e.EDGE_TRUST_MODE !== 'off') {
    const secret = e.EDGE_ASSERTION_SECRET;
    if (!secret || secret.length < 32) {
      problems.push(
        'EDGE_ASSERTION_SECRET must be at least 32 characters when EDGE_TRUST_MODE is set',
      );
    } else if (
      secret === e.JWT_SECRET ||
      (e.MFA_ENCRYPTION_KEY && secret === e.MFA_ENCRYPTION_KEY)
    ) {
      problems.push(
        'EDGE_ASSERTION_SECRET must be a secret of its own, not a reuse of JWT_SECRET or MFA_ENCRYPTION_KEY',
      );
    }
  }

  const cookieSecure = e.COOKIE_SECURE ?? isProduction;

  const payments = validatePayments(e, isProduction, problems);
  const mail = validateMail(e, isProduction, isTest, problems);

  if (problems.length > 0) throw new ConfigValidationError(problems);

  return Object.freeze({
    nodeEnv: e.NODE_ENV,
    isProduction,
    port: e.PORT,
    persistence,
    databaseUrl: e.DATABASE_URL ?? null,
    jwtSecret: e.JWT_SECRET as string,
    mfaEncryptionKey,
    accessTokenTtlSeconds: e.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: e.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60,
    mfaChallengeTtlSeconds: e.MFA_CHALLENGE_TTL_SECONDS,
    stepUpTtlSeconds: e.STEP_UP_TTL_SECONDS,
    cookieSecure,
    cookieSameSite: e.COOKIE_SAME_SITE,
    corsOrigins: Object.freeze([...e.CORS_ORIGINS]),
    trustedProxyCidrs: Object.freeze([...e.TRUSTED_PROXY_CIDRS]),
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    edgeTrust: Object.freeze({
      mode: e.EDGE_TRUST_MODE,
      secret: e.EDGE_ASSERTION_SECRET ?? null,
      maxSkewSeconds: e.EDGE_ASSERTION_MAX_SKEW_SECONDS,
    }),
    venueIpRangesSeed: Object.freeze([...e.VENUE_IP_RANGES]),
    logLevel: e.LOG_LEVEL,
    hstsEnabled: e.HSTS_ENABLED ?? isProduction,
    breachCheckEnabled: e.BREACH_CHECK_ENABLED ?? !isTest,
    argon2: Object.freeze({
      memoryCost: e.ARGON2_MEMORY_KIB,
      timeCost: e.ARGON2_TIME_COST,
      parallelism: e.ARGON2_PARALLELISM,
    }),
    passwordMinLength: e.PASSWORD_MIN_LENGTH,
    maxBodyBytes: e.MAX_REQUEST_BODY_BYTES,
    totpIssuer: e.TOTP_ISSUER,
    adminIpAllowlistEnabled: e.ADMIN_IP_ALLOWLIST_ENABLED ?? false,
    clamav: Object.freeze({ host: e.CLAMAV_HOST ?? null, port: e.CLAMAV_PORT }),
    payments,
    paymentVelocity: Object.freeze({
      windowMinutes: e.PAYMENT_VELOCITY_WINDOW_MINUTES,
      maxAttempts: e.PAYMENT_VELOCITY_MAX_ATTEMPTS,
      venueDeviceFailureLimit: e.PAYMENT_VENUE_DEVICE_FAILURES,
      venueTableMaxAttempts: e.PAYMENT_VENUE_TABLE_ATTEMPTS,
      venueCeilingAttempts: e.PAYMENT_VENUE_CEILING_ATTEMPTS,
      venueFailureAlert: e.PAYMENT_VENUE_FAILURE_ALERT,
    }),
    mail,
    settlementReportDir: e.SETTLEMENT_REPORT_DIR ?? './settlement-reports',
  });
}
