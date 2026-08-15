import { CreateIssueRequest, ListIssuesQuery, parseQuery as parseQueryLanguage } from '@ttms/shared';
import { ServiceError } from '@ttms/core';
import { ok, parseBody, parseQuery, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/issues?query=&cursor=&limit=
 * `query` is the text query language; it parses into the same JSON object the filter
 * chips produce, so both surfaces hit exactly this endpoint.
 */
export const GET = withAuth(async ({ runtime, actor, request }) => {
  const input = parseQuery(request, ListIssuesQuery);

  let parsed;
  try {
    parsed = parseQueryLanguage(input.query ?? '');
  } catch (error) {
    throw new ServiceError('bad_request', (error as Error).message, {
      position: (error as { position?: number }).position,
    });
  }

  if (input.projectId) {
    parsed = {
      ...parsed,
      where: parsed.where
        ? {
            op: 'and' as const,
            nodes: [
              parsed.where,
              { op: 'cmp' as const, field: 'project' as const, comparator: '=' as const, value: { kind: 'literal' as const, value: input.projectId } },
            ],
          }
        : { op: 'cmp' as const, field: 'project' as const, comparator: '=' as const, value: { kind: 'literal' as const, value: input.projectId } },
    };
  }

  const result = await runtime.services.search.query(actor, parsed, {
    cursor: input.cursor ?? null,
    limit: input.limit,
  });

  return ok(result.items, {
    nextCursor: result.nextCursor,
    total: result.total,
    hasMore: result.nextCursor !== null,
  });
});

export const POST = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, CreateIssueRequest);
  const issue = await runtime.services.issues.create(actor, input);
  return ok(issue, undefined, { status: 201 });
});
