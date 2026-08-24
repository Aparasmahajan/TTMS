import { z } from 'zod';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WatchRequest = z.object({ watching: z.boolean() });

export const POST = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const input = await parseBody(request, WatchRequest);
  const updated = await runtime.services.issues.setWatching(actor, issue.id, input.watching);
  // The same view every other issue write answers with: a caller that swaps this into its
  // cache would otherwise lose the type and status names the card is drawn from.
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [updated]);
  return ok(view);
});
