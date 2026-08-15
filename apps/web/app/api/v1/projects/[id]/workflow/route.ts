import { PutWorkflowRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ id: string }>(async ({ runtime, actor, params }) =>
  ok(await runtime.services.projects.getWorkflow(actor, params.id)),
);

export const PUT = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, PutWorkflowRequest);
  return ok(await runtime.services.projects.putWorkflow(actor, params.id, input));
});
