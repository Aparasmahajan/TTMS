import { expect, request, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import { ROUTES, envelopeOf, type RouteDefinition } from '@ttms/shared';
import { ACCOUNTS, PASSWORD, PROJECTS } from './accounts';

/**
 * The contract suite (§2 Testing, §14.10).
 *
 * "A contract test suite runs against whichever implementation is configured, so both
 * must satisfy it." This is that suite. It knows nothing about Next.js: it drives an
 * HTTP base URL and checks every answer against the same zod schemas
 * `contracts/openapi.yaml` is generated from, so the day the Java service answers on
 * :8080, it is this file — unchanged — that says whether the swap is real.
 *
 *     CONTRACT_BASE_URL=http://localhost:8080 npx playwright test contract
 *
 * Two things it deliberately does *not* do. It does not assert business behaviour — that
 * is what the rest of the suite is for; it asserts that the shape of every response is
 * the shape the contract promises. And it does not touch seeded data: everything it
 * writes happens inside a project it creates and deletes again, so it can run repeatedly
 * against one workbook and beside the specs that do assert on OPS-4 by name.
 *
 * The last test is the one that keeps it honest: every operation in the route table is
 * either exercised here or listed in SKIPPED with a reason. A contract suite that
 * quietly covers half the surface is worse than none, because it reads like assurance.
 */

const BASE_URL =
  process.env.CONTRACT_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;

/** The two operations no plain HTTP client can reach on its own, and why. */
const SKIPPED: Record<string, string> = {
  refreshSession:
    'Rotates the refresh cookie. `next start` marks its cookies Secure, so a plain-http ' +
    'API client is never sent one back — auth.spec.ts drives it through a real browser.',
  switchTenant:
    'Needs an account in two organisations, and the session it returns replaces this ' +
    'one mid-run. auth.spec.ts covers it end to end for ada.blomqvist.',
};

const covered = new Set<string>();

function routeFor(operationId: string): RouteDefinition {
  const route = ROUTES.find((candidate) => candidate.operationId === operationId);
  if (!route) throw new Error(`No route called ${operationId} — the table and this file disagree.`);
  return route;
}

/**
 * Checks one answer against the contract and returns its `data`.
 *
 * The failure message carries the first few zod issues rather than a diff of two large
 * objects, because "issue.resolution: expected string, received null" is the sentence
 * that gets the schema or the server fixed.
 */
async function conforms(operationId: string, response: APIResponse, status?: number) {
  const route = routeFor(operationId);
  const expected = status ?? route.successStatus ?? 200;

  const raw = await response.text();
  expect(response.status(), `${operationId}: ${raw.slice(0, 300)}`).toBe(expected);

  const schema = route.enveloped === false ? route.response : envelopeOf(route.response);
  const parsed = schema.safeParse(JSON.parse(raw));
  expect(
    parsed.success ? [] : parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    `${operationId} does not match the documented response`,
  ).toEqual([]);

  covered.add(operationId);
  if (!parsed.success) return undefined as never;
  return (route.enveloped === false ? parsed.data : (parsed.data as { data: unknown }).data) as never;
}

/** Every failure carries the same body, whatever produced it (§11). */
async function isApiError(response: APIResponse, status: number, code?: string) {
  expect(response.status()).toBe(status);
  const body = await response.json();
  expect(body).toHaveProperty('error.code');
  expect(body).toHaveProperty('error.message');
  expect(typeof body.error.message).toBe('string');
  if (code) expect(body.error.code).toBe(code);
}

// ---------------------------------------------------------------------------
// Fixtures: one throwaway project, torn down at the end.
// ---------------------------------------------------------------------------

test.describe.configure({ mode: 'serial' });

let api: APIRequestContext;
let project: { id: string; key: string };
let types: { id: string; name: string; is_subtask: boolean; is_epic: boolean }[];
let me: { user: { id: string } };

/** The seeded project of a given key, which the read tests answer from. */
async function seededProject(key: string) {
  const projects = (await (await api.get('/api/v1/projects')).json()) as {
    data: { id: string; key: string }[];
  };
  const found = projects.data.find((candidate) => candidate.key === key);
  expect(found, `the seeded ${key} project`).toBeTruthy();
  return found!;
}

test.beforeAll(async () => {
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  const login = await anonymous.post('/api/v1/auth/login', {
    data: { email: ACCOUNTS.admin.email, password: PASSWORD },
  });
  const session = await conforms('login', login);
  await anonymous.dispose();

  api = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: { authorization: `Bearer ${(session as { accessToken: string }).accessToken}` },
  });

  me = await conforms('getMe', await api.get('/api/v1/me'));

  // Agile, so sprints and the board have something to answer with. The key is fixed:
  // the run starts from a freshly seeded workbook, and a fixed key makes a failure
  // reproducible.
  project = await conforms(
    'createProject',
    await api.post('/api/v1/projects', {
      data: {
        key: 'CTR',
        name: 'Contract suite',
        description: 'Created and deleted by e2e/contract.spec.ts.',
        lead_user_id: me.user.id,
        features: { agile: true },
        default_assignee: 'unassigned',
      },
    }),
  );

  const bundle = await conforms('getProject', await api.get(`/api/v1/projects/${project.id}`));
  types = (bundle as { issueTypes: typeof types }).issueTypes;
});

