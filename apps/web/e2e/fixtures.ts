import { expect, type Page } from '@playwright/test';

/**
 * Test-fixture helpers.
 *
 * The API seeds a table, a menu and a waiter PIN in the e2e environment; the
 * helpers here only *drive* the product the way a guest and a cook would, so the
 * suite fails when the product breaks rather than when a fixture changes.
 */
export const TABLE_TOKEN = process.env.E2E_TABLE_TOKEN ?? 'e2e-table-token';
export const SEATING_PIN = process.env.E2E_SEATING_PIN ?? '246810';

export async function activateTable(page: Page): Promise<void> {
  await page.goto(`/t/${TABLE_TOKEN}`);
  await expect(page.getByTestId('verified-table')).toContainText('Table');
  await page.getByLabel(/seating pin|সিটিং পিন/i).fill(SEATING_PIN);
  await page.getByRole('button', { name: /start ordering|অর্ডার শুরু করুন/i }).click();
  await expect(page).toHaveURL(/\/menu$/);
}

export async function addDish(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name }).click();
  await page.getByRole('button', { name: /^add$/i }).click();
}

export async function signInStaff(
  page: Page,
  email: string,
  password: string,
  totp: string,
): Promise<void> {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page
    .getByRole('button', { name: /use an authenticator code/i })
    .or(page.getByLabel(/authenticator code/i))
    .first()
    .click()
    .catch(() => undefined);
  const totpField = page.getByLabel(/authenticator code/i);
  if (await totpField.isVisible().catch(() => false)) await totpField.fill(totp);
  await page.getByRole('button', { name: /sign in/i }).click();
}
