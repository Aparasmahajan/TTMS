import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeCursor } from '../repos/cursor.js';
import { IntegrityError, NotFoundError, TenantIsolationError, type RepoTx } from '../repos/types.js';
import type { Actor } from '../services/access.service.js';
import {
  LANES,
  LIVE_DATABASE_URL,
  XLSX_LANE_ENABLED,
  schemaStatements,
  type Lane,
  type OpenAdapter,
} from './adapters.js';

/**
 * The shared repository conformance suite (§3.2), which is what makes §15's "the
 * repository suite passes identically on Excel and Postgres" checkable rather than
 * asserted.
 *
 * Every assertion below runs once per lane — the workbook over a real .xlsx file, the
 * workbook in memory, and the Postgres adapter — through the repository interfaces only.
 * Nothing here may reach for a sheet, a row index or a table name: an assertion that can
 * only be written against one store does not belong in this file, it belongs in that
 * store's own suite.
 *
 * Where the interface does not promise an order, the assertion compares sets. Where it
 * does — order_index, created_at, the id order asked of listByIds — the assertion
 * compares sequences, because that is the part callers actually depend on.
 */

interface Fixture {
  adapter: OpenAdapter;
  tenantId: string;
  actor: Actor;
  projectId: string;
  projectKey: string;
  statusIds: string[];
  typeId: string;
  epicTypeId: string;
  subtaskTypeId: string;
}

let counter = 0;
/** Distinct per fixture: the lanes are opened once and every test brings its own tenant. */
function nextSlug(): string {
  counter += 1;
  return `acme${counter}`;
}

async function createFixture(adapter: OpenAdapter, options: { agile?: boolean } = {}): Promise<Fixture> {
  const { repos, services } = adapter;
  const slug = nextSlug();
  const key = slug.toUpperCase().replace(/[^A-Z0-9]/g, '');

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
    const admin = roles.find((role) => role.key === 'org_admin')!;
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
    adapter,
    tenantId,
    actor,
    projectId: project.id,
    projectKey: project.key,
    statusIds: statuses.map((status) => status.id),
    typeId: types.find((type) => !type.is_epic && !type.is_subtask)!.id,
    epicTypeId: types.find((type) => type.is_epic)!.id,
    subtaskTypeId: types.find((type) => type.is_subtask)!.id,
  };
}

function issueInput(fixture: Fixture, summary: string, over: Record<string, unknown> = {}) {
  return {
    project_id: fixture.projectId,
    type_id: fixture.typeId,
    key: `${fixture.projectKey}-${Math.floor(Math.random() * 1e9)}`,
    summary,
    description: '',
    status_id: fixture.statusIds[0]!,
    resolution: null,
    priority: 'medium' as const,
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
    rank: 'm',
    resolved_at: null,
    watchers: [],
    alias_keys: [],
    ...over,
  };
}

/** Writes through a one-shot unit of work, which every lane supports. */
function write<T>(fixture: Fixture, job: (tx: RepoTx) => Promise<T>): Promise<T> {
  return fixture.adapter.repos.transaction('test', job);
}

function ids(rows: readonly { id: string }[]): string[] {
  return rows.map((row) => row.id).sort();
}

