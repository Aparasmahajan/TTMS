import { UpdateTenantRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The organisation profile (§8.11).
 *
 * `admin.service.updateTenant` and the Save button on the Organisation screen have both
 * existed since milestone 8; this handler is what was missing between them, so the button
 * answered 404. Slug and plan are deliberately not editable here: the slug is in every
 * link that has been sent, and the plan is not the admin's to set.
 */
export const PATCH = withAuth(async ({ runtime, actor, request }) => {
  const input = await parseBody(request, UpdateTenantRequest);
  return ok(await runtime.services.admin.updateTenant(actor, input));
});
