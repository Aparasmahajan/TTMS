import { CreateCommentRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  return ok(await runtime.services.comments.list(actor, issue.id));
});

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, CreateCommentRequest);
  const comment = await runtime.services.comments.create(actor, issue.id, input.body, input.mentions);
  return ok(comment, undefined, { status: 201 });
});
