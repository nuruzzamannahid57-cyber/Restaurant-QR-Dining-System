import { MockGateway } from '../payments/mock.gateway';
import { ConfigValidationError, inspectSecret, loadConfig } from './env.schema';

const STRONG_JWT = 'a-strong-signing-key-0123456789-abcdefghijklmnop';
const STRONG_MFA_KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64');
// A fixture, spelled out rather than random: it must differ from RETIRED_MOCK_SECRET,
// nothing else about it matters, and a 48-hex string here is one secret scanner away from
// a permanent red check.
const STRONG_MOCK_SECRET = 'mock-gateway-fixture-not-a-credential';
const SSLCOMMERZ_CREDENTIALS = {
  SSLCOMMERZ_STORE_ID: 'bhojonlive',
  SSLCOMMERZ_STORE_PASSWORD: 'live-store-password-9d2f',
};

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    JWT_SECRET: STRONG_JWT,
    MFA_ENCRYPTION_KEY: STRONG_MFA_KEY,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
    PAYMENT_GATEWAY: 'mock',
    MOCK_GATEWAY_SECRET: STRONG_MOCK_SECRET,
    // Development has no mail default either; the recorder is asked for by name.
    MAIL_TRANSPORT: 'recording',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

function problemsFor(overrides: Record<string, string | undefined>): string[] {
  try {
    loadConfig(env(overrides));
  } catch (error) {
    if (error instanceof ConfigValidationError) return [...error.problems];
    throw error;
  }
  return [];
}

const SMTP_CONFIG = {
  MAIL_TRANSPORT: 'smtp',
  SMTP_HOST: 'smtp.bhojondine.com',
  SMTP_PORT: '587',
  SMTP_SECURE: 'false',
  SMTP_USER: 'bills@bhojondine.com',
  SMTP_PASSWORD: 'a7f3c91e5b2d8046',
  MAIL_FROM_NAME: 'BhojonDine',
  MAIL_FROM_ADDRESS: 'bills@bhojondine.com',
};

function productionEnv(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return env({
    ...SMTP_CONFIG,
    NODE_ENV: 'production',
    CORS_ORIGINS: 'https://app.bhojondine.com',
    PAYMENT_RETURN_BASE_URL: 'https://api.bhojondine.com',
    MOCK_GATEWAY_SECRET: undefined,
    PAYMENT_GATEWAY: 'sslcommerz',
    SSLCOMMERZ_SANDBOX: 'false',
    // Production refuses to boot without a scanner host and a trusted-proxy list
    // (HARDEN-04/05); both are part of a complete production environment.
    CLAMAV_HOST: 'clamav',
    TRUSTED_PROXY_CIDRS: '172.28.0.0/24',
    ...SSLCOMMERZ_CREDENTIALS,
    ...overrides,
  });
}

function problemsOf(config: NodeJS.ProcessEnv): string[] {
  try {
    loadConfig(config);
  } catch (error) {
    if (error instanceof ConfigValidationError) return [...error.problems];
    throw error;
  }
  return [];
}

