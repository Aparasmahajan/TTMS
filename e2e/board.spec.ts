import { expect, test, type Page } from '@playwright/test';
import { PROJECTS } from './accounts';

/**
 * The board (§8.3) — the happy path, plus the two things about it that are easy to break
 * and hard to notice: the keyboard layer and the agile gate.
 *
 * Nothing here hard-codes a status name. Every project in the seed has its own workflow
 * (OPS runs Backlog → Ready → …), and a test that assumed "Open / In Progress / Done"
 * would be asserting the seeder rather than the board.
 */

const CARD = /^[A-Z]+-\d+\./;

/** Waits for the board to have actually loaded, not just for the toolbar to paint. */
async function cards(page: Page) {
  const located = page.getByRole('button', { name: CARD });
  await expect(located.first()).toBeVisible();
  return located;
}

test('the board renders one column per project status, with cards in them', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  await cards(page);

  // Columns are regions named "<status>, N issues" — however the project named them.
  const columns = page.getByRole('region', { name: /, \d+ issues?$/ });
  expect(await columns.count()).toBeGreaterThanOrEqual(3);

  // And the count in the header is the number of cards actually in that column.
  const first = columns.first();
  const name = (await first.getAttribute('aria-label'))!;
  const declared = Number(/, (\d+) issues?$/.exec(name)![1]);
  await expect(first.getByRole('button', { name: CARD })).toHaveCount(declared);
});

test('a quick filter narrows the board and can be cleared', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  const located = await cards(page);
  const before = await located.count();
  expect(before).toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Unassigned' }).click();
  await expect(page.getByRole('button', { name: 'Unassigned' })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => located.count()).toBeLessThanOrEqual(before);

  await page.getByRole('button', { name: 'Unassigned' }).click();
  await expect.poll(() => located.count()).toBe(before);
});

test('text filtering narrows the board to one card', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  const located = await cards(page);

  // Filter by a key that is demonstrably on this board rather than a guessed one.
  const key = (await located.first().getAttribute('aria-label'))!.split('.')[0]!;
  await page.getByLabel('Filter cards by text').fill(key);

  await expect.poll(() => located.count()).toBe(1);
  await expect(located.first()).toHaveAttribute('aria-label', new RegExp(`^${key}\\.`));
});

test('a card opens the issue, carrying the board as its result set', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  const located = await cards(page);

  const first = located.first();
  const key = (await first.getAttribute('aria-label'))!.split('.')[0]!;
  await first.dblclick();

  await expect(page).toHaveURL(new RegExp(`/browse/${key}\\?from=board`));
});

test('the keyboard moves focus and opens an issue without the mouse', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/board`);
  const located = await cards(page);

  await located.first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(/\/browse\/[A-Z]+-\d+/);
});

test('a project with agile off has no backlog or reports entry', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.simple}/board`);

  const sidebar = page.getByRole('navigation', { name: 'Primary' });
  await expect(sidebar.getByRole('link', { name: 'Board' })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: 'Backlog' })).toHaveCount(0);
  await expect(sidebar.getByRole('link', { name: 'Reports' })).toHaveCount(0);
});

test('an archived project says so and stays readable', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.archived}/board`);
  await expect(page.getByText(/is archived/)).toBeVisible();
});
