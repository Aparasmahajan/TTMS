import { expect, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD, TENANTS } from './accounts';

/**
 * Sign-in, the tenant chooser, and the tenant switcher (§6, §8.1).
 *
 * These run without the saved session, because they are about getting one.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test('a wrong password is refused without saying which half was wrong', async ({ page }) => {
  await page.goto('/login');

  await page.getByLabel('Email').fill(ACCOUNTS.admin.email);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();

  // Next's route announcer is also role="alert"; the banner is the one with the message.
  const error = page.locator('.banner-danger');
  await expect(error).toBeVisible();
  // One message for both causes, so the response cannot be used to enumerate accounts.
  await expect(error).toContainText('do not match an active account');
  await expect(page).toHaveURL(/\/login/);
});

test('an email in two organisations is asked which one', async ({ page }) => {
  await page.goto('/login');

  await page.getByLabel('Email').fill(ACCOUNTS.multiTenant.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByText('Choose an organisation')).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(TENANTS.northwind) })).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(TENANTS.cobalt) })).toBeVisible();

  await page.getByRole('button', { name: new RegExp(TENANTS.cobalt) }).click();
  await expect(page).toHaveURL('/');
});

test('switching organisation does not ask for the password again', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ACCOUNTS.multiTenant.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: new RegExp(TENANTS.northwind) }).click();
  await expect(page).toHaveURL('/');

  await page.getByRole('button', { name: /Ada Blomqvist|AB/ }).first().click();
  await page.getByRole('menuitem', { name: new RegExp(TENANTS.cobalt) }).click();

  // Straight back to the app, still signed in — no trip through /login.
  await expect(page).toHaveURL('/');
  await expect(page.getByText(`Now in ${TENANTS.cobalt}`)).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveCount(0);
});

test('an unauthenticated visit lands on the login screen', async ({ page }) => {
  await page.goto('/projects');
  await expect(page).toHaveURL(/\/login/);
});
