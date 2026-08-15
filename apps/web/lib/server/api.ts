import { NextResponse, type NextRequest } from 'next/server';
import { ZodError, type ZodTypeAny, type output } from 'zod';
import {
  CellTooLargeError,
  ServiceError,
  STATUS_BY_CODE,
  StorageReadOnlyError,
  getRuntime,
  logger,
  type Runtime,
} from '@ttms/core';
import {
  ConflictError,
  IntegrityError,
  NotFoundError,
  TenantIsolationError,
} from '@ttms/core';
import type { ErrorCode } from '@ttms/shared';
import type { Actor } from '@ttms/core';

/**
 * The HTTP boundary.
 *
 * Every response is enveloped as { data, meta } or { error: { code, message, details } }.
 * The tenant comes from the JWT claim and from nowhere else — not a query parameter,
 * not a header, not a body field.
 */

export const ACCESS_COOKIE = 'ttms_at';
export const REFRESH_COOKIE = 'ttms_rt';

export function ok<T>(data: T, meta?: Record<string, unknown>, init?: ResponseInit): NextResponse {
  return NextResponse.json(meta ? { data, meta } : { data }, init);
}

export function fail(code: ErrorCode, message: string, details?: unknown): NextResponse {
  return NextResponse.json(
    { error: { code, message, ...(details === undefined ? {} : { details }) } },
    { status: STATUS_BY_CODE[code] },
  );
}

export function toErrorResponse(error: unknown): NextResponse {
  if (error instanceof ServiceError) {
    return fail(error.code, error.message, error.details);
  }
  if (error instanceof ZodError) {
    return fail('validation_failed', 'That request did not pass validation', error.flatten());
  }
  if (error instanceof ConflictError) {
    return fail('conflict', error.message, error.current);
  }
  if (error instanceof NotFoundError) {
    return fail('not_found', error.message);
  }
  if (error instanceof IntegrityError) {
    return fail('validation_failed', error.message, error.details);
  }
  if (error instanceof TenantIsolationError) {
    // Never echo the detail of a cross-tenant probe back to the caller.
    logger.security({ error: error.message }, 'Tenant isolation error surfaced at the boundary');
    return fail('not_found', 'Not found');
  }
  if (error instanceof StorageReadOnlyError) {
    return fail('storage_read_only', error.message);
  }
  if (error instanceof CellTooLargeError) {
    // A product limit, not a server fault: say which field and how much is too much.
    return fail(
      'validation_failed',
      `That ${error.field.replace(/_/g, ' ')} is too long to store — ${error.length.toLocaleString()} characters against a limit of ${error.limit.toLocaleString()}. Shorten it, or attach it as a link.`,
      { field: error.field, length: error.length, limit: error.limit },
    );
  }
  logger.error({ error }, 'Unhandled error at the API boundary');
  return fail('internal', 'Something went wrong on our side.');
}

// ---------------------------------------------------------------------------
// Rate limiting — writes only, per user
// ---------------------------------------------------------------------------

const writeCounters = new Map<string, { count: number; windowStart: number }>();

function checkWriteRate(userId: string, limitPerMinute: number): boolean {
  const now = Date.now();
  const entry = writeCounters.get(userId);
  if (!entry || now - entry.windowStart > 60_000) {
    writeCounters.set(userId, { count: 1, windowStart: now });
    return true;
  }
  entry.count++;
  return entry.count <= limitPerMinute;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export interface RouteContext<P = Record<string, string>> {
  runtime: Runtime;
  actor: Actor;
  request: NextRequest;
  params: P;
}

type Handler<P> = (context: RouteContext<P>) => Promise<NextResponse> | NextResponse;

const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

/** Wraps a route handler with auth, error translation, rate limiting and logging. */
export function withAuth<P extends Record<string, string> = Record<string, string>>(
  handler: Handler<P>,
): (request: NextRequest, context: { params: P }) => Promise<NextResponse> {
  return async (request, context) => {
    const startedAt = Date.now();
    let runtime: Runtime;
    try {
      runtime = await getRuntime();
    } catch (error) {
      return toErrorResponse(error);
    }

    const token = readAccessToken(request);
    if (!token) return fail('unauthenticated', 'Sign in to continue');

    let actor: Actor;
    try {
      actor = await runtime.services.auth.verifyAccessToken(token);
    } catch (error) {
      return toErrorResponse(error);
    }

    if (WRITE_METHODS.has(request.method)) {
      if (!checkWriteRate(actor.userId, runtime.config.writeRateLimitPerMinute)) {
        return fail('rate_limited', 'Too many changes in a short time. Try again in a moment.');
      }
    }

    try {
      const response = await handler({
        runtime,
        actor,
        request,
        params: (context?.params ?? {}) as P,
      });
      logger.info(
        {
          tenant: actor.tenantId,
          user: actor.userId,
          route: new URL(request.url).pathname,
          method: request.method,
          status: response.status,
          durationMs: Date.now() - startedAt,
          queueWaitMs: runtime.store.lastQueueWaitMs,
        },
        'request',
      );
      return response;
    } catch (error) {
      const response = toErrorResponse(error);
      logger.info(
        {
          tenant: actor.tenantId,
          user: actor.userId,
          route: new URL(request.url).pathname,
          method: request.method,
          status: response.status,
          durationMs: Date.now() - startedAt,
        },
        'request failed',
      );
      return response;
    }
  };
}

/** For the handful of routes that run before there is a session. */
export function withoutAuth(
  handler: (context: { runtime: Runtime; request: NextRequest }) => Promise<NextResponse> | NextResponse,
): (request: NextRequest) => Promise<NextResponse> {
  return async (request) => {
    try {
      const runtime = await getRuntime();
      return await handler({ runtime, request });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

export function readAccessToken(request: NextRequest): string | null {
  const header = request.headers.get('authorization');
  if (header?.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.cookies.get(ACCESS_COOKIE)?.value ?? null;
}

/** Parses to the schema's *output* type, so defaults and coercions are already applied. */
export async function parseBody<S extends ZodTypeAny>(request: NextRequest, schema: S): Promise<output<S>> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new ServiceError('bad_request', 'Expected a JSON body');
  }
  return schema.parse(raw) as output<S>;
}

export function parseQuery<S extends ZodTypeAny>(request: NextRequest, schema: S): output<S> {
  const params = Object.fromEntries(new URL(request.url).searchParams.entries());
  return schema.parse(params) as output<S>;
}

export function setAuthCookies(
  response: NextResponse,
  tokens: { accessToken: string; expiresIn: number; refreshToken: string; refreshExpiresAt: Date },
): NextResponse {
  const secure = process.env.NODE_ENV === 'production';
  response.cookies.set(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    maxAge: tokens.expiresIn,
  });
  response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
    expires: tokens.refreshExpiresAt,
  });
  return response;
}

export function clearAuthCookies(response: NextResponse): NextResponse {
  response.cookies.set(ACCESS_COOKIE, '', { path: '/', maxAge: 0 });
  response.cookies.set(REFRESH_COOKIE, '', { path: '/', maxAge: 0 });
  return response;
}
