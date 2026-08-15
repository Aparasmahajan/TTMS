import bcrypt from 'bcryptjs';
import {
  DEFAULT_FEATURES,
  DEFAULT_RESOLUTIONS,
  initialRanks,
  type Issue,
  type IssuePriority,
  type Project,
  type Status,
  type User,
} from '@ttms/shared';
import type { Repositories, RepoTx } from '../repos/types.js';
import { AccessService } from '../services/access.service.js';
import { AuditService } from '../services/audit.service.js';
import { AuthService } from '../services/auth.service.js';
import { ProjectService } from '../services/project.service.js';
import { loadConfig } from '../config.js';

/**
 * The demo workbook. Deterministic with a fixed seed, so tests can rely on it:
 * 2 tenants · 8 users each · 3 projects per tenant (agile on, agile off, archived)
 * · custom workflows differing per project · 4 sprints · ~120 issues · epics with
 * children · subtasks · blocking links · 200 comments · a populated audit log.
 */

/** Mulberry32 — small, fast, and reproducible across platforms. */
function makeRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SEED = 20260101;
export const SEED_PASSWORD = 'password123';

export interface SeedResult {
  tenants: { id: string; name: string; slug: string }[];
  users: { email: string; password: string; tenant: string; role: string }[];
  issueCount: number;
  commentCount: number;
}

const FIRST_NAMES = ['Ada', 'Rune', 'Ines', 'Kofi', 'Mira', 'Tomas', 'Yuki', 'Nadia', 'Oskar', 'Priya', 'Sasha', 'Leif'];
const LAST_NAMES = ['Blomqvist', 'Okonkwo', 'Vasquez', 'Lindqvist', 'Haddad', 'Novak', 'Tanaka', 'Sorensen'];

const TASK_VERBS = ['Fix', 'Add', 'Refactor', 'Investigate', 'Document', 'Migrate', 'Harden', 'Remove', 'Tune', 'Instrument'];
const TASK_NOUNS = [
  'the export pipeline',
  'session refresh handling',
  'the invoice reconciliation job',
  'audit log retention',
  'the onboarding wizard',
  'workbook flush latency',
  'the permission matrix screen',
  'search ranking',
  'the notification digest',
  'stale cache invalidation',
  'the rate limiter',
  'timezone handling in reports',
];
const LABELS = ['backend', 'frontend', 'infra', 'security', 'ux', 'tech-debt', 'customer', 'regression'];
const COMPONENTS = ['API', 'Web', 'Storage', 'Auth', 'Reporting'];
const PRIORITIES: IssuePriority[] = ['highest', 'high', 'medium', 'medium', 'low', 'lowest'];

const COMMENT_BODIES = [
  'Reproduced on the pilot workbook — the flush lands but the banner stays up for a few seconds after.',
  'I had a look at this. The rank string is being recomputed on every render, which is why the drag feels sticky.',
  'Blocked until the workflow change lands. Moving to the next sprint unless someone objects.',
  'Added a note in the runbook. The restore path needs the backup directory to be writable by the service account.',
  'Confirmed with the ops team: they open the workbook read-only, so the lock we saw came from a stale Excel session.',
  'This duplicates the earlier report, but the reproduction here is much better so let us keep this one.',
  'Tested with 500 cards in one column — virtualisation holds up, but the swimlane header needs a sticky offset.',
  'Left a comment on the parent issue. The estimate looks optimistic given the migration work.',
];

