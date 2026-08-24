import { CloneIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, CloneIssueRequest);
  const clone = await runtime.services.issues.clone(actor, issue.id, input);
  // As a view, like every other issue this API hands back: the caller types it as one.
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [clone]);
  return ok(view, undefined, { status: 201 });
});
