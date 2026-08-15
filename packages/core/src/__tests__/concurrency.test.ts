import { describe, expect, it } from 'vitest';
import { sortByRank } from '@ttms/shared';
import { createFixture, createHarness, issueInput } from './helpers.js';

/**
 * Spec 5.4 — the required concurrency test.
 *
 * Fire 50 parallel create-issue requests at one project and assert 50 distinct
 * sequential keys, 50 rows and no lost writes. Then repeat for 50 parallel rank updates
 * in one column.
 */
describe('concurrency (spec 5.4)', () => {
  it('50 parallel creates produce 50 distinct sequential keys and 50 rows', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const { services, repos } = harness;

    const created = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        services.issues.create(fixture.actor, issueInput(fixture, `Parallel issue ${i}`)),
      ),
    );

    expect(created).toHaveLength(50);

    const keys = created.map((issue) => issue.key);
    expect(new Set(keys).size).toBe(50);

    const numbers = keys
      .map((key) => Number(key.slice(fixture.projectKey.length + 1)))
      .sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));

    const stored = await repos.issues.listForProject(fixture.tenantId, fixture.projectId);
    expect(stored).toHaveLength(50);
    expect(new Set(stored.map((i) => i.id)).size).toBe(50);

    // No lost writes: every summary survived.
    const summaries = new Set(stored.map((i) => i.summary));
    for (let i = 0; i < 50; i++) expect(summaries.has(`Parallel issue ${i}`)).toBe(true);

    // The counter matches what was issued, so the next create cannot collide.
    const project = await repos.projects.findById(fixture.tenantId, fixture.projectId);
    expect(project?.issue_counter).toBe(50);
  });

  it('the workbook on disk holds all 50 rows after the flushes settle', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        harness.services.issues.create(fixture.actor, issueInput(fixture, `Flushed ${i}`)),
      ),
    );
    await harness.store.flushNow();

    const persisted = harness.driver.snapshot().Issues ?? [];
    expect(persisted).toHaveLength(50);
    expect(new Set(persisted.map((row) => row.key)).size).toBe(50);
  });

  it('50 parallel rank updates in one column leave a total order with no duplicates', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const { services, repos } = harness;

    const issues = [];
    for (let i = 0; i < 50; i++) {
      issues.push(await services.issues.create(fixture.actor, issueInput(fixture, `Rankable ${i}`)));
    }

    // Every issue is dragged to the top of the column at the same moment.
    const ordered = sortByRank(issues);
    await Promise.all(
      ordered.map((issue) =>
        services.issues.rank(fixture.actor, issue.id, {
          after_issue_id: null,
          before_issue_id: ordered[0]!.id === issue.id ? null : ordered[0]!.id,
        }),
      ),
    );

    const after = await repos.issues.listForProject(fixture.tenantId, fixture.projectId);
    expect(after).toHaveLength(50);

    const ranks = after.map((i) => i.rank);
    expect(ranks.every((rank) => rank.length > 0)).toBe(true);
    // A duplicate rank would make the board order non-deterministic.
    expect(new Set(ranks).size).toBe(50);

    const sorted = sortByRank(after);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i - 1]!.rank < sorted[i]!.rank).toBe(true);
    }
  });

  it('parallel mixed writes never interleave inside one job', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const { services, repos } = harness;

    const issue = await services.issues.create(fixture.actor, issueInput(fixture, 'Contended'));

    // Ten concurrent updates, each reading the row it was given: nine must be rejected
    // as stale rather than silently overwriting each other.
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        services.issues.update(fixture.actor, issue.id, {
          updated_at: issue.updated_at,
          summary: `Update ${i}`,
        }),
      ),
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);

    const stored = await repos.issues.findById(fixture.tenantId, issue.id);
    expect(stored?.summary).toMatch(/^Update \d$/);
  });
});
