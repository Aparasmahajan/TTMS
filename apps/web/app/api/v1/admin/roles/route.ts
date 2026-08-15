import { UpsertRoleRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor }) => ok(await runtime.services.admin.listRoles(actor)));

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, UpsertRoleRequest);
  const role = await runtime.services.admin.createRole(actor, input);
  return ok(role, undefined, { status: 201 });
});