export async function seedWorkbook(repos: Repositories): Promise<SeedResult> {
  const random = makeRandom(SEED);
  const config = loadConfig();
  const access = new AccessService(repos);
  const audit = new AuditService(repos);
  const auth = new AuthService(repos, access, config);
  const projects = new ProjectService(repos, access, audit);

  // Cost 4 keeps the seed fast; real users are hashed at the configured cost.
  const passwordHash = await bcrypt.hash(SEED_PASSWORD, 4);

  const result: SeedResult = { tenants: [], users: [], issueCount: 0, commentCount: 0 };

  const tenantSpecs = [
    { name: 'Northwind Logistics', slug: 'northwind' },
    { name: 'Cobalt Analytics', slug: 'cobalt' },
  ];

  let issueCount = 0;
  let commentCount = 0;

  for (const [tenantIndex, spec] of tenantSpecs.entries()) {
    await repos.transaction(`seed.tenant.${spec.slug}`, async (tx) => {
      const tenant = await repos.tenants.create(tx, {
        name: spec.name,
        slug: spec.slug,
        plan: 'pilot',
        logo_url: null,
        default_role_id: null,
        status: 'active',
      });
      result.tenants.push({ id: tenant.id, name: tenant.name, slug: tenant.slug });

      const roles = await auth.seedSystemRoles(tenant.id, tx);
      const roleByKey = new Map(roles.map((r) => [r.key, r]));

      // Eight users with a spread of roles.
      const roleSpread = [
        'org_admin',
        'org_admin',
        'project_lead',
        'project_lead',
        'member',
        'member',
        'contributor',
        'viewer',
      ] as const;

      const users: User[] = [];
      for (const [index, roleKey] of roleSpread.entries()) {
        const first = FIRST_NAMES[(tenantIndex * 8 + index) % FIRST_NAMES.length]!;
        const last = LAST_NAMES[(tenantIndex * 3 + index) % LAST_NAMES.length]!;
        const displayName = `${first} ${last}`;
        const email = `${first.toLowerCase()}.${last.toLowerCase()}@${spec.slug}.example`;
        const user = await repos.users.create(tenant.id, tx, {
          email,
          password_hash: passwordHash,
          display_name: displayName,
          avatar_url: null,
          timezone: index % 3 === 0 ? 'Europe/Stockholm' : 'UTC',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        });
        users.push(user);
        await repos.memberships.create(tenant.id, tx, {
          user_id: user.id,
          project_id: null,
          role_id: roleByKey.get(roleKey)!.id,
        });
        result.users.push({ email, password: SEED_PASSWORD, tenant: spec.name, role: roleKey });
      }

      // One user deliberately belongs to both tenants, to exercise the tenant switcher.
      if (tenantIndex === 1) {
        const shared = await repos.users.create(tenant.id, tx, {
          email: 'ada.blomqvist@northwind.example',
          password_hash: passwordHash,
          display_name: 'Ada Blomqvist',
          avatar_url: null,
          timezone: 'Europe/Stockholm',
          locale: 'en',
          status: 'active',
          last_login_at: null,
        });
        users.push(shared);
        await repos.memberships.create(tenant.id, tx, {
          user_id: shared.id,
          project_id: null,
          role_id: roleByKey.get('member')!.id,
        });
      }

      const projectSpecs = [
        { key: 'OPS', name: 'Platform Operations', agile: true, archived: false },
        { key: 'SUP', name: 'Customer Support', agile: false, archived: false },
        { key: 'LEG', name: 'Legacy Migration', agile: true, archived: true },
      ];

      for (const [projectIndex, projectSpec] of projectSpecs.entries()) {
        const lead = users[2 + (projectIndex % 2)]!;
        const project = await repos.projects.create(tenant.id, tx, {
          key: projectSpec.key,
          name: projectSpec.name,
          description: `${projectSpec.name} for ${spec.name}.`,
          lead_user_id: lead.id,
          features: {
            ...DEFAULT_FEATURES,
            agile: projectSpec.agile,
            wipLimits: projectIndex === 0,
            timeEstimates: projectIndex === 1,
          },
          default_assignee: projectIndex === 1 ? 'lead' : 'unassigned',
          archived: projectSpec.archived,
        });

        const statuses = await seedProjectWorkflow(repos, tenant.id, tx, project, projectIndex);
        const types = await projects.seedIssueTypes(tenant.id, tx, project.id);
        const epicType = types.find((t) => t.is_epic)!;
        const subtaskType = types.find((t) => t.is_subtask)!;
        const normalTypes = types.filter((t) => !t.is_epic && !t.is_subtask);

        // Everyone gets a project membership so the board is populated with real people.
        for (const [index, user] of users.entries()) {
          const key = index < 2 ? 'project_lead' : index < 6 ? 'member' : 'contributor';
          await repos.memberships.create(tenant.id, tx, {
            user_id: user.id,
            project_id: project.id,
            role_id: roleByKey.get(key)!.id,
          });
        }

        // Sprints: one closed, one active, two future — on the agile projects only.
        const sprints: { id: string; state: string }[] = [];
        if (projectSpec.agile) {
          const sprintSpecs = [
            { name: `${projectSpec.key} Sprint 1`, state: 'closed' as const, offset: -28 },
            { name: `${projectSpec.key} Sprint 2`, state: 'active' as const, offset: -7 },
            { name: `${projectSpec.key} Sprint 3`, state: 'future' as const, offset: 7 },
            { name: `${projectSpec.key} Sprint 4`, state: 'future' as const, offset: 21 },
          ];
          for (const [index, sprintSpec] of sprintSpecs.entries()) {
            const start = new Date(Date.parse('2026-06-01T09:00:00.000Z') + sprintSpec.offset * 86_400_000);
            const end = new Date(start.getTime() + 14 * 86_400_000);
            const sprint = await repos.sprints.create(tenant.id, tx, {
              project_id: project.id,
              name: sprintSpec.name,
              goal: index === 1 ? 'Cut flush latency and finish the permission matrix.' : '',
              state: sprintSpec.state,
              start_date: sprintSpec.state === 'future' ? null : start.toISOString(),
              end_date: sprintSpec.state === 'future' ? null : end.toISOString(),
              completed_at: sprintSpec.state === 'closed' ? end.toISOString() : null,
              order_index: index,
            });
            sprints.push({ id: sprint.id, state: sprint.state });
          }
        }

        // Epics, then the issues that hang off them.
        const epics: Issue[] = [];
        if (projectSpec.agile) {
          for (const epicName of ['Storage hardening', 'Permissions overhaul', 'Reporting v1']) {
            const number = await repos.projects.nextIssueNumber(tenant.id, tx, project.id);
            const epic = await repos.issues.create(tenant.id, tx, {
              project_id: project.id,
              key: `${project.key}-${number}`,
              type_id: epicType.id,
              summary: epicName,
              description: `Umbrella work for ${epicName.toLowerCase()}.`,
              status_id: statuses[0]!.id,
              resolution: null,
              priority: 'high',
              assignee_id: lead.id,
              reporter_id: lead.id,
              sprint_id: null,
              parent_id: null,
              epic_id: null,
              story_points: null,
              original_estimate_min: null,
              labels: [],
              components: [],
              due_date: null,
              rank: initialRanks(3)[epics.length] ?? 'm',
              resolved_at: null,
              watchers: [lead.id],
              alias_keys: [],
            });
            epics.push(epic);
            issueCount++;
          }
        }

        const perProject = projectIndex === 2 ? 12 : 24;
        const ranks = initialRanks(perProject + 8);
        const created: Issue[] = [];

        for (let i = 0; i < perProject; i++) {
          const number = await repos.projects.nextIssueNumber(tenant.id, tx, project.id);
          const status = statuses[Math.floor(random() * statuses.length)]!;
          const assignee = random() < 0.2 ? null : users[Math.floor(random() * users.length)]!.id;
          const sprint =
            projectSpec.agile && random() < 0.7
              ? sprints[Math.floor(random() * sprints.length)]!.id
              : null;
          const isDone = status.category === 'done';

          const issue = await repos.issues.create(tenant.id, tx, {
            project_id: project.id,
            key: `${project.key}-${number}`,
            type_id: normalTypes[Math.floor(random() * normalTypes.length)]!.id,
            summary: `${pick(random, TASK_VERBS)} ${pick(random, TASK_NOUNS)}`,
            description: descriptionFor(random),
            status_id: status.id,
            resolution: isDone ? pick(random, [...DEFAULT_RESOLUTIONS]) : null,
            priority: pick(random, PRIORITIES),
            assignee_id: assignee,
            reporter_id: users[Math.floor(random() * users.length)]!.id,
            sprint_id: sprint,
            parent_id: null,
            epic_id: epics.length > 0 && random() < 0.6 ? pick(random, epics).id : null,
            story_points: projectSpec.agile ? pick(random, [1, 2, 3, 5, 8, 13, null]) : null,
            original_estimate_min: projectIndex === 1 ? pick(random, [30, 60, 120, 240]) : null,
            labels: random() < 0.7 ? uniquePicks(random, LABELS, 1 + Math.floor(random() * 2)) : [],
            components: random() < 0.5 ? uniquePicks(random, COMPONENTS, 1) : [],
            due_date: random() < 0.25 ? '2026-09-15' : null,
            rank: ranks[i]!,
            resolved_at: isDone ? '2026-07-20T10:00:00.000Z' : null,
            watchers: [],
            alias_keys: [],
          });
          created.push(issue);
          issueCount++;

          // A history the activity feed and the burndown can actually read.
          await audit.record(tenant.id, tx, {
            actorId: issue.reporter_id,
            entity: 'issue',
            entityId: issue.id,
            action: 'created',
          });
          if (isDone) {
            await audit.record(tenant.id, tx, {
              actorId: issue.reporter_id,
              entity: 'issue',
              entityId: issue.id,
              action: 'transitioned',
              changes: [{ field: 'status_id', from: statuses[0]!.name, to: status.name }],
            });
          }
        }

        // Subtasks on a handful of parents.
        for (const parent of created.slice(0, 4)) {
          for (let s = 0; s < 2; s++) {
            const number = await repos.projects.nextIssueNumber(tenant.id, tx, project.id);
            await repos.issues.create(tenant.id, tx, {
              project_id: project.id,
              key: `${project.key}-${number}`,
              type_id: subtaskType.id,
              summary: `${pick(random, ['Write tests for', 'Review', 'Deploy'])} ${parent.summary.toLowerCase()}`,
              description: '',
              status_id: statuses[s % statuses.length]!.id,
              resolution: null,
              priority: 'medium',
              assignee_id: parent.assignee_id,
              reporter_id: parent.reporter_id,
              sprint_id: parent.sprint_id,
              parent_id: parent.id,
              epic_id: parent.epic_id,
              story_points: null,
              original_estimate_min: null,
              labels: [],
              components: [],
              due_date: null,
              rank: ranks[perProject + s]!,
              resolved_at: null,
              watchers: [],
              alias_keys: [],
            });
            issueCount++;
          }
        }

        // Blocking links between a few pairs.
        for (let i = 0; i + 1 < Math.min(created.length, 6); i += 2) {
          await repos.issueLinks.create(tenant.id, tx, {
            source_issue_id: created[i]!.id,
            type: 'blocks',
            target_issue_id: created[i + 1]!.id,
            created_by: lead.id,
          });
        }

        // Comments, spread across the project's issues.
        const commentTarget = projectIndex === 2 ? 20 : 40;
        for (let i = 0; i < commentTarget; i++) {
          const issue = created[Math.floor(random() * created.length)]!;
          const author = users[Math.floor(random() * users.length)]!;
          await repos.comments.create(tenant.id, tx, {
            issue_id: issue.id,
            author_id: author.id,
            body: pick(random, COMMENT_BODIES),
            mentions: random() < 0.25 ? [users[Math.floor(random() * users.length)]!.id] : [],
            edited_at: null,
            deleted_at: null,
          });
          commentCount++;
        }

        // A shared saved filter per tenant, so the list view opens with something useful.
        if (projectIndex === 0) {
          await repos.savedFilters.create(tenant.id, tx, {
            owner_id: lead.id,
            project_id: project.id,
            name: 'My open issues',
            query: {
              where: {
                op: 'and',
                nodes: [
                  { op: 'cmp', field: 'assignee', comparator: '=', value: { kind: 'function', name: 'currentUser' } },
                  { op: 'cmp', field: 'statusCategory', comparator: '!=', value: { kind: 'literal', value: 'done' } },
                ],
              },
              orderBy: [{ field: 'updated', direction: 'desc' }],
            },
            columns: ['key', 'type', 'summary', 'status', 'assignee', 'priority', 'updated'],
            shared: true,
            starred_by: [lead.id],
          });
        }
      }
    });
  }

  result.issueCount = issueCount;
  result.commentCount = commentCount;
  return result;
}

