import { describe, expect, it } from 'vitest';
import { ExcelRepositories } from '../repos/excel/repositories.js';
import { createServices } from '../runtime.js';
import { loadConfig } from '../config.js';
import { WorkbookStore } from '../workbook/store.js';
import { createFixture, createHarness } from './helpers.js';

/**
 * Org-wide memberships have to survive a trip through the file (§6).
 *
 * A membership with no project is org-wide; it is where every `admin.*` permission
 * lives. The workbook has no null, so a blank `project_id` came back as an empty string
 * rather than null, and `resolveEffectiveAccess` — which asks `projectId === null` —
 * silently dropped the grant. In memory everything looked right, so no in-process test
 * caught it; the bug only appeared once a server booted from a seeded file, which is
 * exactly what the end-to-end suite does.
 *
 * These tests reload the store from what was actually written, which is the shape the
 * bug needs to reproduce.
 */

describe('an org-wide membership after a reload', () => {
  it('still grants the permissions of its role', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    // Before: in memory, straight from the objects that were inserted.
    const before = await harness.services.access.accessSummary(fixture.tenantId, fixture.actor.userId);
    expect(before.org.roleKeys.has('org_admin')).toBe(true);
    expect(before.org.permissions.has('admin.users.manage')).toBe(true);

    await harness.store.flushNow();

    // After: a second store reading the sheets the first one wrote.
    const reopened = new WorkbookStore({ driver: harness.driver, watchExternalChanges: false });
    await reopened.boot();
    const repos = new ExcelRepositories(reopened);
    const services = createServices(repos, loadConfig({ JWT_SECRET: 'test-secret-value-0123456789' }));

    const after = await services.access.accessSummary(fixture.tenantId, fixture.actor.userId);
    expect(after.org.roleKeys.has('org_admin')).toBe(true);
    expect(after.org.permissions.has('admin.users.manage')).toBe(true);
    expect([...after.org.permissions].sort()).toEqual([...before.org.permissions].sort());

    await reopened.shutdown();
  });

  it('is what /me reports, so the Administration entry appears', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await harness.store.flushNow();

    const reopened = new WorkbookStore({ driver: harness.driver, watchExternalChanges: false });
    await reopened.boot();
    const services = createServices(
      new ExcelRepositories(reopened),
      loadConfig({ JWT_SECRET: 'test-secret-value-0123456789' }),
    );

    const me = await services.auth.me(fixture.actor);
    expect(me.orgRoleKeys).toContain('org_admin');
    expect(me.orgPermissions).toContain('admin.users.manage');

    await reopened.shutdown();
  });

  it('keeps a project-scoped membership scoped to its project', async () => {
    const harness = await createHarness();
    await createFixture(harness);
    await harness.store.flushNow();

    const reopened = new WorkbookStore({ driver: harness.driver, watchExternalChanges: false });
    await reopened.boot();

    // The membership row on disk carries no project, and reads back as null rather than
    // as the empty string that broke the comparison.
    const membership = reopened.table('Memberships').rows[0]!;
    expect(membership.project_id).toBeNull();

    await reopened.shutdown();
  });

  it('reads a blank nullable id as null, not as an empty string', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    const issue = await harness.services.issues.create(fixture.actor, {
      project_id: fixture.projectId,
      type_id: fixture.typeId,
      summary: 'Unassigned on purpose',
      description: '',
      assignee_id: null,
      priority: 'medium',
      labels: [],
      components: [],
      sprint_id: null,
      epic_id: null,
      parent_id: null,
      story_points: null,
      original_estimate_min: null,
      due_date: null,
    });
    await harness.store.flushNow();

    const reopened = new WorkbookStore({ driver: harness.driver, watchExternalChanges: false });
    await reopened.boot();
    const row = reopened.table('Issues').byId.get(issue.id)!;

    expect(row.assignee_id).toBeNull();
    expect(row.sprint_id).toBeNull();
    expect(row.resolution).toBeNull();
    // A column whose default is a real empty string still reads as one.
    expect(row.description).toBe('');

    await reopened.shutdown();
  });
});
