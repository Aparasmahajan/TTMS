import { expect, test } from '@playwright/test';

/**
 * §14.10, the last phase-two clause: "prove the front end runs unchanged against a Prism
 * mock of the spec by pointing API_BASE_URL at it."
 *
 * This is that proof. Run it with `npm run test:mock`; the configuration is
 * `playwright.mock.config.ts`, which stands up Prism over `contracts/openapi.yaml` and a
 * front end whose only difference from a normal run is `API_BASE_URL`.
 *
 * What it can and cannot show. It shows that every screen's data path — the envelope, the
 * field names, the shapes, the enums — agrees with the frozen contract, because the answers
 * come from the contract and from nothing else. It cannot show behaviour: a static mock
 * returns the same example every time, so "create an issue and see it on the board" is not
 * a thing to assert here. That belongs to the real suite against a real implementation, and
 * the day the Java service answers, `e2e/contract.spec.ts` is the file that checks it.
 *
 * The assertions are deliberately about *the front end not caring*. A screen that renders
 * its shell, its chrome and its mock rows without an error state has accepted the contract.
 */

const MOCK_URL = `http://127.0.0.1:${process.env.MOCK_API_PORT ?? 4010}`;

/** Fails the test if the app fell back to its own routes instead of the mock. */
function watchApiCalls(page: import('@playwright/test').Page): { own: string[]; mock: string[] } {
  const own: string[] = [];
  const mock: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith(MOCK_URL)) mock.push(url);
    else if (url.includes('/api/v1/')) own.push(url);
  });
  return { own, mock };
}

test('the browser talks to the mock and not to the application’s own routes', async ({ page }) => {
  const calls = watchApiCalls(page);

  await page.goto('/');
  await expect(page.locator('.topbar')).toBeVisible();

  expect(calls.mock.length, 'calls that went to the Prism mock').toBeGreaterThan(0);
  expect(calls.own, 'calls that went to the app’s own /api/v1').toEqual([]);
});

test('the shell renders from the contract: top bar, sidebar, session', async ({ page }) => {
  await page.goto('/');

  // The shell only renders once /me has answered in the documented shape — an envelope it
  // could not parse would show the error state instead.
  await expect(page.locator('.topbar')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Create issue/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Notifications/ })).toBeVisible();

  // No screen may be sitting in its error or denied state.
  await expect(page.getByText('The session could not be loaded.')).toHaveCount(0);
});

test('the projects screen lists what the contract returns', async ({ page }) => {
  await page.goto('/projects');

  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  // Prism answers `listProjects` with one example project; the screen renders a row for it
  // rather than its empty state.
  await expect(page.getByText('No projects', { exact: false })).toHaveCount(0);
});

test('the issue list accepts the documented page envelope', async ({ page }) => {
  await page.goto('/issues');

  // The header row is drawn from the column configuration and the rows from the answer, so
  // a header with no row beneath it would mean the envelope was read and the items were not.
  await expect(page.locator('.list-header')).toBeVisible();
  await expect(page.locator('.list-grid:not(.list-header)').first()).toBeVisible();

  // `meta.total` and `meta.nextCursor` are part of the contract; the count comes from them.
  await expect(page.getByLabel('Select all')).toBeVisible();
});

test('the login screen posts to the mock and is answered', async ({ page }) => {
  const calls = watchApiCalls(page);
  await page.goto('/login');

  await page.getByLabel('Email').fill('ada.blomqvist@northwind.example');
  await page.getByLabel('Password').fill('password123');

  const answered = page.waitForResponse(
    (response) => response.url() === `${MOCK_URL}/auth/login` && response.status() === 200,
  );
  await page.getByRole('button', { name: /sign in/i }).click();
  await answered;

  // The mock's session example is enough for the client to accept the sign-in and move on.
  expect(calls.own).toEqual([]);
});

test('the mock is generated from the frozen document, not from the app', async ({ request }) => {
  // A sanity check on the harness itself: if this ever answers from the Next.js server, the
  // rest of the file proves nothing.
  const response = await request.get(`${MOCK_URL}/me`);
  expect(response.status()).toBe(200);

  const body = await response.json();
  expect(body).toHaveProperty('data.user.id');
  expect(body).toHaveProperty('data.orgPermissions');
  expect(body).toHaveProperty('data.projects');
});