let projectDeleted = false;

test.afterAll(async () => {
  // Normally the last test deletes it — that is how deleteProject is covered. This is
  // the net for a run that stopped early: the workbook is shared with the other specs.
  if (api) {
    if (project && !projectDeleted) await api.delete(`/api/v1/projects/${project.id}`);
    await api.dispose();
  }
});

/** A plain issue in the throwaway project. */
async function createIssue(summary: string) {
  const type = types.find((candidate) => !candidate.is_subtask && !candidate.is_epic)!;
  return conforms(
    'createIssue',
    await api.post('/api/v1/issues', {
      data: { project_id: project.id, type_id: type.id, summary, priority: 'medium' },
    }),
  ) as unknown as { id: string; key: string; updated_at: string };
}

// ---------------------------------------------------------------------------

test('the read surface answers in the documented shape', async () => {
  await conforms('listProjects', await api.get('/api/v1/projects'));
  await conforms('getWorkflow', await api.get(`/api/v1/projects/${project.id}/workflow`));
  await conforms('listMembers', await api.get(`/api/v1/projects/${project.id}/members`));

  // The seeded agile project, because a board of nothing proves nothing: OPS has
  // sprints, points, epics and 180 issues behind it.
  const ops = await seededProject(PROJECTS.agile);

  await conforms('getBoard', await api.get(`/api/v1/boards/${ops.id}`));
  await conforms('getBacklog', await api.get(`/api/v1/backlog/${ops.id}`));
  await conforms('getReports', await api.get(`/api/v1/reports/${ops.id}`));
  await conforms('listSprints', await api.get(`/api/v1/sprints?projectId=${ops.id}`));
  await conforms('listIssues', await api.get('/api/v1/issues?limit=25'));
  await conforms('search', await api.get('/api/v1/search?q=OPS'));
  await conforms('listNotifications', await api.get('/api/v1/notifications'));
  await conforms('listFilters', await api.get('/api/v1/filters'));
  await conforms('listUsers', await api.get('/api/v1/admin/users'));
  await conforms('listRoles', await api.get('/api/v1/admin/roles'));
  await conforms('listAudit', await api.get('/api/v1/admin/audit?limit=25'));
});

test('the two downloads are files, not envelopes', async () => {
  // The organisation export: a JSON document saved to disk. Wrapping a backup in
  // `{ data }` would make the backup a backup of the wrapper, so it is not enveloped —
  // and `conforms` checks it against the bare schema for exactly that reason.
  const exported = await api.get('/api/v1/admin/export');
  expect(exported.headers()['content-disposition']).toContain('attachment');
  await conforms('exportTenant', exported);

  // The audit CSV is the same rows the filters selected, in the other format.
  const csv = await api.get('/api/v1/admin/audit?limit=10&format=csv');
  expect(csv.status()).toBe(200);
  expect(csv.headers()['content-type']).toContain('text/csv');
  const [header, ...rows] = (await csv.text()).trim().split('\n');
  expect(header).toContain('entity');
  expect(rows.length).toBeGreaterThan(0);
});