describe('payment gateway configuration fails closed (B5)', () => {
  it('accepts a production SSLCommerz deployment', () => {
    const config = loadConfig(productionEnv());
    expect(config.payments.gateway).toBe('sslcommerz');
    expect(config.payments.sslcommerz?.sandbox).toBe(false);
    expect(config.payments.mockSecret).toBeNull();
  });

  it('refuses to boot in production without PAYMENT_GATEWAY', () => {
    expect(problemsOf(productionEnv({ PAYMENT_GATEWAY: undefined })).join('\n')).toContain(
      'PAYMENT_GATEWAY is required',
    );
  });

  it('refuses a typo in PAYMENT_GATEWAY rather than falling back to a default', () => {
    const problems = problemsOf(productionEnv({ PAYMENT_GATEWAY: 'sslcomerz' })).join('\n');
    expect(problems).toContain('PAYMENT_GATEWAY');
  });

  it('refuses the mock gateway in production, and its secret', () => {
    expect(problemsOf(productionEnv({ PAYMENT_GATEWAY: 'mock' })).join('\n')).toContain(
      'cannot be used in production',
    );
    expect(
      problemsOf(productionEnv({ MOCK_GATEWAY_SECRET: STRONG_MOCK_SECRET })).join('\n'),
    ).toContain('must not be set in production');
  });

  it('refuses production SSLCommerz without credentials or with sandbox left on', () => {
    const missing = problemsOf(
      productionEnv({ SSLCOMMERZ_STORE_ID: undefined, SSLCOMMERZ_STORE_PASSWORD: undefined }),
    ).join('\n');
    expect(missing).toContain('SSLCOMMERZ_STORE_ID is required');
    expect(missing).toContain('SSLCOMMERZ_STORE_PASSWORD is required');
    expect(problemsOf(productionEnv({ SSLCOMMERZ_SANDBOX: undefined })).join('\n')).toContain(
      'SSLCOMMERZ_SANDBOX must be explicitly false',
    );
  });

  it('requires a secret of its own for the dev/test mock, and rejects the retired default', () => {
    expect(problemsOf(env({ MOCK_GATEWAY_SECRET: undefined })).join('\n')).toContain(
      'MOCK_GATEWAY_SECRET is required',
    );
    expect(
      problemsOf(env({ MOCK_GATEWAY_SECRET: 'mock-gateway-secret-for-tests' })).join('\n'),
    ).toContain('retired built-in default');
  });

  it('the mock gateway refuses construction in production or with the retired secret', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => new MockGateway(STRONG_MOCK_SECRET, 'http://localhost:3000')).toThrow(
        'cannot be constructed in production',
      );
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(() => new MockGateway(STRONG_MOCK_SECRET, 'http://localhost:3000')).not.toThrow();
    expect(() => new MockGateway('', 'http://localhost:3000')).toThrow('requires a secret');
    expect(() => new MockGateway('mock-gateway-secret-for-tests', 'http://localhost:3000')).toThrow(
      'retired default',
    );
  });
});

