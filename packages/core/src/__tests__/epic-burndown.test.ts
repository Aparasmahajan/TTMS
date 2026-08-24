import { describe, expect, it } from 'vitest';
import { createFixture, createHarness, issueInput, type Harness } from './helpers.js';

/**
 * The epic burndown (§8.10).
 *
 * Two series, scope and remaining, per day. The interesting part is not the arithmetic —
 * it is *which day* each issue starts counting towards the epic, because an epic grows.
 * An issue moved into an epic in July should widen the scope from July, not retroactively
 * from the day it was created in March; otherwise the chart shows an epic that was always
 * this big and quietly hides the scope creep it exists to reveal.
 *
 * Every issue in these tests is created now, so join dates and completion dates are
 * written directly — a backdated `epic_id` audit row and a backdated `resolved_at` are
 * exactly what the service reads, and they are the only way to get a multi-day series out
 * of a workbook that was seeded a second ago.
 */

const JUNE_1 = '2026-06-01T09:00:00.000Z';
const JUNE_5 = '2026-06-05T09:00:00.000Z';
const JUNE_10 = '2026-06-10T15:00:00.000Z';

/** The audit row a move into an epic writes, with a date of our choosing. */
async function recordJoin(harness: Harness, tenantId: string, issueId: string, epicId: string, at: string) {
  await harness.repos.transaction('test.join', (tx) =>
    harness.repos.audit.append(tenantId, tx, {
      actor_id: null,
      entity: 'issue',
      entity_id: issueId,
      action: 'updated',
      field: 'epic_id',
      old_value: '',
      new_value: epicId,
      at,
    }),
  );
}

async function markResolved(harness: Harness, tenantId: string, issueId: string, at: string) {
  await harness.repos.transaction('test.resolve', (tx) =>
    harness.repos.issues.update(tenantId, tx, issueId, { resolved_at: at }),
  );
}

async function setup(options: { agile?: boolean } = {}) {
  const harness = await createHarness();
  const fixture = await createFixture(harness, { agile: options.agile ?? true });
  const types = await harness.repos.issueTypes.listForProject(fixture.tenantId, fixture.projectId);
  const epicTypeId = types.find((type) => type.is_epic)!.id;

  const epic = await harness.services.issues.create(fixture.actor, {
    ...issueInput(fixture, 'Migrate to Postgres'),
    type_id: epicTypeId,
  });

  return { harness, fixture, epic, epicTypeId };
}

function dayOf(points: { date: string; total: number; remaining: number }[], date: string) {
  const found = points.find((point) => point.date === date);
  expect(found, `no point for ${date}`).toBeDefined();
  return found!;
}

