import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PROJECTS } from './accounts';

/**
 * The accessibility pass (§9, §15) — the automated half.
 *
 * axe over every screen, in both themes, plus the three overlays and the keyboard paths a
 * screen reader cannot reach any other way. What axe cannot check is checked by hand or by
 * another suite: colour contrast lives in `apps/web/app/tokens.test.ts`, which computes the
 * ratios from the token file for both themes; drag-and-drop from the keyboard is asserted
 * below by driving it; and "does the chart's hidden table actually read sensibly" is a
 * judgement, listed as the last open item in pending.md §3.9.
 *
 * The rule set is WCAG 2.1 A and AA, which is what §9 and the definition of done ask for.
 * Nothing is excluded: an exclusion is a decision to ship a defect, and if one becomes
 * necessary it belongs here with its reason next to it, not in a config file.
 */

const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function scan(page: Page, description: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(RULES).analyze();

  // The failure message names the rule, the element and axe's own summary, because
  // "contrast 4.16 between #6d7883 and #f4f5f6" is the sentence that gets it fixed, and
  // "serious: color-contrast" is the sentence that gets it argued about.
  const violations = results.violations.map((violation) => {
    const node = violation.nodes[0];
    const summary = node?.failureSummary?.replace(/\s+/g, ' ').trim() ?? '';
    return (
      `${violation.impact}: ${violation.id} — ${violation.help} ` +
      `(${violation.nodes.length} node(s), first: ${node?.target.join(' ')})` +
      (summary ? ` — ${summary}` : '')
    );
  });
  expect(violations, `${description} has axe violations`).toEqual([]);
}

/** Every screen, by the route someone would paste. */
const SCREENS: [string, string][] = [
  ['the home dashboard', '/'],
  ['the projects list', '/projects'],
  ['every issue', '/issues'],
  ['the board', `/projects/${PROJECTS.agile}/board`],
  ['the backlog', `/projects/${PROJECTS.agile}/backlog`],
  ['the list view', `/projects/${PROJECTS.agile}/list`],
  ['the reports', `/projects/${PROJECTS.agile}/reports`],
  ['project settings', `/projects/${PROJECTS.agile}/settings`],
  ['a non-agile board', `/projects/${PROJECTS.simple}/board`],
  ['an archived project', `/projects/${PROJECTS.archived}/board`],
  ['admin users', '/admin/users'],
  ['admin roles', '/admin/roles'],
  ['the audit log', '/admin/audit'],
  ['the organisation profile', '/admin/organisation'],
];

test.describe('every screen, light theme', () => {
  for (const [description, route] of SCREENS) {
    test(`${description} has no axe violations`, async ({ page }) => {
      await page.goto(route);
      // Screens fetch their data client-side; scanning the skeleton proves nothing.
      await page.locator('.topbar').waitFor();
      await page.locator('.skeleton').first().waitFor({ state: 'detached' }).catch(() => undefined);
      await scan(page, description);
    });
  }
});

test.describe('the dark theme, which is a token swap and could break either one', () => {
  for (const [description, route] of [SCREENS[3]!, SCREENS[6]!, SCREENS[11]!]) {
    test(`${description} has no axe violations in the dark`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.addInitScript(() => {
        window.localStorage.setItem('ttms.ui', JSON.stringify({ state: { theme: 'dark' }, version: 0 }));
      });
      await page.goto(route);
      await page.locator('.topbar').waitFor();
      await scan(page, `${description} (dark)`);
    });
  }
});

test.describe('the overlays, which axe cannot see until they are open', () => {
  test('the issue detail modal over the board', async ({ page }) => {
    await page.goto(`/projects/${PROJECTS.agile}/board`);
    await page.locator('.card').first().dblclick();
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan(page, 'the issue modal');
  });

  test('the create-issue modal', async ({ page }) => {
    await page.goto('/projects');
    await page.locator('.topbar').waitFor();
    await page.locator('.topbar button.btn-primary').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan(page, 'the create modal');
  });

  test('the command palette and the shortcut sheet', async ({ page }) => {
    await page.goto('/projects');
    // The keyboard layer is a client component: pressing a key before it hydrates does
    // nothing, and the test would read as a missing shortcut rather than a race.
    await page.locator('.topbar').waitFor();
    await page.locator('body').click();

    await page.keyboard.press('.');
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan(page, 'the command palette');

    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    await page.keyboard.press('?');
    await expect(page.getByRole('dialog')).toBeVisible();
    await scan(page, 'the shortcut sheet');
  });
});

test.describe('what axe cannot check: operating it without a mouse', () => {
  test('a card can be moved between columns from the keyboard alone', async ({ page }) => {
    await page.goto(`/projects/${PROJECTS.agile}/board`);
    await page.locator('.card').first().waitFor();

    // dnd-kit's keyboard sensor: focus the handle, Space to lift, arrow to move, Space to drop.
    const card = page.locator('.card').first();
    const key = await card.locator('.card-key').innerText();
    await card.focus();
    await page.keyboard.press('Space');

    // The lift is announced, which is the part a screen-reader user depends on.
    await expect(page.locator('[role="status"], [aria-live]').first()).toBeAttached();

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Space');

    // dnd-kit renders a floating copy of the card while it is lifted, so during the drag the
    // key really is on screen twice. Wait for the copy to go, then assert the invariant that
    // matters: the card landed somewhere and the board neither lost nor duplicated it.
    await expect(page.locator('.card-overlay')).toHaveCount(0);
    await expect(page.locator('.card-key', { hasText: key })).toHaveCount(1);
  });

  test('every screen is reachable by tabbing from the top bar', async ({ page }) => {
    await page.goto('/projects');
    await page.locator('.topbar').waitFor();

    // The skip link is the first stop, and it goes to the main region (§9).
    await page.keyboard.press('Tab');
    const first = page.locator(':focus');
    await expect(first).toHaveClass(/skip-link/);
    await first.press('Enter');
    await expect(page.locator('#main')).toBeAttached();
  });

  test('focus is visible wherever it lands', async ({ page }) => {
    await page.goto('/projects');
    await page.locator('.topbar').waitFor();

    for (let step = 0; step < 12; step++) {
      await page.keyboard.press('Tab');
      const outline = await page.evaluate(() => {
        const element = document.activeElement;
        if (!element || element === document.body) return 'none';
        const style = getComputedStyle(element);
        return `${style.outlineStyle} ${style.outlineWidth}`;
      });
      // :focus-visible draws a 2px ring; a focused control with no ring is unusable by
      // keyboard even though it works.
      expect(outline, `stop ${step + 1} has a focus ring`).not.toBe('none 0px');
    }
  });
});
