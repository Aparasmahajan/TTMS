import { CreateLinkRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  return ok(await runtime.services.issues.listLinks(actor, issue.id));
});

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, CreateLinkRequest);
  const link = await runtime.services.issues.link(actor, issue.id, input.type, input.target_issue_key);
  return ok(link, undefined, { status: 201 });
});

export const DELETE = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const linkId = new URL(request.url).searchParams.get('linkId');
  if (!linkId) return ok({ deleted: false });
  await runtime.services.issues.unlink(actor, issue.id, linkId);
  return ok({ deleted: true });
});
