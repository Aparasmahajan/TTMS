import { expect, test, type Page } from '@playwright/test';
import { PROJECTS } from './accounts';

/**
 * The issue screen (§8.5, §8.7): create, edit, transition, comment, and step through the
 * result set that opened it.
 */

/**
 * The create button in the chrome.
 *
 * Scoped to the top bar on purpose: the board also renders an inline "Create" at the foot of
 * every column, so a page-wide `getByRole('button', { name: 'Create' })` matches six things on
 * a five-column board. Unscoped, these tests passed or failed on whether the columns had
 * finished rendering before the click — a race, and one that read as a product bug when it
 * finally lost.
 */
function chromeCreate(page: Page) {
  return page.locator('.topbar').getByRole('button', { name: 'Create' });
}

test('creating an issue from anywhere lands on it', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);

  await chromeCreate(page).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const summary = `End-to-end issue ${Date.now()}`;
  await dialog.getByLabel(/summary/i).fill(summary);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(page).toHaveURL(/\/browse\/OPS-\d+/);
  await expect(page.getByText(summary)).toBeVisible();
});

test('the create modal refuses an empty summary rather than posting it', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);

  await chromeCreate(page).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(dialog.getByText('A summary is required.')).toBeVisible();
  await expect(dialog).toBeVisible();
});

test('editing the summary in place saves it', async ({ page }) => {
  await page.goto('/browse/OPS-2');

  const summary = page.getByLabel('Summary');
  const next = `Edited in place ${Date.now()}`;
  await summary.click();
  await summary.fill(next);
  await summary.blur();

  await page.reload();
  await expect(page.getByLabel('Summary')).toHaveValue(next);
});

test('a comment appears in the activity feed', async ({ page }) => {
  await page.goto('/browse/OPS-3');

  const body = `A comment from the suite ${Date.now()}`;
  await page.getByPlaceholder(/comment/i).fill(body);
  await page.getByRole('button', { name: /Comment|Add comment|Save/ }).first().click();

  await expect(page.getByText(body)).toBeVisible();
});

test('a transition moves the issue and is offered by the workflow, not a fixed list', async ({ page }) => {
  await page.goto('/browse/OPS-4');

  // The status control is whatever this project's workflow calls the current status,
  // so it is located by its place in the rail rather than by name.
  const status = page.locator('.rail-row', { hasText: 'Status' }).getByRole('button').first();
  const from = (await status.textContent())!.trim();
  await status.click();

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const target = menu.getByRole('menuitem').first();
  await target.click();

  await page.reload();
  const now = page.locator('.rail-row', { hasText: 'Status' }).getByRole('button').first();
  await expect(now).toBeVisible();
  expect((await now.textContent())!.trim()).not.toBe(from);
});

test('previous and next step through the list that opened the issue, and survive a refresh', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/list`);

  const rows = page.getByRole('link', { name: /^OPS-\d+$/ });
  await expect(rows.first()).toBeVisible();
  await rows.first().click();

  // Opened from a list, the screen renders in a dialog over the list it came from — one
  // copy, not two. That count is the §1.8 regression check and it is asserted throughout.
  const position = page.getByLabel('Position in the list this issue was opened from');
  await expect(position).toHaveCount(1);
  await expect(position).toBeVisible();
  await expect(position).toContainText('1 of');

  await page.getByRole('button', { name: /^Next issue/ }).click();
  await expect(position).toContainText('2 of');

  // The position is in the URL, so it is still there after a reload.
  const url = page.url();
  await page.reload();
  expect(page.url()).toBe(url);
  await expect(position).toContainText('2 of');

  await page.getByRole('button', { name: /^Previous issue/ }).click();
  await expect(position).toContainText('1 of');
});

test('stepping to another issue leaves exactly one issue screen mounted (§1.8)', async ({ page }) => {
  // The reload is the point. It lands on the canonical route, so the `children` slot is
  // now an issue screen too — and the next soft navigation is intercepted into the modal
  // slot without re-rendering `children`. Before the guard in `lib/client/browse-route.ts`
  // that left the previous issue mounted underneath the new one: two fetches, two sets of
  // keyboard bindings, and a keystroke that fired twice.
  await page.goto(`/projects/${PROJECTS.agile}/list`);
  const rows = page.getByRole('link', { name: /^OPS-\d+$/ });
  await expect(rows.first()).toBeVisible();
  await rows.first().click();
  await expect(page.getByLabel('Position in the list this issue was opened from')).toHaveCount(1);

  await page.reload();
  await expect(page.getByLabel('Summary')).toHaveCount(1);

  const requested: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (/^\/api\/v1\/issues\/[^/]+$/.test(pathname)) requested.push(pathname);
  });

  await page.getByRole('button', { name: /^Next issue/ }).click();
  await expect(page).toHaveURL(/\/browse\/OPS-\d+/);
  await expect(page.getByLabel('Position in the list this issue was opened from')).toContainText('2 of');

  // One screen, and one fetch for it.
  await expect(page.getByLabel('Summary')).toHaveCount(1);
  await expect(page.getByLabel('Position in the list this issue was opened from')).toHaveCount(1);
  const key = new URL(page.url()).pathname.split('/').pop()!;
  expect(requested.filter((path) => path.endsWith(`/${key}`))).toHaveLength(1);
});

test('the backlog is a result set too, so previous and next work from there', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/backlog`);

  const rows = page.getByRole('link', { name: /^OPS-\d+$/ });
  await expect(rows.first()).toBeVisible();
  await rows.first().click();

  // The order is every sprint section in turn and then the backlog, which is how the
  // screen stacks them — so the first row really is the first of the set.
  const position = page.getByLabel('Position in the list this issue was opened from');
  await expect(position).toHaveCount(1);
  await expect(position).toContainText('1 of');

  await page.getByRole('button', { name: /^Next issue/ }).click();
  await expect(position).toContainText('2 of');
});

test('deleting an issue closes the view', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  await chromeCreate(page).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(/summary/i).fill(`Doomed ${Date.now()}`);
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page).toHaveURL(/\/browse\/OPS-\d+/);

  page.once('dialog', (confirmation) => void confirmation.accept());
  await page.getByRole('button', { name: 'Delete' }).first().click();

  await expect(page).not.toHaveURL(/\/browse\//);
});
