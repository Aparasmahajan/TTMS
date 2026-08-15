import { AddMemberRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ id: string }>(async ({ runtime, actor, params }) =>
  ok(await runtime.services.projects.listMembers(actor, params.id)),
);

export const POST = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, AddMemberRequest);
  const membership = await runtime.services.projects.addMember(actor, params.id, input.user_id, input.role_id);
  return ok(membership, undefined, { status: 201 });
});

export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const membershipId = new URL(request.url).searchParams.get('membershipId');
  if (!membershipId) return ok({ removed: false });
  await runtime.services.projects.removeMember(actor, params.id, membershipId);
  return ok({ removed: true });
});
