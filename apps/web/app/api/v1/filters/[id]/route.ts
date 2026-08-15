import { z } from 'zod';
import { IssueQuerySchema } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PatchFilter = z.object({
  name: z.string().min(1).max(120).optional(),
  query: IssueQuerySchema.optional(),
  columns: z.array(z.string()).optional(),
  shared: z.boolean().optional(),
  starred: z.boolean().optional(),
});

export const PATCH = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, PatchFilter);
  const { starred, ...patch } = input;
  if (starred !== undefined) await runtime.services.filters.star(actor, params.id, starred);
  if (Object.keys(patch).length === 0) {
    return ok(await runtime.repos.savedFilters.findById(actor.tenantId, params.id));
  }
  return ok(await runtime.services.filters.update(actor, params.id, patch));
});

export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params }) => {
  await runtime.services.filters.delete(actor, params.id);
  return ok({ deleted: true });
});