test('the issue lifecycle answers in the documented shape', async () => {
  const issue = await createIssue('Contract: the main issue');
  const other = await createIssue('Contract: something to link and rank against');

  const detail = (await conforms(
    'getIssue',
    await api.get(`/api/v1/issues/${issue.key}`),
  )) as unknown as {
    issue: { updated_at: string };
    transitions: { to_status_id: string }[];
  };

  const edited = (await conforms(
    'updateIssue',
    await api.patch(`/api/v1/issues/${issue.key}`, {
      data: { updated_at: detail.issue.updated_at, summary: 'Contract: edited', labels: ['contract'] },
    }),
  )) as unknown as { updated_at: string };

  const transitioned = (await conforms(
    'transitionIssue',
    await api.post(`/api/v1/issues/${issue.key}/transition`, {
      data: { updated_at: edited.updated_at, to_status_id: detail.transitions[0]!.to_status_id },
    }),
  )) as unknown as { updated_at: string };

  await conforms(
    'rankIssue',
    await api.post(`/api/v1/issues/${issue.key}/rank`, {
      data: { after_issue_id: null, before_issue_id: other.id },
    }),
  );

  await conforms(
    'watchIssue',
    await api.post(`/api/v1/issues/${issue.key}/watch`, { data: { watching: true } }),
  );

  const comment = (await conforms(
    'createComment',
    await api.post(`/api/v1/issues/${issue.key}/comments`, {
      data: { body: 'Contract: a comment.', mentions: [] },
    }),
  )) as unknown as { id: string };
  await conforms('listComments', await api.get(`/api/v1/issues/${issue.key}/comments`));
  await conforms(
    'updateComment',
    await api.patch(`/api/v1/comments/${comment.id}`, { data: { body: 'Contract: edited comment.' } }),
  );
  await conforms('deleteComment', await api.delete(`/api/v1/comments/${comment.id}`));

  const link = (await conforms(
    'createLink',
    await api.post(`/api/v1/issues/${issue.key}/links`, {
      data: { type: 'relates_to', target_issue_key: other.key },
    }),
  )) as unknown as { id: string };
  await conforms('listLinks', await api.get(`/api/v1/issues/${issue.key}/links`));
  await conforms('deleteLink', await api.delete(`/api/v1/issues/${issue.key}/links?linkId=${link.id}`));

  const clone = (await conforms(
    'cloneIssue',
    await api.post(`/api/v1/issues/${issue.key}/clone`, {
      data: { summary: 'Contract: a clone', include_subtasks: false, include_links: false },
    }),
  )) as unknown as { key: string };

  await conforms(
    'bulkIssues',
    await api.post('/api/v1/issues/bulk', {
      data: { issue_ids: [issue.id, other.id], action: { kind: 'add_label', label: 'bulk' } },
    }),
  );

  // A move needs somewhere to move to; the seeded simple project takes it, and the
  // issue is deleted immediately afterwards so SUP is left as it was found.
  const target = await seededProject(PROJECTS.simple);
  const moved = (await conforms(
    'moveIssue',
    await api.post(`/api/v1/issues/${clone.key}/move`, { data: { target_project_id: target.id } }),
  )) as unknown as { key: string };

  await conforms('deleteIssue', await api.delete(`/api/v1/issues/${moved.key}`));
  expect(transitioned.updated_at).toBeTruthy();
});

