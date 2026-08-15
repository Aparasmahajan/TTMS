import { CreateSprintRequest } from '@ttms/shared';
import { ServiceError } from '@ttms/core';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor, request }) => {
  const projectId = new URL(request.url).searchParams.get('projectId');
  if (!projectId) throw new ServiceError('bad_request', 'projectId is required');
  return ok(await runtime.services.sprints.list(actor, projectId));
});

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, CreateSprintRequest);
  const sprint = await runtime.services.sprints.create(actor, input);
  return ok(sprint, undefined, { status: 201 });
});
