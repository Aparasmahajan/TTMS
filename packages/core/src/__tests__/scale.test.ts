import { describe, expect, it } from 'vitest';
import { initialRanks } from '@ttms/shared';
import type { AuditEntry, Issue } from '@ttms/shared';
import { AUDIT_ROTATION_THRESHOLD, auditSheetNameForYear } from '../workbook/schema.js';
import { createFixture, createHarness, type Fixture, type Harness } from './helpers.js';

/**
 * Spec §10, "Scale" — the four sizes the brief names, each paired with the behaviour that
 * is supposed to hold at that size.
 *
 * These use the real numbers rather than a token ten rows: 500 cards in one column, 20,000
 * issues in one list, 60 statuses in one project, and an audit log past the 100,000-row
 * rotation threshold. The seeder is deliberately small and deterministic, so the fixtures
 * are generated here.
 *
 * Rows go in through one repository transaction rather than through the issue service,
 * which is the only way to reach 20,000 in a test: the service is one queued job per issue
 * by design (§5.3), and that guarantee is already proved by the concurrency suite. What is
 * under test here is what the read paths do once the rows exist.
 */

interface BulkOptions {
  count: number;
  statusIds?: readonly string[];
  summary?: (index: number) => string;
}

/** Inserts `count` issues in a single transaction, evenly ranked, and returns them. */
async function bulkIssues(fixture: Fixture, options: BulkOptions): Promise<Issue[]> {
  const { repos } = fixture.harness;
  const statusIds = options.statusIds ?? [fixture.statusIds[0]!];
  const ranks = initialRanks(options.count);

  return repos.transaction('scale.bulk', async (tx) => {
    const created: Issue[] = [];
    for (let index = 0; index < options.count; index++) {
      created.push(
        await repos.issues.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          key: `${fixture.projectKey}-${index + 1}`,
          type_id: fixture.typeId,
          summary: options.summary?.(index) ?? `Issue ${index + 1}`,
          description: '',
          status_id: statusIds[index % statusIds.length]!,
          resolution: null,
          priority: 'medium',
          assignee_id: null,
          reporter_id: fixture.actor.userId,
          sprint_id: null,
          parent_id: null,
          epic_id: null,
          story_points: null,
          original_estimate_min: null,
          labels: [],
          components: [],
          due_date: null,
          rank: ranks[index]!,
          resolved_at: null,
          watchers: [],
          alias_keys: [],
        }),
      );
    }
    return created;
  });
}

/** Replaces the project's workflow with `count` ordered statuses. */
async function widenWorkflow(fixture: Fixture, count: number): Promise<string[]> {
  await fixture.harness.services.projects.putWorkflow(fixture.actor, fixture.projectId, {
    statuses: Array.from({ length: count }, (_, index) => ({
      name: `Stage ${String(index + 1).padStart(2, '0')}`,
      category: index === 0 ? ('todo' as const) : index === count - 1 ? ('done' as const) : ('in_progress' as const),
      order_index: index,
      wip_limit: null,
    })),
    transitions: [],
  });

  const { statuses } = await fixture.harness.services.issues.context(fixture.tenantId, fixture.projectId);
  return statuses.map((status) => status.id);
}

/** Appends one audit row through the repository, as every service does. */
async function appendAudit(
  harness: Harness,
  tenantId: string,
  entry: Omit<AuditEntry, 'id' | 'tenant_id'>,
): Promise<void> {
  const { repos } = harness;
  await repos.transaction('scale.audit.append', (tx) => repos.audit.append(tenantId, tx, entry));
}

