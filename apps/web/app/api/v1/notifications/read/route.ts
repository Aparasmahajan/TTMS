import { NotificationReadRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, NotificationReadRequest);
  const count = await runtime.repos.transaction('notifications.read', (tx) =>
    runtime.services.notifications.markRead(
      actor.tenantId,
      tx,
      actor.userId,
      input.all ? 'all' : (input.ids ?? []),
    ),
  );
  return ok({ marked: count });
});
