import path from 'node:path';
import { expect, test as setup } from '@playwright/test';
import { ACCOUNTS, PASSWORD } from './accounts';

const ADMIN_STATE = path.join(__dirname, '.auth/admin.json');

/**
 * Signs in once and saves the session for every other spec.
 *
 * This is also the sign-in happy path, so it is a real assertion rather than plumbing:
 * if login breaks, the whole suite fails here with an obvious message instead of
 * fourteen specs failing at a redirect.
 */
setup('sign in as an org admin', async ({ page }) => {
  await page.goto('/login');

  await page.getByLabel('Email').fill(ACCOUNTS.admin.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  // The landing screen, not the login screen: the session is real.
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('link', { name: 'TTMS' })).toBeVisible();

  await page.context().storageState({ path: ADMIN_STATE });
});
