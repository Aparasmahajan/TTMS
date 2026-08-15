import { UpdateProjectRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ id: string }>(async ({ runtime, actor, params }) => {
  const project = await runtime.services.projects.get(actor, params.id);
  const [statuses, types, members] = await Promise.all([
    runtime.repos.statuses.listForProject(actor.tenantId, project.id),
    runtime.services.projects.listIssueTypes(actor, project.id),
    runtime.services.projects.listMembers(actor, project.id),
  ]);
  return ok({ project, statuses, issueTypes: types, members });
});

export const PATCH = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, UpdateProjectRequest);
  return ok(await runtime.services.projects.update(actor, params.id, input));
});

export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params }) => {
  await runtime.services.projects.delete(actor, params.id);
  return ok({ deleted: true });
});
