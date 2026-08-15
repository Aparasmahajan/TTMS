import type { ErrorCode } from '@ttms/shared';

/**
 * Service-layer errors. Routes translate these to the { error: { code, message, details } }
 * envelope and the matching HTTP status — services themselves know nothing about HTTP.
 */
export class ServiceError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ServiceError';
  }
}

export const STATUS_BY_CODE: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  gone: 410,
  conflict: 409,
  validation_failed: 422,
  rate_limited: 429,
  storage_read_only: 503,
  internal: 500,
};

export const badRequest = (message: string, details?: unknown) =>
  new ServiceError('bad_request', message, details);
export const unauthenticated = (message = 'Sign in to continue') =>
  new ServiceError('unauthenticated', message);
export const forbidden = (message: string, details?: unknown) =>
  new ServiceError('forbidden', message, details);
export const notFound = (message: string) => new ServiceError('not_found', message);
/** The row was deleted while the client was working on it. */
export const gone = (message: string) => new ServiceError('gone', message);
export const conflict = (message: string, details?: unknown) =>
  new ServiceError('conflict', message, details);
export const validationFailed = (message: string, details?: unknown) =>
  new ServiceError('validation_failed', message, details);
