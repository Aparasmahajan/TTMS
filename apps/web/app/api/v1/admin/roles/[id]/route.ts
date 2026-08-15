import { z } from 'zod';
import { PERMISSION_KEYS } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PatchRole = z.object({
  name: z.string().min(1).max(80).optional(),
  description: z.string().max(500).optional(),
  permissions: z.array(z.enum(PERMISSION_KEYS)).optional(),
  duplicateAs: z.string().min(1).max(80).optional(),
});

export const PATCH = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const input = await parseBody(request, PatchRole);
  if (input.duplicateAs) {
    return ok(await runtime.services.admin.duplicateRole(actor, params.id, input.duplicateAs));
  }
  const { duplicateAs: _ignored, ...patch } = input;
  return ok(await runtime.services.admin.updateRole(actor, params.id, patch));
});

export const DELETE = withAuth<{ id: string }>(async ({ runtime, actor, params, request }) => {
  const reassignTo = new URL(request.url).searchParams.get('reassignTo') ?? undefined;
  await runtime.services.admin.deleteRole(actor, params.id, reassignTo);
  return ok({ deleted: true });
});
