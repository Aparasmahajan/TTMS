import { CompleteSprintRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, CompleteSprintRequest);
  return ok(await runtime.services.sprints.complete(actor, params.id, input.move_incomplete_to));
});