test('the workflow and sprint surface answers in the documented shape', async () => {
  await conforms(
    'updateProject',
    await api.patch(`/api/v1/projects/${project.id}`, { data: { description: 'Renamed by the contract suite.' } }),
  );

  // Put the workflow back exactly as it is, plus one status: a replace that adds is the
  // shape the editor sends, and it exercises the remap-free path.
  const workflow = (await (await api.get(`/api/v1/projects/${project.id}/workflow`)).json()) as {
    data: {
      statuses: { id: string; name: string; category: string; order_index: number; wip_limit: number | null }[];
      transitions: {
        id: string;
        from_status_id: string;
        to_status_id: string;
        name: string;
        allowed_role_keys: string[];
        required_fields: string[];
        auto_assign_to_actor: boolean;
      }[];
    };
  };
  await conforms(
    'putWorkflow',
    await api.put(`/api/v1/projects/${project.id}/workflow`, {
      data: {
        statuses: [
          ...workflow.data.statuses.map((status) => ({
            id: status.id,
            name: status.name,
            category: status.category,
            order_index: status.order_index,
            wip_limit: status.wip_limit,
          })),
          {
            name: 'Contract review',
            category: 'in_progress',
            order_index: workflow.data.statuses.length,
            wip_limit: null,
          },
        ],
        transitions: workflow.data.transitions.map((transition) => ({
          id: transition.id,
          from_status_id: transition.from_status_id,
          to_status_id: transition.to_status_id,
          name: transition.name,
          allowed_role_keys: transition.allowed_role_keys,
          required_fields: transition.required_fields,
          auto_assign_to_actor: transition.auto_assign_to_actor,
        })),
      },
    }),
  );

  // A member who is not the lead, so removing them again is allowed: the lead is the one
  // membership the service protects.
  const roles = (await (await api.get('/api/v1/admin/roles')).json()) as {
    data: { id: string; key: string }[];
  };
  const role = roles.data.find((candidate) => candidate.key.includes('viewer')) ?? roles.data[0]!;
  const users = (await (await api.get('/api/v1/admin/users')).json()) as {
    data: { id: string; email: string }[];
  };
  const viewer = users.data.find((user) => user.email === ACCOUNTS.viewer.email)!;

  const membership = (await conforms(
    'addMember',
    await api.post(`/api/v1/projects/${project.id}/members`, {
      data: { user_id: viewer.id, role_id: role.id },
    }),
  )) as unknown as { id: string };

  await conforms(
    'removeMember',
    await api.delete(`/api/v1/projects/${project.id}/members?membershipId=${membership.id}`),
  );

  const sprint = (await conforms(
    'createSprint',
    await api.post('/api/v1/sprints', {
      data: { project_id: project.id, name: 'Contract sprint', goal: 'Prove the shapes.' },
    }),
  )) as unknown as { id: string };

  await conforms(
    'updateSprint',
    await api.patch(`/api/v1/sprints/${sprint.id}`, { data: { goal: 'Prove the shapes, again.' } }),
  );
  await conforms('startSprint', await api.post(`/api/v1/sprints/${sprint.id}/start`, { data: {} }));
  await conforms(
    'completeSprint',
    await api.post(`/api/v1/sprints/${sprint.id}/complete`, { data: { move_incomplete_to: null } }),
  );

  const second = (await conforms(
    'createSprint',
    await api.post('/api/v1/sprints', {
      data: { project_id: project.id, name: 'Contract sprint 2', goal: '' },
    }),
  )) as unknown as { id: string };
  await conforms('deleteSprint', await api.delete(`/api/v1/sprints/${second.id}`));
});

test('the administration surface answers in the documented shape', async () => {
  const role = (await conforms(
    'createRole',
    await api.post('/api/v1/admin/roles', {
      data: {
        name: 'Contract reader',
        description: 'Created by the contract suite.',
        permissions: ['project.view', 'issue.view'],
      },
    }),
  )) as unknown as { id: string };

  await conforms(
    'updateRole',
    await api.patch(`/api/v1/admin/roles/${role.id}`, { data: { description: 'Still just reading.' } }),
  );

  // The whole invitation loop, which is the only way to reach acceptInvite: the invite
  // response carries the signed token that the emailed link would have carried.
  //
  // A *seeded* role, not the one created above: a role somebody holds cannot be deleted,
  // and the delete below is the point of the role created above.
  const roles = (await (await api.get('/api/v1/admin/roles')).json()) as {
    data: { id: string; key: string }[];
  };
  const seededRole = roles.data.find((candidate) => candidate.key.includes('viewer')) ?? roles.data[0]!;

  const invited = (await conforms(
    'inviteUser',
    await api.post('/api/v1/admin/users', {
      data: {
        email: `contract-${Date.now()}@northwind.example`,
        display_name: 'Contract Invitee',
        role_id: seededRole.id,
      },
    }),
  )) as unknown as { user: { id: string }; inviteUrl: string };

  const token = new URL(invited.inviteUrl, BASE_URL).searchParams.get('token')!;
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  await conforms(
    'acceptInvite',
    await anonymous.post('/api/v1/auth/accept-invite', {
      data: { token, password: 'contract-password-123' },
    }),
  );

  // And a session for the account that just set a password, which is the last thing
  // sign-in has to answer for.
  await conforms('logout', await anonymous.post('/api/v1/auth/logout'));
  await anonymous.dispose();

  await conforms(
    'updateUser',
    await api.patch(`/api/v1/admin/users/${invited.user.id}`, { data: { display_name: 'Contract Invitee (edited)' } }),
  );
  // A deactivation is a status change; the DELETE is a force sign-out, which is what the
  // route table now says it is.
  await conforms(
    'updateUser',
    await api.patch(`/api/v1/admin/users/${invited.user.id}`, { data: { status: 'deactivated' } }),
  );
  await conforms('signOutUser', await api.delete(`/api/v1/admin/users/${invited.user.id}`));

  // Nobody was ever given this role, so it can go.
  await conforms('deleteRole', await api.delete(`/api/v1/admin/roles/${role.id}`));

  // The organisation profile, renamed to what it already is: this endpoint was missing
  // entirely until the contract suite asked for it, and the Save button answered 404.
  const tenant = (await (await api.get('/api/v1/me')).json()) as { data: { tenant: { name: string } } };
  await conforms(
    'updateTenant',
    await api.patch('/api/v1/admin/tenant', { data: { name: tenant.data.tenant.name } }),
  );
});

