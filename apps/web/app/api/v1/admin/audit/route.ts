import { NextResponse } from 'next/server';
import { AuditQuery } from '@ttms/shared';
import { AuditService } from '@ttms/core';
import { ok, parseQuery, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth(async ({ runtime, actor, request }) => {
  await runtime.services.access.require(actor, null, 'admin.audit.view');
  const input = parseQuery(request, AuditQuery);
  const page = await runtime.services.audit.query(
    actor.tenantId,
    {
      entity: input.entity,
      entityId: input.entityId,
      actorId: input.actorId,
      field: input.field,
      from: input.from,
      to: input.to,
    },
    input.cursor ?? null,
    input.limit,
  );

  const users = await runtime.repos.users.list(actor.tenantId);
  const names = new Map(users.map((u) => [u.id, u.display_name]));

  // ?format=csv exports exactly the rows the filters selected.
  if (new URL(request.url).searchParams.get('format') === 'csv') {
    return new NextResponse(AuditService.toCsv(page.items, names), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="ttms-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
      },
    });
  }

  return ok(
    page.items.map((entry) => ({
      ...entry,
      actor_name: entry.actor_id ? (names.get(entry.actor_id) ?? entry.actor_id) : 'system',
    })),
    { nextCursor: page.nextCursor, total: page.total, hasMore: page.nextCursor !== null },
  );
});
