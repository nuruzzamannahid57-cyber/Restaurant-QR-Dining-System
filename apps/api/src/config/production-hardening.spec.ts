import { ConfigValidationError, loadConfig } from './env.schema';

/**
 * Production boot is a security boundary, not a convenience default.
 *
 * Each case below is a value that used to be accepted and is now refused. The
 * tests assert the *variable name* appears in the error, never the value: a boot
 * failure ends up in a deploy log, and a deploy log is not a place for a secret.
 */
const BASE = {
  NODE_ENV: 'production',
  PERSISTENCE: 'prisma',
  DATABASE_URL: 'postgresql://qrdining_app:pw@db:5432/qrdining?schema=public',
  JWT_SECRET: '2f7c1a9e4b8d3f60a5c2e9b7d4f1a8c3e6b0d9f2a7c4e1b8d5f0a3c6e9b2d7f4',
  MFA_ENCRYPTION_KEY: 'cJ0lYk9mS2xQ4vT6wZ8aB1dE3fG5hI7jK9lM1nO3pQ5=',
  CORS_ORIGINS: 'https://qrdining.example.com',
  TRUSTED_PROXY_CIDRS: '172.28.0.0/24',
  PAYMENT_GATEWAY: 'sslcommerz',
  SSLCOMMERZ_STORE_ID: 'store123',
  SSLCOMMERZ_STORE_PASSWORD: 'Kd83nQz1Wm7Tx5Rv9Yc2Lp4Hs6Jb8Gf0',
  SSLCOMMERZ_SANDBOX: 'false',
  PAYMENT_RETURN_BASE_URL: 'https://qrdining.example.com',
  MAIL_TRANSPORT: 'smtp',
  SMTP_HOST: 'smtp.example.com',
  SMTP_SECURE: 'false',
  SMTP_USER: 'bills@example.com',
  SMTP_PASSWORD: 'Zq72mVb9Lx4Tn6Rc8Kd1Wj3Hs5Gf0Pa2',
  MAIL_FROM_ADDRESS: 'bills@example.com',
  MAIL_FROM_NAME: 'BhojonDine',
  CLAMAV_HOST: 'clamav',
} as const;

function withEnv(patch: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = { ...BASE };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function problemsFor(patch: Record<string, string | undefined>): string[] {
  try {
    loadConfig(withEnv(patch));
  } catch (error) {
    if (error instanceof ConfigValidationError) return [...error.problems];
    throw error;
  }
  return [];
}

describe('production boot hardening', () => {
  it('HARDEN-01 accepts the reference production environment', () => {
    expect(problemsFor({})).toEqual([]);
  });

  it('HARDEN-02 refuses COOKIE_SECURE=false', () => {
    expect(problemsFor({ COOKIE_SECURE: 'false' }).join('\n')).toMatch(/COOKIE_SECURE/);
  });

  it('HARDEN-03 refuses a debug log level', () => {
    const problems = problemsFor({ LOG_LEVEL: 'debug' }).join('\n');
    expect(problems).toMatch(/LOG_LEVEL=debug/);
  });

  it('HARDEN-04 requires a trusted proxy list', () => {
    expect(problemsFor({ TRUSTED_PROXY_CIDRS: undefined }).join('\n')).toMatch(
      /TRUSTED_PROXY_CIDRS is required/,
    );
  });

  it('HARDEN-05 requires ClamAV and refuses the test scanners', () => {
    expect(problemsFor({ CLAMAV_HOST: undefined }).join('\n')).toMatch(/CLAMAV_HOST is required/);
    expect(problemsFor({ UPLOAD_SCANNER: 'mock-clean' }).join('\n')).toMatch(/UPLOAD_SCANNER/);
  });

  it('HARDEN-06 refuses plain-HTTP origins for CORS and payment returns', () => {
    expect(problemsFor({ CORS_ORIGINS: 'http://qrdining.example.com' }).join('\n')).toMatch(
      /must be https/,
    );
    expect(
      problemsFor({ PAYMENT_RETURN_BASE_URL: 'http://qrdining.example.com' }).join('\n'),
    ).toMatch(/PAYMENT_RETURN_BASE_URL must be https/);
  });

  it('HARDEN-07 rejects a weak or placeholder JWT secret', () => {
    expect(problemsFor({ JWT_SECRET: 'short' }).join('\n')).toMatch(/JWT_SECRET/);
    expect(problemsFor({ JWT_SECRET: `${'a'.repeat(40)}secret` }).join('\n')).toMatch(/JWT_SECRET/);
  });

  it('HARDEN-08 refuses the mock gateway and sandbox in production', () => {
    expect(
      problemsFor({ PAYMENT_GATEWAY: 'mock', MOCK_GATEWAY_SECRET: 'x'.repeat(40) }).join('\n'),
    ).toMatch(/PAYMENT_GATEWAY=mock/);
    expect(problemsFor({ SSLCOMMERZ_SANDBOX: 'true' }).join('\n')).toMatch(/SSLCOMMERZ_SANDBOX/);
  });

  it('HARDEN-09 validates the venue CIDR seed and exposes it to the settings boot path', () => {
    const config = loadConfig(withEnv({ VENUE_IP_RANGES: '203.0.113.0/24,198.51.100.7/32' }));
    expect(config.venueIpRangesSeed).toEqual(['203.0.113.0/24', '198.51.100.7/32']);
    expect(problemsFor({ VENUE_IP_RANGES: 'not-a-cidr' }).join('\n')).toMatch(/VENUE_IP_RANGES/);
  });

  it('HARDEN-10 defaults HSTS and secure cookies on in production', () => {
    const config = loadConfig(withEnv({}));
    expect(config.hstsEnabled).toBe(true);
    expect(config.cookieSecure).toBe(true);
    expect(config.clamav).toEqual({ host: 'clamav', port: 3310 });
  });
});
