import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The user, their organisations, and their effective permissions per project. */
export const GET = withAuth(async ({ runtime, actor }) => {
  const me = await runtime.services.auth.me(actor);
  return ok(me, { storage: runtime.store.status() });
});
