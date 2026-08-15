import { UpdateUserRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const PATCH = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, UpdateUserRequest);
  return ok(await runtime.services.admin.updateUser(actor, params.id, input));
});

/** Force sign-out — there is no hard delete for users. */
export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params }) => {
  await runtime.services.admin.forceSignOut(actor, params.id);
  return ok({ signedOut: true });
});
