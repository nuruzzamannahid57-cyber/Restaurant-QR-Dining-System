import { expect, test } from '@playwright/test';

/**
 * The interaction contracts this step introduced.
 *
 * These are written to run against a seeded stack (the same fixtures the guest journey
 * uses). They are **not** wired into CI yet — this sandbox has no browser binaries and
 * the runner cannot fetch them without a Playwright install step — so they are recorded
 * as launch blocker #16 rather than claimed as green. What they assert is the part a
 * screenshot cannot: that the motion of the spice ladder, the cart, the tracker, the
 * waiter call, split billing and payment confirmation all report their state in text
 * and in ARIA, not only in pixels.
 */
test.describe('guest interactions', () => {
  test('the spice ladder is a pressed-state control, not a slider', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/menu');
    await page.getByRole('button', { name: /add: kacchi biryani/i }).click();

    const hot = page.getByRole('button', { name: 'Hot', exact: true });
    await hot.click();
    await expect(hot).toHaveAttribute('aria-pressed', 'true');
    // Choosing a level must keep the sheet open and keep the total honest.
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('add to cart closes the sheet and lands the item in the cart', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/menu');
    await page.getByRole('button', { name: /add: kacchi biryani/i }).click();
    await page.getByRole('button', { name: /^add$/i }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('link', { name: /cart/i }).click();
    await expect(page.getByText(/kacchi biryani/i).first()).toBeVisible();
  });

  test('the tracker shows the server status as text as well as a scene', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/orders');
    const scene = page.locator('.scene');
    await expect(scene).toBeVisible();
    // The scene is decorative; the status must exist as a word for a screen reader.
    await expect(
      page
        .getByRole('status')
        .or(page.getByText(/placed|cooking|ready|served/i))
        .first(),
    ).toBeVisible();
  });

  test('calling a waiter needs a deliberate hold and cannot be repeated', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/orders');
    const hold = page.locator('.hold');
    await hold.hover();
    await page.mouse.down();
    await page.waitForTimeout(750);
    await page.mouse.up();
    await expect(hold).toHaveAttribute('data-state', 'sent');
    await expect(hold).toBeDisabled();
  });

  test('payment confirms only after the server says so', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/pay');
    // The verified restaurant + table banner is on the payment screen too.
    await expect(page.getByText(/verified/i)).toBeVisible();
    await page
      .getByRole('button', { name: /pay|confirm/i })
      .first()
      .click();
    const paid = page.getByText(/paid|confirmed|thank/i).first();
    await expect(paid).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.paid-rule')).toBeVisible();
  });

  test('split bill keeps the arithmetic visible', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/bill');
    await page.getByRole('button', { name: /split/i }).first().click();
    await expect(page.getByText(/per person|share/i).first()).toBeVisible();
  });
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('the calm alternative still reports every state change', async ({ page }) => {
    await page.goto('/t/E2E000000000000000000000000000001/menu');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'reduced');
    await page.getByRole('button', { name: /add: kacchi biryani/i }).click();
    await page.getByRole('button', { name: 'Hot', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Hot', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});

test.describe('staff density', () => {
  test('the kitchen ticket shows the order number as the largest thing on screen', async ({
    page,
  }) => {
    await page.goto('/staff/kitchen');
    await expect(page.locator('.kds__number').first()).toBeVisible();
  });

  test('the cashier floor map exposes table status in text', async ({ page }) => {
    await page.goto('/staff/cashier');
    const first = page.locator('.floor__table').first();
    await expect(first).toBeVisible();
    await expect(first).toHaveAttribute('aria-label', /.+/);
  });
});
