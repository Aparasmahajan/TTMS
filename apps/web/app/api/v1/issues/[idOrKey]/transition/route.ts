import { TransitionIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, TransitionIssueRequest);
  const updated = await runtime.services.issues.transition(actor, issue.id, input);
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [updated]);
  return ok(view);
});
