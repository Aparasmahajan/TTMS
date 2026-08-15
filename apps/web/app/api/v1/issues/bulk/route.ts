import { BulkIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Bulk actions report per-issue outcomes rather than failing the whole batch. */
export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, BulkIssueRequest);
  const result = await runtime.services.issues.bulk(actor, input);
  return ok(result, { total: input.issue_ids.length });
});
