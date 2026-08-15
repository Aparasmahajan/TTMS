import { CloneIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, CloneIssueRequest);
  const clone = await runtime.services.issues.clone(actor, issue.id, input);
  return ok(clone, undefined, { status: 201 });
});