describe.each(LANES)('repository conformance — $name ($detail)', (lane: Lane) => {
  let adapter: OpenAdapter;

  beforeAll(async () => {
    adapter = await lane.open();
  }, 60_000);

  afterAll(async () => {
    await adapter?.close();
  });

  // ---------------------------------------------------------------- tenants

  describe('tenants', () => {
    it('creates, finds by id and by slug, and refuses a duplicate slug', async () => {
      const slug = nextSlug();
      const tenant = await adapter.repos.transaction('t', (tx) =>
        adapter.repos.tenants.create(tx, {
          name: 'Acme',
          slug,
          plan: 'pilot',
          logo_url: null,
          default_role_id: null,
          status: 'active',
        }),
      );

      expect(tenant.id).toBeTruthy();
      expect(tenant.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(await adapter.repos.tenants.findById(tenant.id)).toMatchObject({ slug });
      expect(await adapter.repos.tenants.findBySlug(slug)).toMatchObject({ id: tenant.id });
      expect(await adapter.repos.tenants.findBySlug('no-such-slug')).toBeNull();

      await expect(
        adapter.repos.transaction('t', (tx) =>
          adapter.repos.tenants.create(tx, {
            name: 'Other',
            slug,
            plan: 'pilot',
            logo_url: null,
            default_role_id: null,
            status: 'active',
          }),
        ),
      ).rejects.toBeInstanceOf(IntegrityError);
    });

    it('updates, and refuses to update one that is not there', async () => {
      const fixture = await createFixture(adapter);
      const updated = await write(fixture, (tx) =>
        adapter.repos.tenants.update(fixture.tenantId, tx, { name: 'Renamed', status: 'suspended' }),
      );
      expect(updated).toMatchObject({ name: 'Renamed', status: 'suspended', id: fixture.tenantId });

      await expect(
        write(fixture, (tx) => adapter.repos.tenants.update(randomUUID(), tx, { name: 'x' })),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  // ------------------------------------------------------------------ users

  describe('users', () => {
    it('normalises the email, refuses a duplicate inside the tenant, and allows it across tenants', async () => {
      const one = await createFixture(adapter);
      const two = await createFixture(adapter);

      const created = await write(one, (tx) =>
        adapter.repos.users.create(one.tenantId, tx, {
          email: '  Mixed.Case@Example.COM ',
          password_hash: 'hash',
          display_name: 'Mixed',
          avatar_url: null,
          timezone: 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        }),
      );
      expect(created.email).toBe('mixed.case@example.com');

      await expect(
        write(one, (tx) =>
          adapter.repos.users.create(one.tenantId, tx, {
            email: 'MIXED.CASE@example.com',
            password_hash: 'hash',
            display_name: 'Clash',
            avatar_url: null,
            timezone: 'UTC',
            locale: 'en',
            status: 'active',
            last_login_at: null,
          }),
        ),
      ).rejects.toBeInstanceOf(IntegrityError);

      // The same address in a second organisation is a different person, and legal.
      const elsewhere = await write(two, (tx) =>
        adapter.repos.users.create(two.tenantId, tx, {
          email: 'mixed.case@example.com',
          password_hash: 'hash',
          display_name: 'Namesake',
          avatar_url: null,
          timezone: 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        }),
      );

      const across = await adapter.repos.users.findAllByEmailAcrossTenants('mixed.case@example.com');
      expect(ids(across)).toEqual([created.id, elsewhere.id].sort());
      expect(across.every((user) => user.password_hash === 'hash')).toBe(true);
    });

    it('keeps the password hash out of every read but findWithSecret', async () => {
      const fixture = await createFixture(adapter);
      const user = await write(fixture, (tx) =>
        adapter.repos.users.create(fixture.tenantId, tx, {
          email: 'secret@example.com',
          password_hash: 'top-secret',
          display_name: 'Secret',
          avatar_url: null,
          timezone: 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        }),
      );

      expect(user).not.toHaveProperty('password_hash');
      expect(await adapter.repos.users.findById(fixture.tenantId, user.id)).not.toHaveProperty('password_hash');
      expect((await adapter.repos.users.list(fixture.tenantId)).every((row) => !('password_hash' in row))).toBe(true);
      expect(await adapter.repos.users.findByEmail(fixture.tenantId, 'SECRET@example.com')).toMatchObject({
        id: user.id,
      });

      const withSecret = await adapter.repos.users.findWithSecret(fixture.tenantId, user.id);
      expect(withSecret?.password_hash).toBe('top-secret');
    });

    it('refuses an update that would collide, and allows one that would not', async () => {
      const fixture = await createFixture(adapter);
      const make = (email: string) =>
        write(fixture, (tx) =>
          adapter.repos.users.create(fixture.tenantId, tx, {
            email,
            password_hash: '',
            display_name: email,
            avatar_url: null,
            timezone: 'UTC',
            locale: 'en',
            status: 'active',
            last_login_at: null,
          }),
        );
      const first = await make('one@example.com');
      const second = await make('two@example.com');

      await expect(
        write(fixture, (tx) =>
          adapter.repos.users.update(fixture.tenantId, tx, second.id, { email: 'ONE@example.com' }),
        ),
      ).rejects.toBeInstanceOf(IntegrityError);

      // Setting an address to the one it already holds is not a collision with itself.
      const same = await write(fixture, (tx) =>
        adapter.repos.users.update(fixture.tenantId, tx, first.id, { email: 'One@Example.com', display_name: 'Renamed' }),
      );
      expect(same).toMatchObject({ email: 'one@example.com', display_name: 'Renamed' });
    });
  });

  // ------------------------------------------------------ roles, memberships

  describe('roles and memberships', () => {
    it('refuses a duplicate role key and finds by key', async () => {
      const fixture = await createFixture(adapter);
      const role = await write(fixture, (tx) =>
        adapter.repos.roles.create(fixture.tenantId, tx, {
          key: 'custom',
          name: 'Custom',
          description: '',
          is_system: false,
          permissions: ['issue.create'],
        }),
      );
      expect(role.permissions).toEqual(['issue.create']);
      expect(await adapter.repos.roles.findByKey(fixture.tenantId, 'custom')).toMatchObject({ id: role.id });

      await expect(
        write(fixture, (tx) =>
          adapter.repos.roles.create(fixture.tenantId, tx, {
            key: 'custom',
            name: 'Clash',
            description: '',
            is_system: false,
            permissions: [],
          }),
        ),
      ).rejects.toBeInstanceOf(IntegrityError);

      await write(fixture, (tx) => adapter.repos.roles.delete(fixture.tenantId, tx, role.id));
      expect(await adapter.repos.roles.findById(fixture.tenantId, role.id)).toBeNull();
    });

    it('gives a user one role per scope, replacing rather than duplicating', async () => {
      const fixture = await createFixture(adapter);
      const roles = await adapter.repos.roles.list(fixture.tenantId);
      const member = roles.find((role) => role.key === 'member')!;
      const viewer = roles.find((role) => role.key === 'viewer')!;

      const first = await write(fixture, (tx) =>
        adapter.repos.memberships.create(fixture.tenantId, tx, {
          user_id: fixture.actor.userId,
          project_id: fixture.projectId,
          role_id: member.id,
        }),
      );
      const second = await write(fixture, (tx) =>
        adapter.repos.memberships.create(fixture.tenantId, tx, {
          user_id: fixture.actor.userId,
          project_id: fixture.projectId,
          role_id: viewer.id,
        }),
      );

      expect(second.id).toBe(first.id);
      expect(second.role_id).toBe(viewer.id);

      const forProject = await adapter.repos.memberships.listForProject(fixture.tenantId, fixture.projectId);
      expect(forProject.filter((row) => row.user_id === fixture.actor.userId)).toHaveLength(1);

      // The org-wide grant (project_id null) is a different scope, so it survives.
      const forUser = await adapter.repos.memberships.listForUser(fixture.tenantId, fixture.actor.userId);
      expect(forUser.filter((row) => row.project_id === null)).toHaveLength(1);
      expect(forUser).toHaveLength(2);

      expect(await adapter.repos.memberships.countByRole(fixture.tenantId, viewer.id)).toBe(1);
      await write(fixture, (tx) => adapter.repos.memberships.delete(fixture.tenantId, tx, second.id));
      expect(await adapter.repos.memberships.countByRole(fixture.tenantId, viewer.id)).toBe(0);
    });

    it('keeps an org-wide grant distinguishable from a project grant', async () => {
      // The bug this pins: a blank project_id that decodes to '' instead of null makes
      // an org-wide membership look like a grant on a project named ''.
      const fixture = await createFixture(adapter);
      const orgWide = (await adapter.repos.memberships.listForUser(fixture.tenantId, fixture.actor.userId)).find(
        (row) => row.project_id === null,
      );
      expect(orgWide).toBeDefined();
      expect(orgWide!.project_id).toBeNull();
    });
  });

  // --------------------------------------------------------------- projects

  describe('projects', () => {
    it('upper-cases the key, refuses a duplicate, and finds it case-insensitively', async () => {
      const fixture = await createFixture(adapter);
      const project = await write(fixture, (tx) =>
        adapter.repos.projects.create(fixture.tenantId, tx, {
          key: 'lower',
          name: 'Lower',
          description: '',
          lead_user_id: null,
          features: { agile: false, subtasks: true, timeEstimates: false, parallelSprints: false, wipLimits: false },
          default_assignee: 'unassigned',
          archived: false,
        }),
      );
      expect(project.key).toBe('LOWER');
      expect(project.issue_counter).toBe(0);
      expect(await adapter.repos.projects.findByKey(fixture.tenantId, 'lower')).toMatchObject({ id: project.id });

      await expect(
        write(fixture, (tx) =>
          adapter.repos.projects.create(fixture.tenantId, tx, {
            key: 'LOWER',
            name: 'Clash',
            description: '',
            lead_user_id: null,
            features: { agile: false, subtasks: true, timeEstimates: false, parallelSprints: false, wipLimits: false },
            default_assignee: 'unassigned',
            archived: false,
          }),
        ),
      ).rejects.toBeInstanceOf(IntegrityError);
    });

    it('hides archived projects unless asked, and sorts by key', async () => {
      const fixture = await createFixture(adapter);
      const make = (key: string, archived: boolean) =>
        write(fixture, (tx) =>
          adapter.repos.projects.create(fixture.tenantId, tx, {
            key,
            name: key,
            description: '',
            lead_user_id: null,
            features: { agile: false, subtasks: true, timeEstimates: false, parallelSprints: false, wipLimits: false },
            default_assignee: 'unassigned',
            archived,
          }),
        );
      await make('ZED', false);
      await make('ALPHA', false);
      const archived = await make('OLD', true);

      const visible = await adapter.repos.projects.list(fixture.tenantId);
      expect(visible.map((project) => project.key)).toEqual([...visible.map((p) => p.key)].sort((a, b) => a.localeCompare(b)));
      expect(visible.map((project) => project.key)).not.toContain('OLD');

      const all = await adapter.repos.projects.list(fixture.tenantId, { includeArchived: true });
      expect(all.map((project) => project.id)).toContain(archived.id);
    });

    it('fills in the feature defaults for a project that stored only some of them', async () => {
      const fixture = await createFixture(adapter);
      const project = await write(fixture, (tx) =>
        adapter.repos.projects.create(fixture.tenantId, tx, {
          key: 'PARTIAL',
          name: 'Partial',
          description: '',
          lead_user_id: null,
          // Only one flag written; the rest must come back as the documented defaults.
          features: { agile: true } as never,
          default_assignee: 'unassigned',
          archived: false,
        }),
      );
      const read = await adapter.repos.projects.findById(fixture.tenantId, project.id);
      expect(read!.features).toEqual({
        agile: true,
        subtasks: true,
        timeEstimates: false,
        parallelSprints: false,
        wipLimits: false,
      });
    });

    it('hands out issue numbers from the counter, never from a row count', async () => {
      const fixture = await createFixture(adapter);
      const first = await write(fixture, (tx) =>
        adapter.repos.projects.nextIssueNumber(fixture.tenantId, tx, fixture.projectId),
      );
      const second = await write(fixture, (tx) =>
        adapter.repos.projects.nextIssueNumber(fixture.tenantId, tx, fixture.projectId),
      );
      expect(second).toBe(first + 1);

      // Deleting an issue must not hand its number out again.
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Doomed')),
      );
      await write(fixture, (tx) => adapter.repos.issues.delete(fixture.tenantId, tx, issue.id));
      const third = await write(fixture, (tx) =>
        adapter.repos.projects.nextIssueNumber(fixture.tenantId, tx, fixture.projectId),
      );
      expect(third).toBe(second + 1);

      await expect(
        write(fixture, (tx) => adapter.repos.projects.nextIssueNumber(fixture.tenantId, tx, randomUUID())),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('gives fifty concurrent callers fifty distinct numbers', async () => {
      const fixture = await createFixture(adapter);
      const numbers = await Promise.all(
        Array.from({ length: 50 }, () =>
          write(fixture, (tx) => adapter.repos.projects.nextIssueNumber(fixture.tenantId, tx, fixture.projectId)),
        ),
      );
      expect(new Set(numbers).size).toBe(50);
      expect([...numbers].sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    });
  });

  // ------------------------------------------- issue types, statuses, sprints

  describe('ordered child collections', () => {
    it('returns issue types, statuses and sprints in order_index order', async () => {
      const fixture = await createFixture(adapter);

      await write(fixture, async (tx) => {
        await adapter.repos.issueTypes.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'Last',
          icon_key: 'square',
          color_key: 'neutral',
          is_subtask: false,
          is_epic: false,
          order_index: 99,
        });
        await adapter.repos.issueTypes.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'First',
          icon_key: 'square',
          color_key: 'neutral',
          is_subtask: false,
          is_epic: false,
          order_index: -1,
        });
      });

      const types = await adapter.repos.issueTypes.listForProject(fixture.tenantId, fixture.projectId);
      expect(types.map((type) => type.order_index)).toEqual([...types.map((type) => type.order_index)].sort((a, b) => a - b));
      expect(types[0]!.name).toBe('First');
      expect(types.at(-1)!.name).toBe('Last');

      const statuses = await adapter.repos.statuses.listForProject(fixture.tenantId, fixture.projectId);
      expect(statuses.map((status) => status.order_index)).toEqual(
        [...statuses.map((status) => status.order_index)].sort((a, b) => a - b),
      );

      await write(fixture, async (tx) => {
        await adapter.repos.sprints.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'Second',
          goal: '',
          state: 'future',
          start_date: null,
          end_date: null,
          completed_at: null,
          order_index: 2,
        });
        await adapter.repos.sprints.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'First',
          goal: '',
          state: 'active',
          start_date: '2026-01-01T00:00:00.000Z',
          end_date: null,
          completed_at: null,
          order_index: 1,
        });
      });

      const sprints = await adapter.repos.sprints.listForProject(fixture.tenantId, fixture.projectId);
      expect(sprints.map((sprint) => sprint.name)).toEqual(['First', 'Second']);
      expect((await adapter.repos.sprints.findActive(fixture.tenantId, fixture.projectId)).map((s) => s.name)).toEqual([
        'First',
      ]);
      expect(sprints[0]!.start_date).toBe('2026-01-01T00:00:00.000Z');
    });

    it('round-trips a nullable integer and a nullable timestamp', async () => {
      const fixture = await createFixture(adapter);
      const status = await write(fixture, (tx) =>
        adapter.repos.statuses.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'Capped',
          category: 'in_progress',
          order_index: 50,
          wip_limit: 3,
        }),
      );
      expect(status.wip_limit).toBe(3);

      const cleared = await write(fixture, (tx) =>
        adapter.repos.statuses.update(fixture.tenantId, tx, status.id, { wip_limit: null }),
      );
      expect(cleared.wip_limit).toBeNull();
    });

    it('stores transition arrays and the wildcard from-status', async () => {
      const fixture = await createFixture(adapter);
      const transition = await write(fixture, (tx) =>
        adapter.repos.transitions.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          from_status_id: '*',
          to_status_id: fixture.statusIds[0]!,
          name: 'Reopen',
          allowed_role_keys: ['org_admin', 'lead'],
          required_fields: ['resolution'],
          auto_assign_to_actor: true,
        }),
      );
      expect(transition.from_status_id).toBe('*');
      expect(transition.allowed_role_keys).toEqual(['org_admin', 'lead']);
      expect(transition.auto_assign_to_actor).toBe(true);

      const listed = await adapter.repos.transitions.listForProject(fixture.tenantId, fixture.projectId);
      expect(listed.find((row) => row.id === transition.id)?.required_fields).toEqual(['resolution']);

      await write(fixture, (tx) => adapter.repos.transitions.delete(fixture.tenantId, tx, transition.id));
      expect(
        (await adapter.repos.transitions.listForProject(fixture.tenantId, fixture.projectId)).map((row) => row.id),
      ).not.toContain(transition.id);
    });
  });

  // ----------------------------------------------------------------- issues

  describe('issues', () => {
    it('stamps created_at and updated_at from the unit of work', async () => {
      const fixture = await createFixture(adapter);
      const { issue, now } = await write(fixture, async (tx) => ({
        issue: await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Stamped')),
        now: tx.now,
      }));
      expect(issue.created_at).toBe(now);
      expect(issue.updated_at).toBe(now);

      const updated = await write(fixture, async (tx) => ({
        row: await adapter.repos.issues.update(fixture.tenantId, tx, issue.id, { summary: 'Changed' }),
        now: tx.now,
      }));
      expect(updated.row.summary).toBe('Changed');
      expect(updated.row.updated_at).toBe(updated.now);
      expect(updated.row.created_at).toBe(issue.created_at);
    });

    it('lets a caller keep the timestamp it was holding', async () => {
      // The optimistic-concurrency path renames keys without touching updated_at, so a
      // tab holding the old value is not told it lost a race it never entered.
      const fixture = await createFixture(adapter);
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Held')),
      );
      const held = await write(fixture, (tx) =>
        adapter.repos.issues.update(fixture.tenantId, tx, issue.id, {
          summary: 'Renamed',
          updated_at: issue.updated_at,
        }),
      );
      expect(held.updated_at).toBe(issue.updated_at);
    });

    it('round-trips every awkward column type', async () => {
      const fixture = await createFixture(adapter);
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(
          fixture.tenantId,
          tx,
          issueInput(fixture, 'Typed', {
            description: '=SUM(A1:A2) and a comma, plus a "quote"',
            story_points: 3.5,
            original_estimate_min: 480,
            labels: ['one, with comma', 'two'],
            components: [],
            due_date: '2026-03-01',
            watchers: [fixture.actor.userId],
            resolved_at: null,
          }),
        ),
      );

      const read = (await adapter.repos.issues.findById(fixture.tenantId, issue.id))!;
      expect(read.description).toBe('=SUM(A1:A2) and a comma, plus a "quote"');
      expect(read.story_points).toBe(3.5);
      expect(read.original_estimate_min).toBe(480);
      expect(read.labels).toEqual(['one, with comma', 'two']);
      expect(read.components).toEqual([]);
      // A date column has no time zone: it must not drift by a day either way.
      expect(read.due_date).toBe('2026-03-01');
      expect(read.watchers).toEqual([fixture.actor.userId]);
      expect(read.resolved_at).toBeNull();
    });

    it('resolves a key exactly, and an alias key left behind by a move', async () => {
      const fixture = await createFixture(adapter);
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Moved', { key: 'OLDKEY-7' })),
      );

      expect(await adapter.repos.issues.findByKey(fixture.tenantId, 'OLDKEY-7')).toMatchObject({ id: issue.id });
      expect(await adapter.repos.issues.findByKey(fixture.tenantId, 'oldkey-7')).toMatchObject({ id: issue.id });

      await write(fixture, (tx) =>
        adapter.repos.issues.update(fixture.tenantId, tx, issue.id, {
          key: 'NEWKEY-2',
          alias_keys: ['OLDKEY-7'],
        }),
      );

      expect(await adapter.repos.issues.findByKey(fixture.tenantId, 'NEWKEY-2')).toMatchObject({ id: issue.id });
      expect(await adapter.repos.issues.findByKey(fixture.tenantId, 'OLDKEY-7')).toMatchObject({ id: issue.id });
      expect(await adapter.repos.issues.findByKey(fixture.tenantId, 'NOPE-1')).toBeNull();
    });

    it('returns listByIds in the order asked for, and drops what is not there', async () => {
      const fixture = await createFixture(adapter);
      const a = await write(fixture, (tx) => adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'A')));
      const b = await write(fixture, (tx) => adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'B')));
      const c = await write(fixture, (tx) => adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'C')));

      const listed = await adapter.repos.issues.listByIds(fixture.tenantId, [c.id, randomUUID(), a.id, b.id]);
      expect(listed.map((issue) => issue.summary)).toEqual(['C', 'A', 'B']);
      expect(await adapter.repos.issues.listByIds(fixture.tenantId, [])).toEqual([]);
    });

    it('filters by project, status, sprint, assignee, epic and parent', async () => {
      const fixture = await createFixture(adapter);
      const sprint = await write(fixture, (tx) =>
        adapter.repos.sprints.create(fixture.tenantId, tx, {
          project_id: fixture.projectId,
          name: 'S1',
          goal: '',
          state: 'active',
          start_date: null,
          end_date: null,
          completed_at: null,
          order_index: 1,
        }),
      );
      const epic = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Epic', { type_id: fixture.epicTypeId })),
      );
      const inSprint = await write(fixture, (tx) =>
        adapter.repos.issues.create(
          fixture.tenantId,
          tx,
          issueInput(fixture, 'In sprint', {
            sprint_id: sprint.id,
            assignee_id: fixture.actor.userId,
            epic_id: epic.id,
            status_id: fixture.statusIds[1]!,
          }),
        ),
      );
      const backlog = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Backlog')),
      );
      const subtask = await write(fixture, (tx) =>
        adapter.repos.issues.create(
          fixture.tenantId,
          tx,
          issueInput(fixture, 'Subtask', { type_id: fixture.subtaskTypeId, parent_id: inSprint.id }),
        ),
      );

      const byStatus = await adapter.repos.issues.listForProject(fixture.tenantId, fixture.projectId, {
        statusIds: [fixture.statusIds[1]!],
      });
      expect(ids(byStatus)).toEqual([inSprint.id]);

      const bySprint = await adapter.repos.issues.listForTenant(fixture.tenantId, { sprintIds: [sprint.id] });
      expect(ids(bySprint)).toEqual([inSprint.id]);

      // null in the list means "and the ones with none", which the backlog depends on.
      const sprintOrNone = await adapter.repos.issues.listForTenant(fixture.tenantId, { sprintIds: [sprint.id, null] });
      expect(ids(sprintOrNone)).toEqual(ids([epic, inSprint, backlog, subtask]));

      const unassigned = await adapter.repos.issues.listForTenant(fixture.tenantId, { assigneeIds: [null] });
      expect(ids(unassigned)).toEqual(ids([epic, backlog, subtask]));

      const mine = await adapter.repos.issues.listForTenant(fixture.tenantId, { assigneeIds: [fixture.actor.userId] });
      expect(ids(mine)).toEqual([inSprint.id]);

      // An empty list matches nothing rather than everything.
      expect(await adapter.repos.issues.listForTenant(fixture.tenantId, { statusIds: [] })).toEqual([]);

      expect(ids(await adapter.repos.issues.listByEpic(fixture.tenantId, epic.id))).toEqual([inSprint.id]);
      expect(ids(await adapter.repos.issues.listSubtasks(fixture.tenantId, inSprint.id))).toEqual([subtask.id]);
      expect(ids(await adapter.repos.issues.listBySprint(fixture.tenantId, sprint.id))).toEqual([inSprint.id]);
      expect(await adapter.repos.issues.countForProject(fixture.tenantId, fixture.projectId)).toBe(4);

      expect(ids(await adapter.repos.issues.listForTenant(fixture.tenantId, { parentId: null }))).toEqual(
        ids([epic, inSprint, backlog]),
      );
      expect(ids(await adapter.repos.issues.listForTenant(fixture.tenantId, { epicId: epic.id }))).toEqual([inSprint.id]);
    });

    it('deletes, and reports the row as gone afterwards', async () => {
      const fixture = await createFixture(adapter);
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Temporary')),
      );
      await write(fixture, (tx) => adapter.repos.issues.delete(fixture.tenantId, tx, issue.id));
      expect(await adapter.repos.issues.findById(fixture.tenantId, issue.id)).toBeNull();
      expect(await adapter.repos.issues.findByKey(fixture.tenantId, issue.key)).toBeNull();
    });
  });

  // ------------------------------------------------------------ issue links

  describe('issue links', () => {
    it('lists both directions, refuses to duplicate, and clears an issue in one call', async () => {
      const fixture = await createFixture(adapter);
      const a = await write(fixture, (tx) => adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'A')));
      const b = await write(fixture, (tx) => adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'B')));

      const link = await write(fixture, (tx) =>
        adapter.repos.issueLinks.create(fixture.tenantId, tx, {
          source_issue_id: a.id,
          type: 'blocks',
          target_issue_id: b.id,
          created_by: fixture.actor.userId,
        }),
      );
      const again = await write(fixture, (tx) =>
        adapter.repos.issueLinks.create(fixture.tenantId, tx, {
          source_issue_id: a.id,
          type: 'blocks',
          target_issue_id: b.id,
          created_by: fixture.actor.userId,
        }),
      );
      expect(again.id).toBe(link.id);

      expect(ids(await adapter.repos.issueLinks.listForIssue(fixture.tenantId, a.id))).toEqual([link.id]);
      expect(ids(await adapter.repos.issueLinks.listForIssue(fixture.tenantId, b.id))).toEqual([link.id]);
      expect(await adapter.repos.issueLinks.findById(fixture.tenantId, link.id)).toMatchObject({ type: 'blocks' });

      await write(fixture, (tx) => adapter.repos.issueLinks.deleteForIssue(fixture.tenantId, tx, b.id));
      expect(await adapter.repos.issueLinks.listForIssue(fixture.tenantId, a.id)).toEqual([]);
    });
  });

  // --------------------------------------------------------------- comments

  describe('comments', () => {
    it('orders by creation, hides deleted unless asked, and counts only the living', async () => {
      const fixture = await createFixture(adapter);
      const issue = await write(fixture, (tx) =>
        adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Discussed')),
      );

      // create() stamps created_at from the unit of work — the interface does not even
      // accept one — so the times are set afterwards, deliberately out of order.
      const make = async (body: string, at: string) => {
        const created = await write(fixture, (tx) =>
          adapter.repos.comments.create(fixture.tenantId, tx, {
            issue_id: issue.id,
            author_id: fixture.actor.userId,
            body,
            mentions: [],
            edited_at: null,
            deleted_at: null,
          }),
        );
        return write(fixture, (tx) =>
          adapter.repos.comments.update(fixture.tenantId, tx, created.id, { created_at: at }),
        );
      };

      const third = await make('third', '2026-01-03T00:00:00.000Z');
      const first = await make('first', '2026-01-01T00:00:00.000Z');
      const second = await make('second', '2026-01-02T00:00:00.000Z');
      expect(third.created_at).toBe('2026-01-03T00:00:00.000Z');

      expect((await adapter.repos.comments.listForIssue(fixture.tenantId, issue.id)).map((row) => row.body)).toEqual([
        'first',
        'second',
        'third',
      ]);
      expect(await adapter.repos.comments.countForIssue(fixture.tenantId, issue.id)).toBe(3);

      await write(fixture, (tx) =>
        adapter.repos.comments.update(fixture.tenantId, tx, second.id, { deleted_at: '2026-01-04T00:00:00.000Z' }),
      );

      expect((await adapter.repos.comments.listForIssue(fixture.tenantId, issue.id)).map((row) => row.body)).toEqual([
        'first',
        'third',
      ]);
      expect(
        (await adapter.repos.comments.listForIssue(fixture.tenantId, issue.id, { includeDeleted: true })).map(
          (row) => row.body,
        ),
      ).toEqual(['first', 'second', 'third']);
      expect(await adapter.repos.comments.countForIssue(fixture.tenantId, issue.id)).toBe(2);

      expect(await adapter.repos.comments.findById(fixture.tenantId, first.id)).toMatchObject({ body: 'first' });
      expect(await adapter.repos.comments.findById(fixture.tenantId, third.id)).toMatchObject({ body: 'third' });
    });
  });

  // ---------------------------------------------------------- saved filters

  describe('saved filters', () => {
    it('shows a user their own filters plus the shared ones, by name', async () => {
      const fixture = await createFixture(adapter);
      const other = await write(fixture, (tx) =>
        adapter.repos.users.create(fixture.tenantId, tx, {
          email: 'other@example.com',
          password_hash: '',
          display_name: 'Other',
          avatar_url: null,
          timezone: 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        }),
      );

      const make = (name: string, ownerId: string, shared: boolean) =>
        write(fixture, (tx) =>
          adapter.repos.savedFilters.create(fixture.tenantId, tx, {
            owner_id: ownerId,
            project_id: null,
            name,
            query: { op: 'and', nodes: [{ field: 'status', operator: 'in', value: ['open'] }] },
            columns: ['key', 'summary'],
            shared,
            starred_by: [],
          }),
        );

      await make('zulu', fixture.actor.userId, false);
      await make('alpha', fixture.actor.userId, false);
      const theirsShared = await make('mike', other.id, true);
      const theirsPrivate = await make('bravo', other.id, false);

      const visible = await adapter.repos.savedFilters.listVisibleTo(fixture.tenantId, fixture.actor.userId);
      expect(visible.map((filter) => filter.name)).toEqual(['alpha', 'mike', 'zulu']);
      expect(visible.map((filter) => filter.id)).not.toContain(theirsPrivate.id);

      const shared = visible.find((filter) => filter.id === theirsShared.id)!;
      expect(shared.query).toEqual({ op: 'and', nodes: [{ field: 'status', operator: 'in', value: ['open'] }] });
      expect(shared.columns).toEqual(['key', 'summary']);
    });
  });

  // ---------------------------------------------------------- notifications

  describe('notifications', () => {
    it('lists newest first, filters unread, limits, and marks read', async () => {
      const fixture = await createFixture(adapter);
      // A notification is never updated — the repository has no update method — so the
      // only way to give three of them different times is to create them at different
      // times. The pause is what makes that true on a fast adapter: two rows written
      // inside the same millisecond are a tie, and the interface promises nothing about
      // how a tie is broken.
      const make = async (kind: 'assigned' | 'mentioned' | 'commented') => {
        const created = await write(fixture, (tx) =>
          adapter.repos.notifications.create(fixture.tenantId, tx, {
            user_id: fixture.actor.userId,
            kind,
            issue_id: null,
            actor_id: fixture.actor.userId,
            payload: { note: kind },
            read_at: null,
          }),
        );
        await new Promise((resolve) => setTimeout(resolve, 5));
        return created;
      };

      const oldest = await make('assigned');
      const middle = await make('mentioned');
      const newest = await make('commented');

      const listed = await adapter.repos.notifications.listForUser(fixture.tenantId, fixture.actor.userId);
      expect(listed.map((row) => row.id)).toEqual([newest.id, middle.id, oldest.id]);
      expect(listed[0]!.payload).toEqual({ note: 'commented' });

      expect(
        (await adapter.repos.notifications.listForUser(fixture.tenantId, fixture.actor.userId, { limit: 2 })).map(
          (row) => row.id,
        ),
      ).toEqual([newest.id, middle.id]);

      expect(await adapter.repos.notifications.unreadCount(fixture.tenantId, fixture.actor.userId)).toBe(3);

      const marked = await write(fixture, (tx) =>
        adapter.repos.notifications.markRead(fixture.tenantId, tx, fixture.actor.userId, [oldest.id]),
      );
      expect(marked).toBe(1);
      expect(await adapter.repos.notifications.unreadCount(fixture.tenantId, fixture.actor.userId)).toBe(2);

      // Marking one that is already read counts nothing, so a badge cannot go negative.
      expect(
        await write(fixture, (tx) =>
          adapter.repos.notifications.markRead(fixture.tenantId, tx, fixture.actor.userId, [oldest.id]),
        ),
      ).toBe(0);

      expect(
        (
          await adapter.repos.notifications.listForUser(fixture.tenantId, fixture.actor.userId, { unreadOnly: true })
        ).map((row) => row.id),
      ).toEqual([newest.id, middle.id]);

      expect(
        await write(fixture, (tx) =>
          adapter.repos.notifications.markRead(fixture.tenantId, tx, fixture.actor.userId, 'all'),
        ),
      ).toBe(2);
      expect(await adapter.repos.notifications.unreadCount(fixture.tenantId, fixture.actor.userId)).toBe(0);
    });
  });

  // -------------------------------------------------------------- audit log

  describe('audit log', () => {
    it('filters, paginates by cursor and reports a total', async () => {
      const fixture = await createFixture(adapter);
      const entityId = randomUUID();

      await write(fixture, async (tx) => {
        for (let index = 0; index < 25; index++) {
          await adapter.repos.audit.append(fixture.tenantId, tx, {
            actor_id: fixture.actor.userId,
            entity: 'issue',
            entity_id: entityId,
            action: 'update',
            field: index % 2 === 0 ? 'summary' : 'status_id',
            old_value: `old-${index}`,
            new_value: `new-${index}`,
            at: `2026-02-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
          });
        }
      });

      const first = await adapter.repos.audit.query(fixture.tenantId, { entity: 'issue' }, null, 10);
      expect(first.total).toBe(25);
      expect(first.items).toHaveLength(10);
      expect(first.nextCursor).toBe(encodeCursor(10));
      // Newest first.
      expect(first.items[0]!.at > first.items[9]!.at).toBe(true);

      const second = await adapter.repos.audit.query(fixture.tenantId, { entity: 'issue' }, first.nextCursor, 10);
      expect(second.items).toHaveLength(10);
      expect(ids(second.items).some((id) => ids(first.items).includes(id))).toBe(false);

      const last = await adapter.repos.audit.query(fixture.tenantId, { entity: 'issue' }, second.nextCursor, 10);
      expect(last.items).toHaveLength(5);
      expect(last.nextCursor).toBeNull();

      const byField = await adapter.repos.audit.query(fixture.tenantId, { field: 'summary' }, null, 100);
      expect(byField.total).toBe(13);

      const window = await adapter.repos.audit.query(
        fixture.tenantId,
        { from: '2026-02-05T00:00:00.000Z', to: '2026-02-07T00:00:00.000Z' },
        null,
        100,
      );
      expect(window.total).toBe(3);

      const forEntity = await adapter.repos.audit.listForEntity(fixture.tenantId, 'issue', entityId);
      expect(forEntity).toHaveLength(25);
      // Oldest first: the activity feed reads downwards.
      expect(forEntity[0]!.at < forEntity.at(-1)!.at).toBe(true);

      expect(await adapter.repos.audit.query(fixture.tenantId, { entity: 'nothing' }, null, 10)).toMatchObject({
        items: [],
        total: 0,
        nextCursor: null,
      });
    });
  });

  // -------------------------------------------------------- tenant isolation

  describe('tenant isolation', () => {
    it('never lets a read cross a tenant, even with a valid foreign id', async () => {
      const one = await createFixture(adapter);
      const two = await createFixture(adapter);

      const theirs = await write(two, (tx) => adapter.repos.issues.create(two.tenantId, tx, issueInput(two, 'Theirs')));

      expect(await adapter.repos.issues.findById(one.tenantId, theirs.id)).toBeNull();
      expect(await adapter.repos.issues.findByKey(one.tenantId, theirs.key)).toBeNull();
      expect(await adapter.repos.issues.listByIds(one.tenantId, [theirs.id])).toEqual([]);
      expect(await adapter.repos.projects.findById(one.tenantId, two.projectId)).toBeNull();
      expect(ids(await adapter.repos.issues.listForTenant(one.tenantId))).not.toContain(theirs.id);
      expect(await adapter.repos.issues.countForProject(one.tenantId, two.projectId)).toBe(0);
    });

    it('refuses a write aimed at a row belonging to another tenant', async () => {
      const one = await createFixture(adapter);
      const two = await createFixture(adapter);
      const theirs = await write(two, (tx) => adapter.repos.issues.create(two.tenantId, tx, issueInput(two, 'Theirs')));

      await expect(
        write(one, (tx) => adapter.repos.issues.update(one.tenantId, tx, theirs.id, { summary: 'Stolen' })),
      ).rejects.toBeInstanceOf(TenantIsolationError);

      // A delete aimed across tenants is a no-op rather than an error — there is nothing
      // there as far as this tenant is concerned — but it must not delete anything.
      await write(one, (tx) => adapter.repos.issues.delete(one.tenantId, tx, theirs.id));
      expect(await adapter.repos.issues.findById(two.tenantId, theirs.id)).not.toBeNull();
    });

    it('does not let a patch move a row to another tenant', async () => {
      const one = await createFixture(adapter);
      const two = await createFixture(adapter);
      const mine = await write(one, (tx) => adapter.repos.issues.create(one.tenantId, tx, issueInput(one, 'Mine')));

      const patched = await write(one, (tx) =>
        adapter.repos.issues.update(one.tenantId, tx, mine.id, { tenant_id: two.tenantId } as never),
      );
      expect(patched.tenant_id).toBe(one.tenantId);
    });

    it('allows the same project key and the same email in two tenants', async () => {
      const one = await createFixture(adapter);
      const two = await createFixture(adapter);

      const make = (fixture: Fixture) =>
        write(fixture, (tx) =>
          adapter.repos.projects.create(fixture.tenantId, tx, {
            key: 'SHARED',
            name: 'Shared key',
            description: '',
            lead_user_id: null,
            features: { agile: false, subtasks: true, timeEstimates: false, parallelSprints: false, wipLimits: false },
            default_assignee: 'unassigned',
            archived: false,
          }),
        );

      const first = await make(one);
      const second = await make(two);
      expect(first.id).not.toBe(second.id);
      expect(await adapter.repos.projects.findByKey(one.tenantId, 'SHARED')).toMatchObject({ id: first.id });
      expect(await adapter.repos.projects.findByKey(two.tenantId, 'SHARED')).toMatchObject({ id: second.id });
    });
  });

  // ------------------------------------------------------------ transactions

  describe('units of work', () => {
    it('stamps one `now` for everything a single job writes', async () => {
      const fixture = await createFixture(adapter);
      const { a, b, now } = await write(fixture, async (tx) => ({
        a: await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'A')),
        b: await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'B')),
        now: tx.now,
      }));
      expect(a.created_at).toBe(now);
      expect(b.created_at).toBe(now);
    });

    it('sees its own earlier writes before it commits', async () => {
      const fixture = await createFixture(adapter);
      const seen = await write(fixture, async (tx) => {
        const created = await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Uncommitted'));
        return adapter.repos.issues.findById(fixture.tenantId, created.id);
      });
      expect(seen).toMatchObject({ summary: 'Uncommitted' });
    });

    it('leaves nothing behind when a job throws part-way through', async () => {
      const fixture = await createFixture(adapter);
      const before = await adapter.repos.issues.countForProject(fixture.tenantId, fixture.projectId);

      await expect(
        write(fixture, async (tx) => {
          await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Doomed one'));
          await adapter.repos.issues.create(fixture.tenantId, tx, issueInput(fixture, 'Doomed two'));
          throw new Error('deliberate');
        }),
      ).rejects.toThrow('deliberate');

      expect(await adapter.repos.issues.countForProject(fixture.tenantId, fixture.projectId)).toBe(before);
    });
  });
});

// ------------------------------------------------------------ the suite itself

describe('conformance suite', () => {
  it('runs over both adapters, and says what each lane ran against', () => {
    // A lane that quietly stops running would turn this file into decoration, so the
    // two that are always on are named, and the opt-in one is named as opt-in.
    expect(LANES.map((lane) => lane.name)).toEqual(
      XLSX_LANE_ENABLED ? ['memory', 'excel', 'sql'] : ['memory', 'sql'],
    );
    const sql = LANES.find((lane) => lane.name === 'sql')!;
    if (LIVE_DATABASE_URL) {
      expect(sql.detail).toContain('SqlRepositories over postgres');
    } else {
      // pg-mem proves the statements and their semantics, not isolation or locking.
      // Set DATABASE_URL (or CONFORMANCE_DATABASE_URL) to run the same lane for real.
      expect(sql.detail).toBe('SqlRepositories over pg-mem');
    }
  });

  it('can still split schema.sql into statements', async () => {
    const statements = await schemaStatements();
    expect(statements.length).toBeGreaterThan(20);
    expect(statements.filter((statement) => /^CREATE TABLE/i.test(statement))).toHaveLength(17);
    expect(statements.some((statement) => statement.includes(';'))).toBe(false);
  });
});
