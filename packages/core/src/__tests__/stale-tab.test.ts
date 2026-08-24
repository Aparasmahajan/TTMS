import { describe, expect, it } from 'vitest';
import { createFixture, createHarness, issueInput } from './helpers.js';

/**
 * The tab that was open when something moved underneath it (§10, pending §3.10).
 *
 * Three things can happen to an issue while somebody has it on screen: its project can be
 * renamed, so the key in their address bar no longer exists; somebody else can save it,
 * so the `updated_at` they are holding is stale; or it can be deleted outright. All three
 * are handled, and none of them was covered by a test — which is the same as saying the
 * handling was a claim rather than a behaviour.
 */

describe('a stale tab after a project-key rename', () => {
  it('still resolves the issue by the key it was opened with', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness, { key: 'OLD' });
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Still findable'));
    expect(issue.key).toBe('OLD-1');

    await harness.services.projects.update(fixture.actor, fixture.projectId, { key: 'NEW' });

    // The tab still has OLD-1 in its address bar and in every query key it holds.
    const byOldKey = await harness.services.issues.getByKeyOrId(fixture.actor, 'OLD-1');
    expect(byOldKey.id).toBe(issue.id);
    expect(byOldKey.key).toBe('NEW-1');
    expect(byOldKey.alias_keys).toContain('OLD-1');
  });

  it('lets that tab save, and the save lands on the renamed issue', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness, { key: 'OLD' });
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Editable'));

    await harness.services.projects.update(fixture.actor, fixture.projectId, { key: 'NEW' });

    // The stale tab writes with the id and the updated_at it had before the rename. The
    // rename touched the row, so this is also the case where a rename must not look like
    // somebody else's edit — it did not change a field this tab is editing.
    const held = await harness.services.issues.getByKeyOrId(fixture.actor, 'OLD-1');
    const saved = await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'Edited from a stale tab',
      updated_at: held.updated_at,
    });

    expect(saved.summary).toBe('Edited from a stale tab');
    expect(saved.key).toBe('NEW-1');
  });

  it('keeps every old key, so a link pasted two renames ago still resolves', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness, { key: 'ONE' });
    await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Twice renamed'));

    await harness.services.projects.update(fixture.actor, fixture.projectId, { key: 'TWO' });
    await harness.services.projects.update(fixture.actor, fixture.projectId, { key: 'THREE' });

    for (const key of ['ONE-1', 'TWO-1', 'THREE-1']) {
      const found = await harness.services.issues.getByKeyOrId(fixture.actor, key);
      expect(found.key, `${key} did not resolve`).toBe('THREE-1');
    }
  });

  it('does not let an alias reach across tenants', async () => {
    const harness = await createHarness();
    const ours = await createFixture(harness, { slug: 'ours', key: 'OLD' });
    const theirs = await createFixture(harness, { slug: 'theirs', key: 'OTHER' });
    await harness.services.issues.create(ours.actor, issueInput(ours, 'Ours'));
    await harness.services.projects.update(ours.actor, ours.projectId, { key: 'NEW' });

    await expect(harness.services.issues.getByKeyOrId(theirs.actor, 'OLD-1')).rejects.toThrow(/not found/i);
  });
});

describe('two tabs open on the same issue', () => {
  it('refuses the second save with a conflict rather than overwriting the first', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Contended'));

    // Both tabs loaded the same row, so both hold the same updated_at.
    const held = issue.updated_at;

    await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'Saved by the first tab',
      updated_at: held,
    });

    const second = await harness.services.issues
      .update(fixture.actor, issue.id, { summary: 'Saved by the second tab', updated_at: held })
      .catch((error: unknown) => error);

    expect((second as { code?: string }).code).toBe('conflict');
    // The first tab's work is intact — a conflict is a refusal, not a partial write.
    const now = await harness.services.issues.getByKeyOrId(fixture.actor, issue.id);
    expect(now.summary).toBe('Saved by the first tab');
  });

  it('carries the current row with the conflict, so the banner can show both versions', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Contended'));
    const held = issue.updated_at;

    await harness.services.issues.update(fixture.actor, issue.id, { summary: 'Theirs', updated_at: held });
    const conflict = (await harness.services.issues
      .update(fixture.actor, issue.id, { summary: 'Mine', updated_at: held })
      .catch((error: unknown) => error)) as { details?: { current?: { summary?: string }; fields?: string[] } };

    expect(conflict.details?.current?.summary).toBe('Theirs');
    expect(conflict.details?.fields).toContain('summary');
  });

  it('lets a save through when the two tabs edited different fields at different times', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Sequential'));

    const first = await harness.services.issues.update(fixture.actor, issue.id, {
      summary: 'One',
      updated_at: issue.updated_at,
    });
    // The second tab refreshed, so it is holding what the first one wrote.
    const second = await harness.services.issues.update(fixture.actor, issue.id, {
      priority: 'high',
      updated_at: first.updated_at,
    });

    expect(second.summary).toBe('One');
    expect(second.priority).toBe('high');
  });
});

describe('an issue deleted while it is on screen', () => {
  it('answers gone, not not-found, to a caller that was demonstrably holding the row', async () => {
    const harness = await createHarness();
    const fixture = await createFixture(harness);
    const issue = await harness.services.issues.create(fixture.actor, issueInput(fixture, 'Doomed'));
    const held = issue.updated_at;

    await harness.services.issues.delete(fixture.actor, issue.id);

    const error = (await harness.services.issues
      .update(fixture.actor, issue.id, { summary: 'Too late', updated_at: held })
      .catch((caught: unknown) => caught)) as { code?: string };

    // §10: the detail screen closes itself with an explanation on exactly this code.
    expect(error.code).toBe('gone');
  });
});