test('filters and notifications answer in the documented shape', async () => {
  const filter = (await conforms(
    'createFilter',
    await api.post('/api/v1/filters', {
      data: {
        name: 'Contract filter',
        project_id: project.id,
        query: { where: null, orderBy: [{ field: 'updated', direction: 'desc' }] },
        columns: ['key', 'summary'],
        shared: false,
      },
    }),
  )) as unknown as { id: string };

  await conforms(
    'updateFilter',
    await api.patch(`/api/v1/filters/${filter.id}`, { data: { name: 'Contract filter (renamed)' } }),
  );
  await conforms('deleteFilter', await api.delete(`/api/v1/filters/${filter.id}`));

  await conforms(
    'markNotificationsRead',
    await api.post('/api/v1/notifications/read', { data: { all: true } }),
  );
});

test('every failure carries the same error body, whichever failure it is', async () => {
  const anonymous = await request.newContext({ baseURL: BASE_URL });
  await isApiError(await anonymous.get('/api/v1/me'), 401);
  await anonymous.dispose();

  await isApiError(await api.get('/api/v1/issues/NOPE-9999'), 404, 'not_found');
  await isApiError(
    await api.post('/api/v1/issues', { data: { summary: '' } }),
    422,
    'validation_failed',
  );
  // A refusal names the permission that was missing, per §11: that message is what the
  // client puts in the tooltip on the control it had to disable.
  const readOnly = await request.newContext({ baseURL: BASE_URL });
  const viewer = await readOnly.post('/api/v1/auth/login', {
    data: { email: ACCOUNTS.viewer.email, password: PASSWORD },
  });
  const asViewer = await request.newContext({
    baseURL: BASE_URL,
    extraHTTPHeaders: {
      authorization: `Bearer ${(await viewer.json()).data.accessToken}`,
    },
  });
  const refused = await asViewer.delete(`/api/v1/issues/${PROJECTS.agile}-1`);
  await isApiError(refused, 403, 'forbidden');
  expect((await refused.json()).error.message).toContain('issue.delete');

  await readOnly.dispose();
  await asViewer.dispose();
});

test('the throwaway project can be deleted again, and everything in it with it', async () => {
  await conforms('deleteProject', await api.delete(`/api/v1/projects/${project.id}`));
  projectDeleted = true;

  // And it really is gone, which is the difference between a delete and an acknowledgement.
  expect((await api.get(`/api/v1/projects/${project.id}`)).status()).toBe(404);
});

test('the suite covers the whole documented surface, or says which parts it does not', () => {
  const missing = ROUTES.map((route) => route.operationId)
    .filter((operationId) => !covered.has(operationId) && !(operationId in SKIPPED))
    .sort();

  // eslint-disable-next-line no-console -- the reason each gap exists belongs in the run log.
  console.log(
    `Contract coverage: ${covered.size}/${ROUTES.length} operations exercised against ${BASE_URL}.\n` +
      Object.entries(SKIPPED)
        .map(([operationId, why]) => `  skipped ${operationId}: ${why}`)
        .join('\n'),
  );

  expect(missing, 'exercise these, or add them to SKIPPED with a reason').toEqual([]);
});
