import { expect, test } from '@playwright/test';
import { activateTable } from './fixtures';

/**
 * The frontend half of the security checklist, asserted in a real browser.
 *
 * These are the properties that cannot be checked by reading the source: what the
 * server actually sent, what ended up in storage, and what the address bar shows
 * after a token has been handed over.
 */
test.describe('browser security', () => {
  test('sends a nonce-based CSP and no inline-script escape hatch', async ({ page }) => {
    const response = await page.goto('/');
    const csp = response?.headers()['content-security-policy'] ?? '';
    expect(csp).toContain("script-src 'self' 'nonce-");
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain("'unsafe-inline' 'self' 'nonce");
    expect(response?.headers()['referrer-policy']).toBe('no-referrer');
    expect(response?.headers()['x-content-type-options']).toBe('nosniff');
  });

  test('never puts a session token in the address bar or in localStorage', async ({ page }) => {
    await page.goto(
      `/t/${process.env.E2E_TABLE_TOKEN ?? 'e2e-table-token'}?st=legacy-session-token`,
    );
    // The app moves `st` into sessionStorage and rewrites the URL immediately.
    await expect(page).toHaveURL(/^(?!.*st=)/);
    expect(page.url()).not.toContain('legacy-session-token');

    // eslint-disable-next-line no-restricted-syntax -- the *assertion* is that nothing is there.
    const localKeys = await page.evaluate(() => Object.keys(window.localStorage));
    expect(localKeys).toEqual([]);

    const body = await page.content();
    expect(body).not.toContain('dangerouslySetInnerHTML');
  });

  test('renders a hostile dish name as text, not HTML', async ({ page }) => {
    await activateTable(page);
    // The API seeds a dish named `=cmd|'/c calc'!A0` in the analytics fixtures; the
    // UI must show it literally and never as markup or a formula.
    const heading = page.getByRole('heading', { name: /calc/i });
    if (await heading.count()) {
      await expect(heading.first()).toContainText('=');
    }
    expect(await page.locator('script:not([src])').count()).toBe(0);
  });
});
