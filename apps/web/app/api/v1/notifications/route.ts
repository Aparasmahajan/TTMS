import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor, request }) => {
  const unreadOnly = new URL(request.url).searchParams.get('unread') === 'true';
  const [items, unread] = await Promise.all([
    runtime.services.notifications.list(actor.tenantId, actor.userId, { unreadOnly, limit: 50 }),
    runtime.services.notifications.unreadCount(actor.tenantId, actor.userId),
  ]);

  const issueIds = [...new Set(items.map((n) => n.issue_id).filter(Boolean))] as string[];
  const issues = await runtime.repos.issues.listByIds(actor.tenantId, issueIds);
  const users = await runtime.repos.users.list(actor.tenantId);

  return ok(
    items.map((notification) => ({
      ...notification,
      issue_key: issues.find((i) => i.id === notification.issue_id)?.key ?? null,
      actor_name: users.find((u) => u.id === notification.actor_id)?.display_name ?? null,
    })),
    { total: items.length, unread },
  );
});