/** The cursor encoding is opaque by design; a test that skips ahead needs one anyway. */
function cursorAt(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

// ---------------------------------------------------------------------------

describe('a board column with 500 cards', () => {
  it('returns all 500 in one column, already in a stable total order', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await bulkIssues(fixture, { count: 500 });

    const board = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    expect(board).toHaveLength(500);

    const firstStatus = fixture.statusIds[0]!;
    expect(board.every((issue) => issue.status_id === firstStatus)).toBe(true);

    // Ranks are unique and already sorted, so virtualization can index straight into the
    // array without a second ordering pass.
    const ranks = board.map((issue) => issue.rank);
    expect(new Set(ranks).size).toBe(500);
    expect(ranks).toEqual([...ranks].sort());
  });

  it('gives the same order on a second read, so a virtualized column does not reshuffle', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await bulkIssues(fixture, { count: 500 });

    const once = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    const twice = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    expect(twice.map((issue) => issue.id)).toEqual(once.map((issue) => issue.id));
  });

  it('still writes exactly one row for a drag across 500 cards', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issues = await bulkIssues(fixture, { count: 500 });

    const before = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    const ranksBefore = new Map(before.map((issue) => [issue.id, issue.rank]));

    // Drag the last card to the top of the same column.
    const last = issues[issues.length - 1]!;
    await harness.services.issues.rank(fixture.actor, last.id, { before_issue_id: issues[0]!.id });

    const after = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    expect(after[0]!.id).toBe(last.id);

    // A rank is a string precisely so a drag is not a renumber of the column.
    const rerankedIds = after.filter((issue) => ranksBefore.get(issue.id) !== issue.rank).map((i) => i.id);
    expect(rerankedIds).toEqual([last.id]);
  });
});

describe('a list with 20,000 rows', () => {
  it('pages the whole set exactly once through the cursor', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await bulkIssues(fixture, { count: 20_000 });

    const limit = 2_000;
    const seen = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    let reportedTotal = -1;

    do {
      const page = await harness.services.search.query(
        fixture.actor,
        { where: null, orderBy: [] },
        { cursor, limit },
      );
      pages++;
      if (reportedTotal === -1) reportedTotal = page.total;
      // The total must not drift between pages, or the client's "1–2000 of N" lies.
      expect(page.total).toBe(reportedTotal);
      expect(page.items.length).toBeLessThanOrEqual(limit);
      for (const issue of page.items) {
        // No row may appear twice, which is the failure an offset cursor invites.
        expect(seen.has(issue.id)).toBe(false);
        seen.add(issue.id);
      }
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(reportedTotal).toBe(20_000);
    expect(seen.size).toBe(20_000);
    expect(pages).toBe(10);
  });

  it('stops handing out a cursor at the end rather than looping', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await bulkIssues(fixture, { count: 20_000 });

    const lastPage = await harness.services.search.query(
      fixture.actor,
      { where: null, orderBy: [] },
      { cursor: cursorAt(19_900), limit: 100 },
    );
    expect(lastPage.items).toHaveLength(100);
    expect(lastPage.nextCursor).toBeNull();

    const pastTheEnd = await harness.services.search.query(
      fixture.actor,
      { where: null, orderBy: [] },
      { cursor: cursorAt(20_000), limit: 100 },
    );
    expect(pastTheEnd.items).toHaveLength(0);
    expect(pastTheEnd.nextCursor).toBeNull();
    expect(pastTheEnd.total).toBe(20_000);
  });

  it('filters 20,000 rows down to the matching handful', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await bulkIssues(fixture, {
      count: 20_000,
      summary: (index) => (index % 4_000 === 0 ? `Needle ${index}` : `Haystack ${index}`),
    });

    const page = await harness.services.search.query(
      fixture.actor,
      {
        where: { op: 'cmp', field: 'text', comparator: '~', value: { kind: 'literal', value: 'Needle' } },
        orderBy: [],
      },
      { limit: 50 },
    );

    expect(page.total).toBe(5);
    expect(page.items).toHaveLength(5);
    expect(page.items.every((issue) => issue.summary.startsWith('Needle'))).toBe(true);
    expect(page.nextCursor).toBeNull();
  });
});

