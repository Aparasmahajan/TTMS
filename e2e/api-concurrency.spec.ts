import { expect, request, test } from '@playwright/test';
import { ACCOUNTS, PASSWORD } from './accounts';

/**
 * §5.4 at the HTTP layer.
 *
 * `packages/core/src/__tests__/concurrency.test.ts` proves the write queue in-process.
 * This proves the same claim through the whole stack — route handler, auth, rate limit,
 * service, repository, queue, file — against a running server: fifty simultaneous
 * creates produce fifty rows with fifty distinct sequential keys, and none of them is
 * lost, duplicated, or given a key derived from a row count.
 *
 * It needs no browser: Playwright's request context is an HTTP client.
 *
 * Auth is by bearer token rather than by cookie. `next start` runs in production mode,
 * so the session cookies are marked Secure, and an HTTP client talking to plain
 * http://127.0.0.1 will not send those back. The boundary accepts an Authorization
 * header for exactly this reason (`readAccessToken`), and it keeps the test honest
 * about what it is exercising.
 */

/** Signs in and returns a request context that carries the token on every call. */
async function signIn(baseURL: string | undefined) {
  const anonymous = await request.newContext({ baseURL });
  const response = await anonymous.post('/api/v1/auth/login', {
    data: { email: ACCOUNTS.admin.email, password: PASSWORD },
  });
  expect(response.ok(), 'sign-in').toBeTruthy();
  const { data } = await response.json();
  await anonymous.dispose();

  return request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${data.accessToken}` },
  });
}

test.describe.configure({ mode: 'serial' });

const PARALLEL = 50;

test('fifty parallel creates produce fifty distinct sequential keys', async ({ baseURL }) => {
  test.setTimeout(180_000);

  const api = await signIn(baseURL);

  const projects = await (await api.get('/api/v1/projects')).json();
  const project = projects.data.find((candidate: { key: string }) => candidate.key === 'OPS');
  expect(project, 'the seeded OPS project').toBeTruthy();

  const bundle = await (await api.get(`/api/v1/projects/${project.id}`)).json();
  const type = bundle.data.issueTypes.find((candidate: { is_subtask: boolean; is_epic: boolean }) =>
    !candidate.is_subtask && !candidate.is_epic,
  );

  const stamp = Date.now();
  const responses = await Promise.all(
    Array.from({ length: PARALLEL }, (_, index) =>
      api.post('/api/v1/issues', {
        data: {
          project_id: project.id,
          type_id: type.id,
          summary: `Parallel ${stamp}-${index}`,
          description: '',
          priority: 'medium',
          assignee_id: null,
          labels: [],
          components: [],
          sprint_id: null,
          epic_id: null,
          parent_id: null,
          story_points: null,
          original_estimate_min: null,
          due_date: null,
        },
      }),
    ),
  );

  // Every one of them was accepted. A rate limit here would be a real failure: the
  // limit is per user per minute and this is what the spec says must work.
  const bodies = await Promise.all(responses.map((response) => response.json()));
  const failures = responses
    .map((response, index) => ({ status: response.status(), body: bodies[index] }))
    .filter((entry) => entry.status !== 200 && entry.status !== 201);
  expect(failures, JSON.stringify(failures.slice(0, 3))).toHaveLength(0);

  const keys = bodies.map((body) => body.data.key as string);
  expect(new Set(keys).size).toBe(PARALLEL);

  // Sequential from the project counter, with no gaps and no repeats.
  const numbers = keys.map((key) => Number(key.split('-')[1])).sort((a, b) => a - b);
  expect(numbers[numbers.length - 1]! - numbers[0]!).toBe(PARALLEL - 1);

  // And they are all really there, not just acknowledged.
  const listed = await (await api.get(`/api/v1/issues?query=${encodeURIComponent(`text ~ "Parallel ${stamp}"`)}&limit=200`)).json();
  expect(listed.data.length).toBe(PARALLEL);

  await api.dispose();
});

test('a stale updated_at is answered with 409 and the current row', async ({ baseURL }) => {
  const api = await signIn(baseURL);

  const issue = (await (await api.get('/api/v1/issues/OPS-5')).json()).data.issue;

  const first = await api.patch('/api/v1/issues/OPS-5', {
    data: { updated_at: issue.updated_at, summary: `First writer ${Date.now()}` },
  });
  expect(first.ok()).toBeTruthy();

  // The second writer still holds the row as it was before the first write.
  const second = await api.patch('/api/v1/issues/OPS-5', {
    data: { updated_at: issue.updated_at, summary: 'Second writer' },
  });

  expect(second.status()).toBe(409);
  const body = await second.json();
  expect(body.error.code).toBe('conflict');
  // The response carries what is actually stored, which is what the banner shows.
  expect(body.error.details).toBeTruthy();

  await api.dispose();
});

test('an edit against an issue deleted underneath you answers 410', async ({ baseURL }) => {
  const api = await signIn(baseURL);

  const projects = await (await api.get('/api/v1/projects')).json();
  const project = projects.data.find((candidate: { key: string }) => candidate.key === 'OPS');
  const bundle = await (await api.get(`/api/v1/projects/${project.id}`)).json();
  const type = bundle.data.issueTypes.find((candidate: { is_subtask: boolean }) => !candidate.is_subtask);

  const created = await (
    await api.post('/api/v1/issues', {
      data: {
        project_id: project.id,
        type_id: type.id,
        summary: `To be deleted ${Date.now()}`,
        description: '',
        priority: 'medium',
        assignee_id: null,
        labels: [],
        components: [],
        sprint_id: null,
        epic_id: null,
        parent_id: null,
        story_points: null,
        original_estimate_min: null,
        due_date: null,
      },
    })
  ).json();

  // Hold the row the way an open tab does, then have it deleted underneath.
  const held = created.data;
  expect((await api.delete(`/api/v1/issues/${held.key}`)).ok()).toBeTruthy();

  // 410 is for the caller who demonstrably had the row: "it was deleted while you were
  // editing", which is the §10 clause and what the detail screen closes itself on.
  const write = await api.patch(`/api/v1/issues/${held.key}`, {
    data: { updated_at: held.updated_at, summary: 'Written after the delete' },
  });
  expect(write.status()).toBe(410);
  expect((await write.json()).error.code).toBe('gone');

  // A cold read is a plain 404, and deliberately so: once the row is gone there is
  // nothing left to distinguish "deleted" from "never existed". See pending.md §3.10.
  const read = await api.get(`/api/v1/issues/${held.key}`);
  expect(read.status()).toBe(404);

  await api.dispose();
});

test('the tenant comes from the token, not from anything a client can set', async ({ baseURL }) => {
  const api = await signIn(baseURL);

  const mine = await (await api.get('/api/v1/projects')).json();
  const keys = mine.data.map((project: { key: string }) => project.key);

  // Northwind and Cobalt both seed a project called OPS. Asking for another tenant's
  // by any means available to a client must not widen what comes back.
  const spoofed = await api.get('/api/v1/projects?tenantId=00000000-0000-4000-8000-000000000000', {
    headers: { 'x-tenant-id': '00000000-0000-4000-8000-000000000000' },
  });
  const spoofedKeys = (await spoofed.json()).data.map((project: { key: string }) => project.key);

  expect(spoofedKeys).toEqual(keys);

  await api.dispose();
});
