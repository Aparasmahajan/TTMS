import { NextResponse } from 'next/server';
import { LoginRequest } from '@ttms/shared';
import { ok, parseBody, setAuthCookies, toErrorResponse, withoutAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withoutAuth(async ({ runtime: rt, request }) => {
  try {
    const input = await parseBody(request, LoginRequest);
    const result = await rt.services.auth.login(input.email, input.password, input.tenantId);

    // The email exists in more than one organisation: ask which one, before any token.
    if (result.kind === 'choose_tenant') {
      return ok({ tenantChoices: result.tenantChoices });
    }

    const response = ok({
      accessToken: result.tokens.accessToken,
      expiresIn: result.tokens.expiresIn,
      user: {
        id: result.user.id,
        email: result.user.email,
        display_name: result.user.display_name,
        tenant_id: result.user.tenant_id,
      },
    }) as NextResponse;

    return setAuthCookies(response, result.tokens);
  } catch (error) {
    return toErrorResponse(error);
  }
});