describe('a project with 60 statuses', () => {
  it('keeps all 60 in the order given, which is the order the board draws', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await widenWorkflow(fixture, 60);

    const { statuses } = await harness.services.issues.context(fixture.tenantId, fixture.projectId);
    expect(statuses).toHaveLength(60);
    expect(statuses.map((status) => status.order_index)).toEqual([...Array(60).keys()]);
    expect(statuses.map((status) => status.name)).toEqual(
      Array.from({ length: 60 }, (_, index) => `Stage ${String(index + 1).padStart(2, '0')}`),
    );
  });

  it('spreads issues across all 60 columns without losing any', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const statusIds = await widenWorkflow(fixture, 60);
    await bulkIssues(fixture, { count: 600, statusIds });

    const board = await harness.services.issues.listForBoard(fixture.actor, fixture.projectId);
    expect(board).toHaveLength(600);

    const perColumn = new Map<string, number>();
    for (const issue of board) perColumn.set(issue.status_id, (perColumn.get(issue.status_id) ?? 0) + 1);
    expect(perColumn.size).toBe(60);
    expect([...perColumn.values()]).toEqual(Array.from({ length: 60 }, () => 10));

    // Every card resolves its status by id, never by position among 60 siblings.
    expect(board.every((issue) => statusIds.includes(issue.status_id))).toBe(true);
    expect(board.every((issue) => issue.status_name.startsWith('Stage'))).toBe(true);
  });

  it('leaves a 60-status workflow transitionable from anywhere', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const statusIds = await widenWorkflow(fixture, 60);

    // One wildcard transition is how a 60-status project stays operable at all.
    await harness.services.projects.putWorkflow(fixture.actor, fixture.projectId, {
      statuses: statusIds.map((id, index) => ({
        id,
        name: `Stage ${String(index + 1).padStart(2, '0')}`,
        category: index === 0 ? ('todo' as const) : index === 59 ? ('done' as const) : ('in_progress' as const),
        order_index: index,
        wip_limit: null,
      })),
      transitions: statusIds.map((id) => ({
        from_status_id: '*',
        to_status_id: id,
        name: `To stage ${id.slice(0, 4)}`,
        allowed_role_keys: [],
        required_fields: [],
        auto_assign_to_actor: false,
      })),
    });

    const { transitions } = await harness.services.issues.context(fixture.tenantId, fixture.projectId);
    expect(transitions).toHaveLength(60);
    expect(transitions.every((transition) => transition.from_status_id === '*')).toBe(true);
  });
});

