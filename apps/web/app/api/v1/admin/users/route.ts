import { BulkInviteRequest, InviteUserRequest } from '@ttms/shared';
import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor }) => ok(await runtime.services.admin.listUsers(actor)));

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const body = await request.json();
  // One endpoint, two shapes: a single invite or a CSV paste.
  if (typeof body === 'object' && body !== null && 'csv' in body) {
    const input = BulkInviteRequest.parse(body);
    return ok(await runtime.services.admin.bulkInvite(actor, input.csv, input.role_id));
  }
  const input = InviteUserRequest.parse(body);
  const result = await runtime.services.admin.invite(actor, input);
  return ok(result, undefined, { status: 201 });
});
