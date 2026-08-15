import type { NextResponse } from 'next/server';
import { REFRESH_COOKIE, fail, ok, setAuthCookies, toErrorResponse, withoutAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Rotating refresh: the presented token is invalidated and a fresh pair is issued. */
export const POST = withoutAuth(async ({ runtime: rt, request }) => {
  const token = request.cookies.get(REFRESH_COOKIE)?.value;
  if (!token) return fail('unauthenticated', 'Your session has expired. Please sign in again.');

  try {
    const tokens = await rt.services.auth.refresh(token);
    const response = ok({
      accessToken: tokens.accessToken,
      expiresIn: tokens.expiresIn,
    }) as NextResponse;
    return setAuthCookies(response, tokens);
  } catch (error) {
    return toErrorResponse(error);
  }
});
