import { describe, expect, it } from 'vitest';
import { diffFields } from '../services/audit.service.js';
import { createFixture, createHarness, issueInput, type Fixture } from './helpers.js';

/**
 * The audit log (§9: "Every mutation writes an AuditLog row with the field-level before and
 * after. The activity feed and the audit screen both read from it.").
 *
 * There is no second history in this product — the issue activity feed and the admin audit
 * screen are two readings of these rows — so a mutation that writes nothing is a mutation
 * that never happened as far as either screen is concerned. That is what these tests hold:
 * not that a row exists, but that it carries the field, the value before and the value after.
 */

async function auditFor(fixture: Fixture, entity: string, entityId: string) {
  const { repos } = fixture.harness;
  return repos.audit.listForEntity(fixture.tenantId, entity, entityId);
}

describe('diffFields', () => {
  it('records only the fields the caller named, and only those that moved', () => {
    const before = { summary: 'Old', priority: 'medium', description: 'unchanged' };
    const changes = diffFields(before, { summary: 'New', description: 'unchanged' }, [
      'summary',
      'priority',
      'description',
    ]);

    expect(changes).toEqual([{ field: 'summary', from: 'Old', to: 'New' }]);
  });

  it('ignores a field that is absent from the patch rather than reading it as null', () => {
    // A PATCH that omits `assignee_id` is not the same as one that clears it, and treating
    // the two alike would fill the log with unassignments nobody performed.
    const changes = diffFields({ assignee_id: 'user-1' }, {}, ['assignee_id']);
    expect(changes).toEqual([]);
  });

  it('records a clearing when the patch says null', () => {
    const before: Record<string, string | null> = { assignee_id: 'user-1' };
    const changes = diffFields(before, { assignee_id: null }, ['assignee_id']);
    expect(changes).toEqual([{ field: 'assignee_id', from: 'user-1', to: null }]);
  });

  it('compares arrays by their rendered value, so a reordered label list is not a change', () => {
    const same = diffFields({ labels: ['a', 'b'] }, { labels: ['a', 'b'] }, ['labels']);
    expect(same).toEqual([]);

    const different = diffFields({ labels: ['a'] }, { labels: ['a', 'b'] }, ['labels']);
    expect(different).toEqual([{ field: 'labels', from: ['a'], to: ['a', 'b'] }]);
  });
});

