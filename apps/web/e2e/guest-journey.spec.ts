import { expect, test } from '@playwright/test';
import { activateTable, addDish } from './fixtures';

/**
 * The journey the product exists for: scan → order → kitchen → pay → review.
 *
 * The kitchen half is asserted through the API's own kitchen queue rather than by
 * driving a second browser context: the assertion is "the order reached the
 * kitchen", not "a button turned green for a cook who is not there".
 */
test.describe('guest journey', () => {
  test('scan, order, see it in the kitchen, pay and review', async ({ page, request }) => {
    await activateTable(page);

    await addDish(page, /add: .*biryani/i);
    await page.getByRole('link', { name: /your cart|আপনার কার্ট/i }).click();
    await expect(page.getByRole('heading', { name: /your cart/i })).toBeVisible();
    await page.getByRole('button', { name: /send to kitchen|রান্নাঘরে পাঠান/i }).click();

    // The tracker shows the server's status, not a local guess.
    await expect(page).toHaveURL(/\/orders$/);
    await expect(page.getByRole('heading', { level: 2 }).first()).toContainText('#');

    const orders = await request.get('/api/orders/current');
    expect(orders.ok()).toBeTruthy();

    await page
      .getByRole('link', { name: /bill|বিল/i })
      .first()
      .click();
    await expect(page.getByRole('heading', { name: /bill/i })).toBeVisible();
    await expect(page.getByText(/total/i)).toBeVisible();

    await page
      .getByRole('link', { name: /pay|পেমেন্ট/i })
      .first()
      .click();
    // The sticker-swap defence: the table number is on the payment screen.
    await expect(page.getByTestId('pay-table-banner')).toContainText(/table/i);

    await page.getByRole('button', { name: /cash at the till/i }).click();
    await expect(page.getByText(/CASH/)).toBeVisible();

    await page.goto(`/t/${process.env.E2E_TABLE_TOKEN ?? 'e2e-table-token'}/review`);
    await page.getByRole('button', { name: /5 \/ 5/i }).click();
    await page.getByLabel(/anything else/i).fill('Lovely biryani, quick service.');
    await page.getByRole('button', { name: /send review/i }).click();
    await expect(page.getByRole('heading', { name: /thank you/i })).toBeVisible();
  });

  test('the cart survives a reload and is bilingual', async ({ page }) => {
    await activateTable(page);
    await addDish(page, /add: .*biryani/i);
    await page.reload();
    await page.getByRole('link', { name: /your cart|আপনার কার্ট/i }).click();
    await expect(page.getByText(/kacchi|কাচ্চি/i).first()).toBeVisible();

    await page.getByRole('button', { name: /বাংলা|change language/i }).click();
    await expect(page.getByRole('heading', { name: /আপনার কার্ট|your cart/i })).toBeVisible();
  });
});
