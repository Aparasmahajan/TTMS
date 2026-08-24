import { TransitionIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';
import { resolveIssueForWrite } from '@/lib/server/issues';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, TransitionIssueRequest);
  const issue = await resolveIssueForWrite(
    runtime,
    actor,
    decodeURIComponent(params.idOrKey),
    input.updated_at,
  );
  const updated = await runtime.services.issues.transition(actor, issue.id, input);
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [updated]);
  return ok(view);
});
