import { SaveFilterRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor }) => ok(await runtime.services.filters.list(actor)));

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, SaveFilterRequest);
  const filter = await runtime.services.filters.create(actor, input);
  return ok(filter, undefined, { status: 201 });
});
