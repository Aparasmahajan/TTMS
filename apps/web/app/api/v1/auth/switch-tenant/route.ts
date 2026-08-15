import { NextResponse } from 'next/server';
import { z } from 'zod';
import { REFRESH_COOKIE, ok, parseBody, setAuthCookies, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const SwitchTenantRequest = z.object({ tenant_id: z.string().uuid() });

/**
 * Moves the session to another organisation the same account belongs to (§8.1), without
 * a second sign-in. The target is validated against the authenticated email inside the
 * service; what comes back is a fresh token whose `tid` claim the boundary reads, so the
 * "tenant from the token and nowhere else" rule still holds.
 *
 * The previous refresh token is revoked here: one browser, one session.
 */
export const POST = withAuth(async ({ runtime: rt, actor, request }) => {
  const input = await parseBody(request, SwitchTenantRequest);
  const result = await rt.services.auth.switchTenant(actor, input.tenant_id);

  rt.services.auth.logout(request.cookies.get(REFRESH_COOKIE)?.value);

  const response = ok({
    tenant: { id: result.tenant.id, name: result.tenant.name, slug: result.tenant.slug },
    user: {
      id: result.user.id,
      email: result.user.email,
      display_name: result.user.display_name,
      tenant_id: result.user.tenant_id,
    },
    expiresIn: result.tokens.expiresIn,
  }) as NextResponse;

  return setAuthCookies(response, result.tokens);
});
