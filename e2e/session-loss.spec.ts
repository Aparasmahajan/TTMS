import { expect, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD, PROJECTS } from './accounts';

/**
 * The last of §10's "Session and client" clauses: *refresh failure — preserve unsaved form
 * state, prompt re-login, restore on return.*
 *
 * Three separate promises, and this is the only place all three are checked together, in a
 * real browser, with a real sign-in in the middle. The store behind it is unit-tested in
 * `apps/web/lib/client/drafts.test.ts`; what needs a browser is the round trip — that the
 * shell really does send an expired session to the login screen with a `next`, that signing
 * in really does come back to the same issue, and that the text is still there when it does.
 *
 * "Refresh failure" is produced the only honest way: both cookies are deleted, so the access
 * token is gone and the refresh that would have replaced it has nothing to send.
 */

test.describe('a session that dies mid-edit', () => {
  test('keeps an unsaved comment across the login screen and back', async ({ page, context }) => {
    await page.goto(`/browse/${PROJECTS.agile}-4`);
    const comment = page.getByLabel('Add a comment');
    await expect(comment).toBeVisible();

    const text = 'A comment I was part-way through when the session expired.';
    await comment.fill(text);

    // The session ends: no access token, and nothing for the refresh to rotate.
    await context.clearCookies();

    // Any request now 401s, and the shell asks for a sign-in rather than showing an error.
    await page.reload();
    await expect(page).toHaveURL(/\/login\?next=/, { timeout: 20_000 });
    // The `next` carries the issue, so the sign-in returns to where the work was.
    expect(decodeURIComponent(page.url())).toContain(`/browse/${PROJECTS.agile}-4`);

    await page.getByLabel('Email').fill(ACCOUNTS.admin.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Back on the issue, with the text still in the box and a note saying it was restored.
    await expect(page).toHaveURL(new RegExp(`/browse/${PROJECTS.agile}-4`));
    await expect(page.getByLabel('Add a comment')).toHaveValue(text);
    await expect(page.getByText('Restored an unsaved comment.')).toBeVisible();

    // And it is still only a draft: nothing was posted on the way through. Scoped to the
    // thread, because the restored text is legitimately in the box — a `<textarea>` carries
    // its value as a text node, so an unscoped text match finds the draft itself.
    await expect(page.locator('.comment', { hasText: text })).toHaveCount(0);
  });

  test('keeps an unsaved summary edit, and offers to discard it', async ({ page, context }) => {
    await page.goto(`/browse/${PROJECTS.agile}-5`);
    const summary = page.getByLabel('Summary');
    await expect(summary).toBeVisible();
    const original = await summary.inputValue();

    await summary.fill('A summary nobody saved');
    await context.clearCookies();
    await page.reload();

    await expect(page).toHaveURL(/\/login\?next=/, { timeout: 20_000 });
    await page.getByLabel('Email').fill(ACCOUNTS.admin.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByLabel('Summary')).toHaveValue('A summary nobody saved');
    await expect(page.getByText('Restored an unsaved edit.')).toBeVisible();

    // Discarding puts the saved value back — the restore is an offer, not a fait accompli.
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByLabel('Summary')).toHaveValue(original);
    await expect(page.getByText('Restored an unsaved edit.')).toHaveCount(0);
  });

  test('does not restore a comment that was actually posted', async ({ page }) => {
    await page.goto(`/browse/${PROJECTS.agile}-6`);

    const text = `Posted before anything went wrong ${Date.now()}`;
    await page.getByLabel('Add a comment').fill(text);
    // Exact, because the activity filter beside it is a chip button called "comments".
    await page.getByRole('button', { name: 'Comment', exact: true }).click();

    // It landed, so the box is empty and the draft is gone with it.
    await expect(page.locator('.comment', { hasText: text })).toHaveCount(1);
    await expect(page.getByLabel('Add a comment')).toHaveValue('');

    await page.reload();
    await expect(page.getByLabel('Add a comment')).toHaveValue('');
    await expect(page.getByText('Restored an unsaved comment.')).toHaveCount(0);
  });

  test('keeps two issues’ drafts apart', async ({ page }) => {
    await page.goto(`/browse/${PROJECTS.agile}-7`);
    await page.getByLabel('Add a comment').fill('Belongs to seven');

    await page.goto(`/browse/${PROJECTS.agile}-8`);
    await expect(page.getByLabel('Add a comment')).toHaveValue('');
    await page.getByLabel('Add a comment').fill('Belongs to eight');

    await page.goto(`/browse/${PROJECTS.agile}-7`);
    await expect(page.getByLabel('Add a comment')).toHaveValue('Belongs to seven');
  });
});
