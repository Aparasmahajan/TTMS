import { loadConfig, type Config } from '../config.js';
import { ExcelRepositories } from '../repos/excel/repositories.js';
import type { Repositories } from '../repos/types.js';
import { createServices, type Services } from '../runtime.js';
import type { Actor } from '../services/access.service.js';
import { MemoryDriver } from '../workbook/memory-driver.js';
import { WorkbookStore } from '../workbook/store.js';

/**
 * Test harness. The memory driver stands in for the file so the suite exercises the
 * real cache, the real write queue and the real repositories without touching disk.
 */

export interface Harness {
  store: WorkbookStore;
  driver: MemoryDriver;
  repos: Repositories;
  services: Services;
  config: Config;
}

export async function createHarness(): Promise<Harness> {
  const config = { ...loadConfig({ JWT_SECRET: 'test-secret-value-0123456789' }), bcryptCost: 4 };
  const driver = new MemoryDriver();
  const store = new WorkbookStore({ driver, watchExternalChanges: false });
  await store.boot();
  const repos = new ExcelRepositories(store);
  return { store, driver, repos, services: createServices(repos, config), config };
}

export interface Fixture {
  harness: Harness;
  tenantId: string;
  actor: Actor;
  projectId: string;
  projectKey: string;
  statusIds: string[];
  typeId: string;
}

/** A tenant with one Org Admin and one project on the default workflow. */
export async function createFixture(
  harness: Harness,
  options: { slug?: string; key?: string; agile?: boolean } = {},
): Promise<Fixture> {
  const { repos, services } = harness;
  const slug = options.slug ?? 'acme';
  const key = options.key ?? 'ACME';

  const { tenantId, userId, email } = await repos.transaction('fixture', async (tx) => {
    const tenant = await repos.tenants.create(tx, {
      name: slug,
      slug,
      plan: 'pilot',
      logo_url: null,
      default_role_id: null,
      status: 'active',
    });
    const roles = await services.auth.seedSystemRoles(tenant.id, tx);
    const admin = roles.find((r) => r.key === 'org_admin')!;
    const user = await repos.users.create(tenant.id, tx, {
      email: `admin@${slug}.example`,
      password_hash: '',
      display_name: 'Admin',
      avatar_url: null,
      timezone: 'UTC',
      locale: 'en',
      status: 'active',
      last_login_at: null,
    });
    await repos.memberships.create(tenant.id, tx, {
      user_id: user.id,
      project_id: null,
      role_id: admin.id,
    });
    return { tenantId: tenant.id, userId: user.id, email: user.email };
  });

  const actor: Actor = { tenantId, userId, email, displayName: 'Admin' };

  const project = await services.projects.create(actor, {
    key,
    name: `${slug} project`,
    description: '',
    lead_user_id: userId,
    features: { agile: options.agile ?? true },
    default_assignee: 'unassigned',
  });

  const statuses = await repos.statuses.listForProject(tenantId, project.id);
  const types = await repos.issueTypes.listForProject(tenantId, project.id);

  return {
    harness,
    tenantId,
    actor,
    projectId: project.id,
    projectKey: project.key,
    statusIds: statuses.map((s) => s.id),
    typeId: types.find((t) => !t.is_epic && !t.is_subtask)!.id,
  };
}

export function issueInput(fixture: Fixture, summary: string) {
  return {
    project_id: fixture.projectId,
    type_id: fixture.typeId,
    summary,
    description: '',
    assignee_id: null,
    priority: 'medium' as const,
    labels: [],
    components: [],
    sprint_id: null,
    epic_id: null,
    parent_id: null,
    story_points: null,
    original_estimate_min: null,
    due_date: null,
  };
}