/** Each project gets a workflow of its own, so the workflow editor has something to show. */
async function seedProjectWorkflow(
  repos: Repositories,
  tenantId: string,
  tx: RepoTx,
  project: Project,
  projectIndex: number,
): Promise<Status[]> {
  const templates = [
    [
      { name: 'Backlog', category: 'todo' as const, wip: null },
      { name: 'Ready', category: 'todo' as const, wip: null },
      { name: 'In Progress', category: 'in_progress' as const, wip: 3 },
      { name: 'In Review', category: 'in_progress' as const, wip: 2 },
      { name: 'Done', category: 'done' as const, wip: null },
    ],
    [
      { name: 'New', category: 'todo' as const, wip: null },
      { name: 'Working', category: 'in_progress' as const, wip: null },
      { name: 'Waiting on Customer', category: 'in_progress' as const, wip: null },
      { name: 'Resolved', category: 'done' as const, wip: null },
    ],
    [
      { name: 'Identified', category: 'todo' as const, wip: null },
      { name: 'Migrating', category: 'in_progress' as const, wip: null },
      { name: 'Verified', category: 'done' as const, wip: null },
    ],
  ];
  const template = templates[projectIndex % templates.length]!;

  const statuses: Status[] = [];
  for (const [index, item] of template.entries()) {
    statuses.push(
      await repos.statuses.create(tenantId, tx, {
        project_id: project.id,
        name: item.name,
        category: item.category,
        order_index: index,
        wip_limit: item.wip,
      }),
    );
  }

  const done = statuses.find((s) => s.category === 'done')!;
  for (const from of statuses) {
    for (const to of statuses) {
      if (from.id === to.id) continue;
      await repos.transitions.create(tenantId, tx, {
        project_id: project.id,
        from_status_id: from.id,
        to_status_id: to.id,
        name: to.name,
        allowed_role_keys: [],
        // Entering a done status always needs a resolution; stating it here makes the
        // requirement visible in the workflow editor too.
        required_fields: to.id === done.id ? ['resolution'] : [],
        auto_assign_to_actor: to.category === 'in_progress' && from.category === 'todo',
      });
    }
  }
  // A global reopen, to exercise the wildcard.
  await repos.transitions.create(tenantId, tx, {
    project_id: project.id,
    from_status_id: '*',
    to_status_id: statuses[0]!.id,
    name: `Reopen`,
    allowed_role_keys: [],
    required_fields: [],
    auto_assign_to_actor: false,
  });

  return statuses;
}

function pick<T>(random: () => number, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

function uniquePicks<T>(random: () => number, items: readonly T[], count: number): T[] {
  const out = new Set<T>();
  let guard = 0;
  while (out.size < count && guard++ < 20) out.add(pick(random, items));
  return [...out];
}

function descriptionFor(random: () => number): string {
  const lines = [
    '## Context',
    'Seen during the pilot run with the operations team.',
    '',
    '## Steps',
    '1. Open the board with a sprint selected',
    '2. Drag a card between two columns',
    '3. Watch the flush indicator in the top bar',
    '',
    random() < 0.5 ? '**Expected:** the card settles immediately.' : '**Expected:** no conflict banner appears.',
  ];
  return lines.join('\n');
}