describe('environment validation (fail fast, never echo values)', () => {
  it('accepts a complete environment and applies documented defaults', () => {
    const config = loadConfig(env());
    expect(config.port).toBe(3000);
    expect(config.accessTokenTtlSeconds).toBe(600);
    expect(config.refreshTokenTtlSeconds).toBe(7 * 24 * 60 * 60);
    expect(config.cookieSameSite).toBe('Strict');
    expect(config.persistence).toBe('prisma');
    expect(config.passwordMinLength).toBe(12);
    expect(config.trustedProxyCidrs).toEqual([]);
    expect(config.breachCheckEnabled).toBe(true);
  });

  it('defaults to the in-memory driver under NODE_ENV=test', () => {
    const config = loadConfig(env({ NODE_ENV: 'test', DATABASE_URL: undefined }));
    expect(config.persistence).toBe('memory');
  });

  it('refuses to start with a missing JWT secret', () => {
    expect(problemsFor({ JWT_SECRET: undefined }).join('\n')).toContain('JWT_SECRET is required');
  });

  it('refuses short, low-entropy and placeholder secrets', () => {
    expect(problemsFor({ JWT_SECRET: 'short-key' }).join('\n')).toContain('at least 32 characters');
    expect(problemsFor({ JWT_SECRET: 'a'.repeat(40) }).join('\n')).toContain('repeated pattern');
    expect(
      problemsFor({ JWT_SECRET: 'please-change-me-0123456789-abcdefghijkl' }).join('\n'),
    ).toContain('placeholder');
  });

  it('refuses a missing or malformed MFA encryption key', () => {
    expect(problemsFor({ MFA_ENCRYPTION_KEY: undefined }).join('\n')).toContain(
      'MFA_ENCRYPTION_KEY',
    );
    expect(problemsFor({ MFA_ENCRYPTION_KEY: 'not-a-32-byte-key' }).join('\n')).toContain(
      'must be 32 bytes',
    );
  });

  it('refuses reusing one secret for two purposes', () => {
    expect(problemsFor({ MFA_ENCRYPTION_KEY: STRONG_JWT }).join('\n')).toContain(
      'must be different',
    );
  });

  it('refuses the memory driver in production', () => {
    expect(problemsFor({ NODE_ENV: 'production', PERSISTENCE: 'memory' }).join('\n')).toContain(
      'cannot be used in production',
    );
  });

  it('requires a database URL for the prisma driver', () => {
    expect(problemsFor({ DATABASE_URL: undefined }).join('\n')).toContain(
      'DATABASE_URL is required',
    );
  });

  it('refuses weak argon2 parameters in production', () => {
    const problems = problemsFor({ NODE_ENV: 'production', ARGON2_MEMORY_KIB: '8192' }).join('\n');
    expect(problems).toContain('ARGON2_MEMORY_KIB must be at least 47104');
  });

  it('requires CORS origins in production', () => {
    expect(problemsFor({ NODE_ENV: 'production' }).join('\n')).toContain('CORS_ORIGINS must list');
  });

  it('rejects a non-CIDR trusted proxy entry', () => {
    expect(problemsFor({ TRUSTED_PROXY_CIDRS: '10.0.0.5' }).join('\n')).toContain(
      'is not a CIDR block',
    );
  });

  it('rejects out-of-range integers instead of silently clamping', () => {
    expect(problemsFor({ PORT: '99999' }).join('\n')).toContain('PORT');
    expect(problemsFor({ ACCESS_TOKEN_TTL_SECONDS: '5' }).join('\n')).toContain(
      'ACCESS_TOKEN_TTL_SECONDS',
    );
  });

  it('reports schema failures and never prints a value', () => {
    const problems = problemsFor({ JWT_SECRET: 'weak-value-here', PORT: '0' });
    expect(problems.join('\n')).toContain('PORT');
    expect(problems.join('\n')).not.toContain('weak-value-here');
  });

  it('reports several weak secrets at once rather than stopping at the first', () => {
    const problems = problemsFor({ JWT_SECRET: 'too-short', MFA_ENCRYPTION_KEY: 'also-bad' });
    expect(problems.join('\n')).toContain('JWT_SECRET');
    expect(problems.join('\n')).toContain('MFA_ENCRYPTION_KEY');
  });

  it('inspects a secret without leaking it in the message', () => {
    const problems = inspectSecret('API_KEY', 'hunter2');
    expect(problems.join(' ')).not.toContain('hunter2');
  });
});

