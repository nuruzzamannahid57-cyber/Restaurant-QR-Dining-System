/**
 * Test environment. Runs before any module is imported so `loadConfig()` sees a
 * complete, valid environment — the same validation production uses, just with
 * cheap argon2 parameters so the suite is not dominated by key derivation.
 */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

/**
 * The suite runs on the in-memory driver by default. CI sets
 * TEST_PERSISTENCE=prisma to run the adapter suite against a real PostgreSQL 16
 * instance, which is the only way to prove the SQL and the Prisma driver agree
 * (the sandbox has no database). Everything else stays on memory.
 */
process.env.PERSISTENCE = process.env.TEST_PERSISTENCE === 'prisma' ? 'prisma' : 'memory';
process.env.JWT_SECRET = 'test-only-signing-key-0123456789-abcdefghijkl';
process.env.MFA_ENCRYPTION_KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString(
  'base64',
);
process.env.ACCESS_TOKEN_TTL_SECONDS = '600';
process.env.REFRESH_TOKEN_TTL_DAYS = '7';
process.env.MFA_CHALLENGE_TTL_SECONDS = '300';
process.env.STEP_UP_TTL_SECONDS = '300';
process.env.ARGON2_MEMORY_KIB = '8192';
process.env.ARGON2_TIME_COST = '2';
process.env.ARGON2_PARALLELISM = '1';
process.env.BREACH_CHECK_ENABLED = 'false';
process.env.CORS_ORIGINS = 'https://console.test';
// The test harness speaks to the app over the loopback socket and puts the
// "real" client address in X-Forwarded-For, exactly like a reverse proxy does.
process.env.TRUSTED_PROXY_CIDRS = '127.0.0.1/32,10.0.0.5/32';
process.env.TRUSTED_PROXY_HOPS = '1';
process.env.TOTP_ISSUER = 'BhojonDine Test';
