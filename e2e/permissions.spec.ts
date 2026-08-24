import { expect, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD, PROJECTS } from './accounts';

/**
 * The §15 clause: "every mutating control is either hidden or disabled with an
 * explanation". A viewer is the sharpest test of it — they can see everything and change
 * nothing, so every control on screen has to say why.
 */

test.use({ storageState: { cookies: [], origins: [] } });

test.beforeEach(async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill(ACCOUNTS.viewer.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL('/');
});

test('a viewer sees the board and can open an issue', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  await expect(page.getByRole('button', { name: /^OPS-\d+\./ }).first()).toBeVisible();
});

test('every disabled control on the issue screen explains itself', async ({ page }) => {
  await page.goto('/browse/OPS-1');
  await expect(page.getByText('OPS-1').first()).toBeVisible();

  const disabled = page.locator('button[disabled]');
  const count = await disabled.count();
  expect(count, 'a viewer should have disabled controls to look at').toBeGreaterThan(0);

  for (let index = 0; index < count; index++) {
    const control = disabled.nth(index);
    const title = await control.getAttribute('title');
    const label = (await control.textContent())?.trim();
    // Not "disabled and silent": each one names the permission it needs.
    expect(title, `"${label}" is disabled without an explanation`).toBeTruthy();
    expect(title, `"${label}" gives an unhelpful explanation`).toMatch(/Requires /);
  }
});

test('a viewer cannot delete an issue even by asking the API directly', async ({ page }) => {
  // From inside the page, so it carries exactly the session the browser holds — which
  // is what someone opening the console actually has.
  const response = await page.evaluate(async () => {
    const result = await fetch('/api/v1/issues/OPS-1', { method: 'DELETE', credentials: 'same-origin' });
    return { status: result.status, body: await result.json() };
  });

  expect(response.status).toBe(403);
  expect(response.body.error.code).toBe('forbidden');

  // And it is still there.
  await page.goto('/browse/OPS-1');
  await expect(page.getByText('OPS-1').first()).toBeVisible();
});

test('the administration entry is hidden from someone who cannot administer', async ({ page }) => {
  await page.goto('/');
  const sidebar = page.getByRole('navigation', { name: 'Primary' });
  await expect(sidebar.getByRole('link', { name: 'Administration' })).toHaveCount(0);
});

test('an admin screen reached by direct URL refuses rather than half-renders', async ({ page }) => {
  await page.goto('/admin/users');
  await expect(page.getByText(/do not have access|Requires /i).first()).toBeVisible();
});
