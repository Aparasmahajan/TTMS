import { describe, expect, it } from 'vitest';
import { createFixture, createHarness, issueInput } from './helpers.js';

/**
 * Spec 5.1 — seed two tenants and prove nothing leaks across them.
 */
describe('tenant isolation', () => {
  it('no repository read returns another tenant’s rows', async () => {
    const harness = await createHarness();
    const a = await createFixture(harness, { slug: 'alpha', key: 'ALPHA' });
    const b = await createFixture(harness, { slug: 'beta', key: 'BETA' });
    const { repos } = harness;

    const issueA = await harness.services.issues.create(a.actor, issueInput(a, 'Alpha only'));
    const issueB = await harness.services.issues.create(b.actor, issueInput(b, 'Beta only'));

    expect(await repos.issues.findById(b.tenantId, issueA.id)).toBeNull();
    expect(await repos.issues.findById(a.tenantId, issueB.id)).toBeNull();

    expect((await repos.issues.listForTenant(a.tenantId)).map((i) => i.id)).toEqual([issueA.id]);
    expect((await repos.issues.listForTenant(b.tenantId)).map((i) => i.id)).toEqual([issueB.id]);

    expect(await repos.projects.findById(a.tenantId, b.projectId)).toBeNull();
    expect(await repos.users.findById(a.tenantId, b.actor.userId)).toBeNull();
    expect(await repos.issues.findByKey(a.tenantId, issueB.key)).toBeNull();
  });

  it('two tenants may legally use the same project key, and lookups stay separate', async () => {
    const harness = await createHarness();
    const a = await createFixture(harness, { slug: 'one', key: 'OPS' });
    const b = await createFixture(harness, { slug: 'two', key: 'OPS' });

    expect(a.projectKey).toBe('OPS');
    expect(b.projectKey).toBe('OPS');

    const projectA = await harness.repos.projects.findByKey(a.tenantId, 'OPS');
    const projectB = await harness.repos.projects.findByKey(b.tenantId, 'OPS');
    expect(projectA?.id).toBe(a.projectId);
    expect(projectB?.id).toBe(b.projectId);
    expect(projectA?.id).not.toBe(projectB?.id);
  });

  it('the same email in two tenants is two separate accounts', async () => {
    const harness = await createHarness();
    const a = await createFixture(harness, { slug: 'x1', key: 'XA' });
    const b = await createFixture(harness, { slug: 'x2', key: 'XB' });

    const shared = 'shared@example.com';
    for (const tenantId of [a.tenantId, b.tenantId]) {
      await harness.repos.transaction('seed-shared', (tx) =>
        harness.repos.users.create(tenantId, tx, {
          email: shared,
          password_hash: 'x',
          display_name: 'Shared',
          avatar_url: null,
          timezone: 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        }),
      );
    }

    const found = await harness.repos.users.findAllByEmailAcrossTenants(shared);
    expect(found).toHaveLength(2);
    expect(new Set(found.map((u) => u.tenant_id))).toEqual(new Set([a.tenantId, b.tenantId]));
    expect(new Set(found.map((u) => u.id)).size).toBe(2);
  });

  it('a service call cannot reach across tenants even with a valid id', async () => {
    const harness = await createHarness();
    const a = await createFixture(harness, { slug: 'p1', key: 'PA' });
    const b = await createFixture(harness, { slug: 'p2', key: 'PB' });

    const issueB = await harness.services.issues.create(b.actor, issueInput(b, 'Theirs'));

    await expect(harness.services.issues.getByKeyOrId(a.actor, issueB.id)).rejects.toMatchObject({
      code: 'not_found',
    });
    // An org-wide role grants project.view across that actor's own tenant, so the
    // thing that stops this is the repository refusing the id — a 404, not a 403.
    await expect(harness.services.projects.get(a.actor, b.projectId)).rejects.toMatchObject({
      code: 'not_found',
    });
  });
});