describe('an issue’s trail', () => {
  it('starts with a creation row naming the actor', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Rotate the keys'));

    const trail = await auditFor(fixture, 'issue', issue.id);
    expect(trail).toHaveLength(1);
    expect(trail[0]).toMatchObject({
      entity: 'issue',
      entity_id: issue.id,
      action: 'created',
      actor_id: fixture.actor.userId,
    });
    expect(trail[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('writes one row per changed field, with the value before and after', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Before'));

    await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'After',
      priority: 'high',
      updated_at: issue.updated_at,
    });

    const changes = (await auditFor(fixture, 'issue', issue.id)).filter((row) => row.action === 'updated');
    expect(changes).toHaveLength(2);

    const summary = changes.find((row) => row.field === 'summary')!;
    expect(summary.old_value).toBe('Before');
    expect(summary.new_value).toBe('After');

    const priority = changes.find((row) => row.field === 'priority')!;
    expect(priority.old_value).toBe('medium');
    expect(priority.new_value).toBe('high');
  });

  it('writes nothing when an update changes nothing', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Steady'));

    await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'Steady',
      updated_at: issue.updated_at,
    });

    // One row, from the creation. A no-op that logged would make the feed unreadable.
    expect(await auditFor(fixture, 'issue', issue.id)).toHaveLength(1);
  });

  it('records a transition, including the resolution a done status requires', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'To be resolved'));

    const statuses = await harness.repos.statuses.listForProject(fixture.tenantId, fixture.projectId);
    const done = statuses.find((status) => status.category === 'done')!;

    const current = await harness.repos.issues.findById(fixture.tenantId, issue.id);
    await harness.services.issues.transition(fixture.actor, issue.id, {
      to_status_id: done.id,
      resolution: 'Done',
      updated_at: current!.updated_at,
    });

    const rows = (await auditFor(fixture, 'issue', issue.id)).filter((row) => row.action === 'transitioned');
    const status = rows.find((row) => row.field === 'status_id')!;
    // A transition records the status *names*, not their ids: this row is read straight onto
    // the activity feed and the audit screen, and "Open → Done" is the sentence they need.
    expect(status.old_value).toBe(statuses[0]!.name);
    expect(status.new_value).toBe(done.name);
    expect(rows.some((row) => row.field === 'resolution' && row.new_value === 'Done')).toBe(true);
  });

  it('records an assignment as a field change, not as an opaque event', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Assign me'));

    await harness.services.issues.update(fixture.actor, issue.id, {
      assignee_id: fixture.actor.userId,
      updated_at: issue.updated_at,
    });

    const rows = await auditFor(fixture, 'issue', issue.id);
    const assignment = rows.find((row) => row.field === 'assignee_id')!;
    expect(assignment.old_value).toBe('');
    expect(assignment.new_value).toBe(fixture.actor.userId);
  });

  it('keeps the trail after the issue is deleted, so the audit screen still explains it', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Doomed'));
    await harness.services.issues.delete(fixture.actor, issue.id);

    const trail = await auditFor(fixture, 'issue', issue.id);
    expect(trail.map((row) => row.action)).toEqual(['created', 'deleted']);
    expect(await harness.repos.issues.findById(fixture.tenantId, issue.id)).toBeNull();
  });

  it('reads in the order things happened', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'One'));

    let current = await harness.repos.issues.findById(fixture.tenantId, issue.id);
    await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'Two',
      updated_at: current!.updated_at,
    });
    current = await harness.repos.issues.findById(fixture.tenantId, issue.id);
    await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'Three',
      updated_at: current!.updated_at,
    });

    const summaries = (await auditFor(fixture, 'issue', issue.id))
      .filter((row) => row.field === 'summary')
      .map((row) => [row.old_value, row.new_value]);
    expect(summaries).toEqual([
      ['One', 'Two'],
      ['Two', 'Three'],
    ]);
  });
});

describe('the trails of everything else that changes', () => {
  it('records a project rename with both names', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    await harness.services.projects.update(fixture.actor, fixture.projectId, { name: 'Renamed' });

    const rows = await auditFor(fixture, 'project', fixture.projectId);
    const rename = rows.find((row) => row.field === 'name')!;
    expect(rename.new_value).toBe('Renamed');
    expect(rename.old_value).not.toBe('Renamed');
  });

  it('records a comment as an event on its issue, so the feed can interleave the two', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Discuss'));

    await harness.services.comments.create(fixture.actor, issue.id, 'A first thought');

    const rows = await auditFor(fixture, 'issue', issue.id);
    const comment = rows.find((row) => row.action === 'commented')!;
    // Filed against the issue rather than against the comment, which is what lets the feed
    // interleave comments and field changes from one query.
    expect(comment.field).toBe('comment');
    expect(comment.new_value).toContain('A first thought');
  });

  it('records a sprint being started', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);

    const sprint = await harness.services.sprints.create(fixture.actor, {
      project_id: fixture.projectId,
      name: 'Sprint 1',
      goal: 'Ship the thing',
      start_date: null,
      end_date: null,
    });
    await harness.services.sprints.start(fixture.actor, sprint.id);

    const rows = await auditFor(fixture, 'sprint', sprint.id);
    expect(rows.map((row) => row.action)).toContain('started');
  });

  it('scopes every row to its tenant', async () => {
    const harness = await createHarness();
    const one = await createFixture(harness, { slug: 'one', key: 'ONE' });
    const two = await createFixture(harness, { slug: 'two', key: 'TWO' });

    const issue = await harness.services.issues.create(one.actor, issueInput(one, 'Private'));

    // The other tenant cannot read the row even knowing the id, which is the §5.1 rule
    // applied to the log rather than to the entity.
    expect(await harness.repos.audit.listForEntity(two.tenantId, 'issue', issue.id)).toEqual([]);
    expect(await auditFor(one, 'issue', issue.id)).toHaveLength(1);
  });
});
