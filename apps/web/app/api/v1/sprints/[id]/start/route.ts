import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Exclusivity is enforced inside the write queue, so two simultaneous starts cannot both win. */
export const POST = withAuth<{ id: string }>(async ({ runtime, actor, params }) =>
  ok(await runtime.services.sprints.start(actor, params.id)),
);
