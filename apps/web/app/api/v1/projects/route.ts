import { CreateProjectRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor, request }) => {
  const includeArchived = new URL(request.url).searchParams.get('includeArchived') === 'true';
  const projects = await runtime.services.projects.listVisible(actor, includeArchived);
  return ok(projects, { total: projects.length });
});

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, CreateProjectRequest);
  const project = await runtime.services.projects.create(actor, input);
  return ok(project, undefined, { status: 201 });
});