describe('mail configuration fails closed (D-39)', () => {
  it('accepts a production SMTP mailbox', () => {
    const config = loadConfig(productionEnv());
    expect(config.mail.transport).toBe('smtp');
    expect(config.mail.smtp).toMatchObject({
      host: 'smtp.bhojondine.com',
      port: 587,
      secure: false,
      fromAddress: 'bills@bhojondine.com',
    });
    expect(config.mail.smtp?.replyTo).toBeNull();
  });

  it('refuses to boot in production without mailbox configuration', () => {
    const problems = problemsOf(
      productionEnv({
        MAIL_TRANSPORT: undefined,
        SMTP_HOST: undefined,
        SMTP_USER: undefined,
        SMTP_PASSWORD: undefined,
        SMTP_SECURE: undefined,
        MAIL_FROM_NAME: undefined,
        MAIL_FROM_ADDRESS: undefined,
      }),
    );
    expect(problems.join('\n')).toContain('MAIL_TRANSPORT is required in production');
  });

  it('refuses the recording transport in production', () => {
    const problems = problemsOf(productionEnv({ MAIL_TRANSPORT: 'recording' }));
    expect(problems.join('\n')).toContain('MAIL_TRANSPORT=recording is a test transport');
  });

  it('refuses an SMTP transport that is missing its identity or TLS choice', () => {
    const problems = problemsOf(
      productionEnv({
        SMTP_PASSWORD: undefined,
        MAIL_FROM_ADDRESS: undefined,
        SMTP_SECURE: undefined,
      }),
    ).join('\n');
    expect(problems).toContain('SMTP_PASSWORD is required');
    expect(problems).toContain('MAIL_FROM_ADDRESS is required');
    expect(problems).toContain('SMTP_SECURE must be set');
  });

  it('refuses a port and TLS mode that contradict each other', () => {
    const problems = problemsOf(productionEnv({ SMTP_PORT: '465', SMTP_SECURE: 'false' })).join(
      '\n',
    );
    expect(problems).toContain('SMTP_PORT=465 expects SMTP_SECURE=true');
  });

  it('defaults to the recorder in tests and never outside them', () => {
    const testConfig = loadConfig(env({ NODE_ENV: 'test', MAIL_TRANSPORT: undefined }));
    expect(testConfig.mail.transport).toBe('recording');
    expect(testConfig.mail.smtp).toBeNull();

    // Development has no default: a developer must say which transport they want.
    const development = problemsOf(env({ MAIL_TRANSPORT: undefined })).join('\n');
    expect(development).toContain('MAIL_TRANSPORT must be set explicitly');
  });

  it('rejects a header-shaped display name and a bare-address reply-to', () => {
    const problems = problemsOf(
      productionEnv({
        MAIL_FROM_NAME: 'BhojonDine\r\nBcc: attacker@example.com',
        MAIL_REPLY_TO: 'not an address',
      }),
    ).join('\n');
    expect(problems).toContain('MAIL_FROM_NAME must not contain line breaks');
    expect(problems).toContain('MAIL_REPLY_TO must be a bare email address');
  });
});

describe('the edge assertion secret is a secret of its own (ADR D-47)', () => {
  const SECRET = 'edge-secret-edge-secret-edge-secret-32';

  it('is not needed when no edge is signing (the compose path)', () => {
    const config = loadConfig(productionEnv());
    expect(config.edgeTrust).toEqual({ mode: 'off', secret: null, maxSkewSeconds: 90 });
  });

  it('accepts a Cloudflare deployment that runs in required mode', () => {
    const config = loadConfig(
      productionEnv({ EDGE_TRUST_MODE: 'required', EDGE_ASSERTION_SECRET: SECRET }),
    );
    expect(config.edgeTrust.mode).toBe('required');
    expect(config.edgeTrust.secret).toBe(SECRET);
  });

  it('refuses a mode without a secret, because the container would accept nothing', () => {
    const problems = problemsOf(productionEnv({ EDGE_TRUST_MODE: 'required' }));
    expect(problems.join('\n')).toMatch(/EDGE_ASSERTION_SECRET must be at least 32/);
  });

  it('refuses a short secret', () => {
    const problems = problemsOf(
      productionEnv({ EDGE_TRUST_MODE: 'optional', EDGE_ASSERTION_SECRET: 'too-short' }),
    );
    expect(problems.join('\n')).toMatch(/EDGE_ASSERTION_SECRET must be at least 32/);
  });

  it('refuses reusing the JWT signing key', () => {
    const problems = problemsOf(
      productionEnv({ EDGE_TRUST_MODE: 'required', EDGE_ASSERTION_SECRET: STRONG_JWT }),
    );
    expect(problems.join('\n')).toMatch(/must be a secret of its own/);
  });

  it('refuses reusing the MFA encryption key', () => {
    const problems = problemsOf(
      productionEnv({ EDGE_TRUST_MODE: 'required', EDGE_ASSERTION_SECRET: STRONG_MFA_KEY }),
    );
    expect(problems.join('\n')).toMatch(/must be a secret of its own/);
  });
});
