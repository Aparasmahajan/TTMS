import type { NextResponse } from 'next/server';
import { AcceptInviteRequest } from '@ttms/shared';
import { ok, parseBody, setAuthCookies, toErrorResponse, withoutAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withoutAuth(async ({ runtime: rt, request }) => {
  try {
    const input = await parseBody(request, AcceptInviteRequest);
    const { user, tenant } = await rt.services.auth.acceptInvite(
      input.token,
      input.password,
      input.display_name,
    );
    const tokens = await rt.services.auth.issueTokens({
      userId: user.id,
      tenantId: tenant.id,
      email: user.email,
      displayName: user.display_name,
    });
    const response = ok({
      accessToken: tokens.accessToken,
      expiresIn: tokens.expiresIn,
      user: { id: user.id, email: user.email, display_name: user.display_name, tenant_id: tenant.id },
    }) as NextResponse;
    return setAuthCookies(response, tokens);
  } catch (error) {
    return toErrorResponse(error);
  }
});
