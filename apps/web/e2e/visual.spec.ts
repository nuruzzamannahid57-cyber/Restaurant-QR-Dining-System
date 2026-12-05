import { expect, test, type Page } from '@playwright/test';

/**
 * Visual regression, one screenshot per screen, at four viewport widths.
 *
 * Two rules make these screenshots worth comparing:
 *
 *  1. **Reduced motion is forced** (`reducedMotion: 'reduce'` in each project), because a
 *     scaffold captured mid-animation is a flaky baseline. This suite is about layout,
 *     type, colour and spacing; the animation behaviour is asserted in
 *     `interactions.spec.ts`.
 *  2. **Only the phone shape is captured** — the whole viewport, full page, fonts
 *     awaited. Every screen here is a scrollable page, so a viewport-only crop would
 *     miss exactly the part that breaks.
 *
 * The baselines are not in the repository yet: they can only be produced by a browser,
 * and this environment has none. The first CI run (launch blocker #16) generates them
 * with `updateSnapshots: 'missing'` and fails, which is the intended review gate.
 */

const SCREENS = [
  { name: 'guest-landing', path: '/t/E2E000000000000000000000000000001' },
  { name: 'guest-menu', path: '/t/E2E000000000000000000000000000001/menu' },
  { name: 'guest-cart', path: '/t/E2E000000000000000000000000000001/cart' },
  { name: 'guest-orders', path: '/t/E2E000000000000000000000000000001/orders' },
  { name: 'guest-bill', path: '/t/E2E000000000000000000000000000001/bill' },
  { name: 'guest-pay', path: '/t/E2E000000000000000000000000000001/pay' },
  { name: 'guest-review', path: '/t/E2E000000000000000000000000000001/review' },
  { name: 'guest-games', path: '/t/E2E000000000000000000000000000001/games' },
  { name: 'staff-kitchen', path: '/staff/kitchen' },
  { name: 'staff-waiter', path: '/staff/waiter' },
  { name: 'staff-cashier', path: '/staff/cashier' },
  { name: 'admin', path: '/admin' },
] as const;

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
  // Fonts decide whether the display face is measured — a screenshot taken before
  // they land is a screenshot of Georgia.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.addStyleTag({
    content: '*,*::before,*::after{animation:none!important;transition:none!important}',
  });
}

test.describe('visual regression', () => {
  for (const screen of SCREENS) {
    test(`${screen.name} matches its baseline`, async ({ page }) => {
      const response = await page.goto(screen.path);
      // A 404 or a 500 is a screenshot of the wrong thing; fail loudly instead.
      expect(response?.status(), `${screen.path} should render`).toBeLessThan(400);
      await settle(page);
      await expect(page).toHaveScreenshot(`${screen.name}.png`, {
        fullPage: true,
        animations: 'disabled',
        maxDiffPixelRatio: 0.01,
      });
    });
  }
});
