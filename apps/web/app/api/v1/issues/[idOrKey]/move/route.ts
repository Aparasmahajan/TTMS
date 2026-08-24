import { MoveIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, MoveIssueRequest);
  const moved = await runtime.services.issues.move(actor, issue.id, input.target_project_id, input.status_map);
  // The project changed, so the type and status names did too — the view carries them.
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [moved]);
  return ok(view);
});