describe('an audit log past 100,000 rows', () => {
  /**
   * Rotation is driven by the size of the base sheet, so nothing under the threshold
   * proves anything about it. Rows go in through the store rather than the audit service
   * because 100,000 service calls would be 100,000 queued jobs.
   */
  async function fillAuditLog(harness: Harness, tenantId: string, rows: number): Promise<void> {
    await harness.store.mutate('scale.audit.fill', (tx) => {
      for (let index = 0; index < rows; index++) {
        tx.insert('AuditLog', {
          tenant_id: tenantId,
          actor_id: null,
          entity: 'issue',
          entity_id: `entity-${index}`,
          action: 'update',
          field: 'summary',
          old_value: 'before',
          new_value: 'after',
          at: `2025-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
        });
      }
    });
  }

  it('rotates into a yearly sheet once the base sheet is full, and reads both', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    // Building the fixture audits itself, so the interesting numbers are relative.
    const baseline = (await harness.services.audit.query(fixture.tenantId, {}, null, 1)).total;
    await fillAuditLog(harness, fixture.tenantId, AUDIT_ROTATION_THRESHOLD);
    expect(harness.store.table('AuditLog').size).toBe(baseline + AUDIT_ROTATION_THRESHOLD);

    const at = '2026-06-01T12:00:00.000Z';
    await appendAudit(harness, fixture.tenantId, {
      actor_id: fixture.actor.userId,
      entity: 'issue',
      entity_id: 'rotated-row',
      action: 'create',
      field: '',
      old_value: '',
      new_value: '',
      at,
    });

    // The new row went to the yearly sheet; the base sheet did not grow.
    expect(harness.store.table(auditSheetNameForYear(2026)).size).toBe(1);
    expect(harness.store.table('AuditLog').size).toBe(baseline + AUDIT_ROTATION_THRESHOLD);

    // The read path spans both sheets, and within its own window answers newest-first.
    const page = await harness.services.audit.query(fixture.tenantId, {}, null, 5);
    expect(page.total).toBe(baseline + AUDIT_ROTATION_THRESHOLD + 1);

    const inJune = await harness.services.audit.query(
      fixture.tenantId,
      { from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T23:59:59.999Z' },
      null,
      5,
    );
    expect(inJune.total).toBe(1);
    expect(inJune.items[0]!.entity_id).toBe('rotated-row');
    expect(inJune.items[0]!.at).toBe(at);
  });

  it('pages across the sheet boundary without repeating or dropping a row', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await fillAuditLog(harness, fixture.tenantId, AUDIT_ROTATION_THRESHOLD);

    for (let index = 0; index < 3; index++) {
      await appendAudit(harness, fixture.tenantId, {
        actor_id: null,
        entity: 'issue',
        entity_id: `rotated-${index}`,
        action: 'update',
        field: 'status_id',
        old_value: 'a',
        new_value: 'b',
        at: `2026-06-0${index + 1}T00:00:00.000Z`,
      });
    }

    // Windowed to June so the fixture's own audit rows, written "now", stay out of it.
    const june = { from: '2026-06-01T00:00:00.000Z', to: '2026-06-30T23:59:59.999Z' };

    const first = await harness.services.audit.query(fixture.tenantId, june, null, 2);
    expect(first.items.map((entry) => entry.entity_id)).toEqual(['rotated-2', 'rotated-1']);
    expect(first.nextCursor).not.toBeNull();

    const second = await harness.services.audit.query(fixture.tenantId, june, first.nextCursor, 2);
    expect(second.items.map((entry) => entry.entity_id)).toEqual(['rotated-0']);
    expect(second.nextCursor).toBeNull();

    const ids = [...first.items, ...second.items].map((entry) => entry.id);
    expect(new Set(ids).size).toBe(3);

    // Unwindowed, the boundary is invisible: one page walks from the yearly sheet straight
    // into the 100,000 rows of the base sheet.
    const straightThrough = await harness.services.audit.query(fixture.tenantId, {}, null, 8);
    const sheetsRepresented = new Set(straightThrough.items.map((entry) => entry.at.slice(0, 4)));
    expect(sheetsRepresented.size).toBeGreaterThan(1);
    expect(new Set(straightThrough.items.map((entry) => entry.id)).size).toBe(8);
  });

  it('still filters by entity and by date range across both sheets', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    await fillAuditLog(harness, fixture.tenantId, AUDIT_ROTATION_THRESHOLD);

    await appendAudit(harness, fixture.tenantId, {
      actor_id: null,
      entity: 'project',
      entity_id: 'project-row',
      action: 'update',
      field: 'name',
      old_value: 'old',
      new_value: 'new',
      at: '2026-07-01T00:00:00.000Z',
    });

    const byEntity = await harness.services.audit.query(
      fixture.tenantId,
      { entity: 'project', entityId: 'project-row' },
      null,
      10,
    );
    expect(byEntity.total).toBe(1);
    expect(byEntity.items[0]!.entity_id).toBe('project-row');
    expect(byEntity.items[0]!.field).toBe('name');

    const inJuly = await harness.services.audit.query(
      fixture.tenantId,
      { from: '2026-07-01T00:00:00.000Z', to: '2026-07-31T23:59:59.999Z' },
      null,
      10,
    );
    expect(inJuly.total).toBe(1);
    expect(inJuly.items[0]!.entity_id).toBe('project-row');

    const lastYear = await harness.services.audit.query(
      fixture.tenantId,
      { from: '2025-01-01T00:00:00.000Z', to: '2025-12-31T23:59:59.999Z' },
      null,
      10,
    );
    expect(lastYear.total).toBe(AUDIT_ROTATION_THRESHOLD);
  });

  it('keeps one tenant out of another tenant’s rotated rows', async () => {
    const harness = await createHarness();
    const one = await createFixture(harness, { slug: 'one', key: 'ONE' });
    const two = await createFixture(harness, { slug: 'two', key: 'TWO' });

    await fillAuditLog(harness, one.tenantId, AUDIT_ROTATION_THRESHOLD);
    await appendAudit(harness, one.tenantId, {
      actor_id: null,
      entity: 'issue',
      entity_id: 'one-rotated',
      action: 'update',
      field: 'summary',
      old_value: '',
      new_value: '',
      at: '2026-06-01T00:00:00.000Z',
    });

    const seenByTwo = await harness.services.audit.query(two.tenantId, {}, null, 50);
    expect(seenByTwo.items.every((entry) => entry.entity_id !== 'one-rotated')).toBe(true);
    expect(seenByTwo.total).toBeLessThan(AUDIT_ROTATION_THRESHOLD);
  });
});