describe('epic burndown', () => {
  it('counts an issue from the day it joined the epic, not the day it was created', async () => {
    const { harness, fixture, epic } = await setup();

    const early = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Write the DDL'),
      epic_id: epic.id,
      story_points: 5,
    });
    const late = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Write the importer'),
      epic_id: epic.id,
      story_points: 3,
    });

    await recordJoin(harness, fixture.tenantId, early.id, epic.id, JUNE_1);
    await recordJoin(harness, fixture.tenantId, late.id, epic.id, JUNE_5);

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    expect(report.unit).toBe('points');
    expect(report.epicKey).toBe(epic.key);
    expect(report.points[0]!.date).toBe('2026-06-01');

    // The scope steps up on the day the second issue joined, and not before it.
    expect(dayOf(report.points, '2026-06-01').total).toBe(5);
    expect(dayOf(report.points, '2026-06-04').total).toBe(5);
    expect(dayOf(report.points, '2026-06-05').total).toBe(8);
  });

  it('drops an issue out of the remaining line on the day it was finished', async () => {
    const { harness, fixture, epic } = await setup();

    const done = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Write the DDL'),
      epic_id: epic.id,
      story_points: 5,
    });
    const open = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Write the importer'),
      epic_id: epic.id,
      story_points: 3,
    });

    await recordJoin(harness, fixture.tenantId, done.id, epic.id, JUNE_1);
    await recordJoin(harness, fixture.tenantId, open.id, epic.id, JUNE_1);
    await markResolved(harness, fixture.tenantId, done.id, JUNE_10);

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    expect(dayOf(report.points, '2026-06-09').remaining).toBe(8);
    expect(dayOf(report.points, '2026-06-10').remaining).toBe(3);
    // Scope does not fall when work is finished. That is the difference between the two
    // lines and the whole reason there are two.
    expect(dayOf(report.points, '2026-06-10').total).toBe(8);

    const last = report.points.at(-1)!;
    expect(last.total).toBe(8);
    expect(last.remaining).toBe(3);
  });

  it('counts issues instead of points when nothing in the epic is estimated', async () => {
    const { harness, fixture, epic } = await setup();

    for (const summary of ['One', 'Two', 'Three']) {
      const child = await harness.services.issues.create(fixture.actor, {
        ...issueInput(fixture, summary),
        epic_id: epic.id,
      });
      await recordJoin(harness, fixture.tenantId, child.id, epic.id, JUNE_1);
    }

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    // A points chart here would be a flat line at zero, which says nothing at all.
    expect(report.unit).toBe('issues');
    expect(dayOf(report.points, '2026-06-01')).toMatchObject({ total: 3, remaining: 3 });
  });

  it('stays on points when only some of the epic is estimated', async () => {
    const { harness, fixture, epic } = await setup();

    const estimated = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Estimated'),
      epic_id: epic.id,
      story_points: 5,
    });
    const unestimated = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Not estimated'),
      epic_id: epic.id,
    });
    await recordJoin(harness, fixture.tenantId, estimated.id, epic.id, JUNE_1);
    await recordJoin(harness, fixture.tenantId, unestimated.id, epic.id, JUNE_1);

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    expect(report.unit).toBe('points');
    // The unestimated issue contributes nothing, which is honest: it has no size yet.
    expect(dayOf(report.points, '2026-06-01').total).toBe(5);
  });

  it('gives an empty series for an epic with nothing under it, rather than a fake one', async () => {
    const { harness, fixture, epic } = await setup();

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    expect(report.points).toEqual([]);
    expect(report.unit).toBe('issues');
    expect(report.epicKey).toBe(epic.key);
  });

  it('starts late rather than ending early on an epic older than the window', async () => {
    const { harness, fixture, epic } = await setup();

    const child = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Started long ago'),
      epic_id: epic.id,
      story_points: 2,
    });
    await recordJoin(harness, fixture.tenantId, child.id, epic.id, '2020-01-01T09:00:00.000Z');

    const report = await harness.services.reports.epicBurndown(fixture.actor, epic.id);

    // The last point is today — a chart that stops in 2021 would be worse than useless.
    const today = new Date().toISOString().slice(0, 10);
    expect(report.points.at(-1)!.date).toBe(today);
    expect(report.points.length).toBeLessThanOrEqual(366);
    // And the work that joined before the window is still in the scope on day one: the
    // series starts later, it does not start smaller.
    expect(report.points[0]!.total).toBe(2);
  });

  it('refuses an epic that is not there', async () => {
    const { harness, fixture } = await setup();
    await expect(
      harness.services.reports.epicBurndown(fixture.actor, 'ffffffff-ffff-4fff-8fff-ffffffffffff'),
    ).rejects.toThrow(/not found/i);
  });

  it('is gated on agile, like every other report', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness, { slug: 'nonagile', key: 'NAG', agile: false });
    const types = await harness.repos.issueTypes.listForProject(fixture.tenantId, fixture.projectId);
    const epicType = types.find((type) => type.is_epic);
    // A non-agile project may not even offer an epic type; the gate is what is under test.
    const issue = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Anything'),
      ...(epicType ? { type_id: epicType.id } : {}),
    });

    await expect(harness.services.reports.epicBurndown(fixture.actor, issue.id)).rejects.toThrow(/agile/i);
    await expect(harness.services.reports.listEpics(fixture.actor, fixture.projectId)).rejects.toThrow(/agile/i);
  });
});

describe('the epic picker', () => {
  it('lists epics only, oldest first, and says which are finished', async () => {
    const { harness, fixture, epicTypeId } = await setup();

    const second = await harness.services.issues.create(fixture.actor, {
      ...issueInput(fixture, 'Second epic'),
      type_id: epicTypeId,
    });
    await harness.services.issues.create(fixture.actor, issueInput(fixture, 'An ordinary issue'));

    const statuses = await harness.repos.statuses.listForProject(fixture.tenantId, fixture.projectId);
    const doneStatus = statuses.find((status) => status.category === 'done')!;
    await harness.repos.transaction('test.done', (tx) =>
      harness.repos.issues.update(fixture.tenantId, tx, second.id, { status_id: doneStatus.id }),
    );

    const epics = await harness.services.reports.listEpics(fixture.actor, fixture.projectId);

    expect(epics.map((epic) => epic.summary)).toEqual(['Migrate to Postgres', 'Second epic']);
    expect(epics.map((epic) => epic.done)).toEqual([false, true]);
  });
});
