import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests for the whole guest journey.
 *
 * Two servers: the API on :3001 with the in-memory driver (seeded by its own
 * fixtures), and the web app on :3000 proxying `/api` to it. The suite is
 * mobile-first on purpose — the guest product *is* a phone screen, so it is tested
 * as one (Pixel 7 emulation, touch, no hover).
 *
 * Not wired into CI yet: the deployment step owns that, together with a seeded
 * database and the gateway sandbox keys (see README "What runs where").
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  /*
   * Visual regression runs at the four widths the product is designed against plus a
   * tablet: 360 (the smallest Android still in use), 390 (iPhone 14/15), 412 (Pixel 7),
   * 768 (iPad mini portrait). Each is a separate project so a failure names the width
   * that broke, and the snapshot directory carries it too.
   *
   * `updateSnapshots: 'missing'` is deliberate: a first run records the baselines and
   * fails loudly, so nobody can merge an unintentionally regenerated suite. A real
   * change is accepted with `npm run test:visual -- --update-snapshots`, which shows up
   * as image diffs in the review.
   */
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Pixel 7'] },
      testIgnore: /visual\.spec\.ts/,
    },
    ...[
      { name: 'visual-360x640', width: 360, height: 640 },
      { name: 'visual-390x844', width: 390, height: 844 },
      { name: 'visual-412x915', width: 412, height: 915 },
      { name: 'visual-tablet', width: 768, height: 1024 },
    ].map(({ name, width, height }) => ({
      name,
      testMatch: /visual\.spec\.ts/,
      use: {
        viewport: { width, height },
        deviceScaleFactor: 2,
        isMobile: width < 768,
        hasTouch: width < 768,
        reducedMotion: 'reduce' as const,
      },
    })),
  ],
  // Baselines are per-project, so a change in one width never rewrites another's.
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{testFilePath}/{arg}{ext}',
  updateSnapshots: 'missing',
  use: {
    baseURL: process.env.WEB_BASE_URL ?? 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    video: 'off',
    screenshot: 'only-on-failure',
    ...devices['Pixel 7'],
    // Deterministic pixels: no caret, no hover state, animations settled.
    actionTimeout: 15_000,
  },
  webServer: process.env.WEB_BASE_URL
    ? undefined
    : [
        {
          command: 'npm run start -w @qrdining/api',
          url: 'http://127.0.0.1:3001/health/live',
          reuseExistingServer: true,
          timeout: 120_000,
          env: {
            PERSISTENCE: 'memory',
            PORT: '3001',
            NODE_ENV: 'test',
            PAYMENT_GATEWAY: 'mock',
            MOCK_GATEWAY_SECRET: '4f8b2c9d1e6a7b30c5d9e2f7a1b4c806d3e7f2a9b5c1d8e4',
            JWT_SECRET: 'e2e-only-jwt-secret-e2e-only-jwt-secret',
            MFA_ENCRYPTION_KEY: 'e2e-only-mfa-key-e2e-only-mfa-key32',
            COOKIE_SECURE: 'false',
          },
        },
        {
          command: 'npm run start',
          url: 'http://127.0.0.1:3000',
          reuseExistingServer: true,
          timeout: 120_000,
          env: { API_ORIGIN: 'http://127.0.0.1:3001' },
        },
      ],
});
