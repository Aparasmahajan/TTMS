import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Type-ahead over issue key, summary and description, scoped to the tenant.
 * Phase one scans the in-memory cache; at the database migration this becomes an index.
 */
export const GET = withAuth(async ({ runtime, actor, request }) => {
  const url = new URL(request.url);
  const term = url.searchParams.get('q') ?? '';
  const limit = Number(url.searchParams.get('limit') ?? 12);
  return ok(await runtime.services.search.typeahead(actor, term, Number.isFinite(limit) ? limit : 12));
});
