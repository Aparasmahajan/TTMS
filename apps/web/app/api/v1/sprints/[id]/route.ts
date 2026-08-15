import { UpdateSprintRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const PATCH = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, UpdateSprintRequest);
  return ok(await runtime.services.sprints.update(actor, params.id, input));
});

export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params }) => {
  await runtime.services.sprints.delete(actor, params.id);
  return ok({ deleted: true });
});
