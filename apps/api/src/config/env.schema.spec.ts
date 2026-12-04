import { ConfigValidationError, inspectSecret, loadConfig } from './env.schema';

const STRONG_JWT = 'a-strong-signing-key-0123456789-abcdefghijklmnop';
const STRONG_MFA_KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64');

function env(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'development',
    JWT_SECRET: STRONG_JWT,
    MFA_ENCRYPTION_KEY: STRONG_MFA_KEY,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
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
