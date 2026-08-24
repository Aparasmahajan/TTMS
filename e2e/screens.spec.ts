import { expect, test } from '@playwright/test';
import { PROJECTS } from './accounts';

/**
 * A happy path for each of the remaining screens (§2 Testing): backlog, list, reports,
 * settings, admin, and the shell's search and command palette.
 */

test('the backlog shows its sprints and the backlog section', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/backlog`);

  await expect(page.getByText(/OPS Sprint/).first()).toBeVisible();
  await expect(page.getByText('Backlog', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /^OPS-\d+$/ }).first()).toBeVisible();
});

test('the list view filters through the query language and keeps it in the URL', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/list`);
  await expect(page.getByRole('link', { name: /^OPS-\d+$/ }).first()).toBeVisible();

  const query = page.locator('textarea, input.input').last();
  await query.fill('project = "OPS" AND priority = "high"');

  // The URL carries the whole view, so it can be pasted to someone else.
  await expect(page).toHaveURL(/q=project/);
  await page.reload();
  await expect(page.getByRole('link', { name: /^OPS-\d+$/ }).first()).toBeVisible();
});

test('the reports screen draws all four charts', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/reports`);

  await expect(page.getByRole('heading', { name: 'Sprint burndown' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Epic burndown' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Velocity' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Cumulative flow' })).toBeVisible();

  // Each chart publishes its numbers as a table, whatever the drawing shows.
  await expect(page.getByRole('table')).toHaveCount(4);
});

test('the epic burndown is scoped by a picker that lives in the URL', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/reports`);

  const picker = page.getByLabel('Epic');
  await expect(picker).toBeVisible();

  // The seeder gives OPS three epics; the second one proves the parameter is the state
  // rather than the default being re-derived on every load.
  const options = await picker.locator('option').all();
  expect(options.length).toBeGreaterThan(1);
  const second = (await options[1]!.getAttribute('value'))!;

  await picker.selectOption(second);
  await expect(page).toHaveURL(new RegExp(`epic=${second}`));

  await page.reload();
  await expect(page.getByLabel('Epic')).toHaveValue(second);
  await expect(page.getByRole('table', { name: /Epic burndown/ })).toBeAttached();
});

test('the cumulative-flow window is a control, and it lives in the URL', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/reports`);

  const window = page.getByLabel('Window');
  await expect(window).toHaveValue('30'); // §8.10's default, with no parameter in the URL.

  await window.selectOption('90');
  await expect(page).toHaveURL(/days=90/);

  // And it survives being pasted: the server echoes the window it used, and the empty
  // state and the print header are both labelled from that rather than from the request.
  await page.reload();
  await expect(page.getByLabel('Window')).toHaveValue('90');
  await expect(page.getByRole('heading', { name: 'Cumulative flow' })).toBeVisible();
});

test('reports on a non-agile project explain themselves rather than 404', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.simple}/reports`);

  await expect(page.getByText('Reports need agile features')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open project settings' })).toBeVisible();
});

test('project settings opens on details and can reach the workflow editor', async ({ page }) => {
  await page.goto(`/projects/${PROJECTS.agile}/settings`);

  const details = page.getByRole('tab', { name: 'Details' });
  await expect(details).toBeVisible();
  await expect(details).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('tab', { name: 'Workflow' }).click();
  // The editor is two panes: the statuses on the left, the from x to matrix on the right.
  await expect(page.getByText('Statuses', { exact: true })).toBeVisible();
});

test('the admin screens list users and roles', async ({ page }) => {
  // Reaching these at all depends on an org-wide membership surviving a reload — the
  // bug this suite found on its first run. See pending.md ~~§1.9~~.
  await page.goto('/admin/users');
  await expect(page.getByText('rune.okonkwo@northwind.example')).toBeVisible();

  await page.goto('/admin/roles');
  await expect(page.getByText('Org Admin').first()).toBeVisible();
});

test('the audit log lists what the seeder did', async ({ page }) => {
  await page.goto('/admin/audit');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toBeVisible();
});

test('global search finds an issue by key', async ({ page }) => {
  await page.goto('/');

  await page.getByLabel('Search issues').fill('OPS-1');
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(page.getByRole('option', { name: /OPS-1/ }).first()).toBeVisible();
});

test('the command palette opens with a keyboard shortcut', async ({ page }) => {
  await page.goto('/');
  // Wait for hydration: before it, the key lands on a page with no listener attached.
  await expect(page.getByRole('button', { name: 'Create issue' }).first()).toBeVisible();
  await page.keyboard.press('.');

  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the shortcut sheet lists the keys the app actually binds', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Create issue' }).first()).toBeVisible();
  await page.keyboard.press('?');

  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Keyboard shortcuts')).toBeVisible();
  // `a` is listed, and since 2026-08-15 it is also bound.
  await expect(sheet.getByText('Assign', { exact: true }).first()).toBeVisible();
});
