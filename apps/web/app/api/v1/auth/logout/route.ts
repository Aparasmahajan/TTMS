import type { NextResponse } from 'next/server';
import { REFRESH_COOKIE, clearAuthCookies, ok, withoutAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = withoutAuth(async ({ runtime: rt, request }) => {
  rt.services.auth.logout(request.cookies.get(REFRESH_COOKIE)?.value);
  return clearAuthCookies(ok({ ok: true }) as NextResponse);
});
