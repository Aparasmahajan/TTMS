'use client';

import type { ErrorCode } from '@ttms/shared';
import {
  describeMutation,
  enqueueMutation,
  isQueueable,
  readQueue,
  removeFromQueue,
  type QueuedMutation,
} from './offline-queue';

/**
 * The browser's view of the API.
 *
 * One place handles: the { data, meta } envelope, transparent access-token refresh with
 * a single retry, and the offline queue. Nothing else in the client calls fetch.
 */

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '/api/v1';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** A 409 carries the current row and the fields that collide. */
  get conflict(): { current?: Record<string, unknown>; fields?: string[] } | null {
    if (this.code !== 'conflict') return null;
    return (this.details ?? {}) as { current?: Record<string, unknown>; fields?: string[] };
  }
}

/**
 * Thrown when there is no connection. `queued` says whether the change was parked for
 * replay or refused outright, so the caller's message can be true either way.
 */
export class OfflineError extends ApiError {
  constructor(
    readonly queued: boolean,
    message: string,
  ) {
    super('internal', message);
    this.name = 'OfflineError';
  }
}

export interface ApiResult<T> {
  data: T;
  meta?: Record<string, unknown>;
}

let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  // Several requests can expire at once; they must share one refresh, not race it.
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'same-origin' })
      .then((response) => response.ok)
      .catch(() => false)
      .finally(() => {
        setTimeout(() => {
          refreshInFlight = null;
        }, 0);
      });
  }
  return refreshInFlight;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** Set false for calls that must not trigger the refresh dance (login itself). */
  retryOnUnauthenticated?: boolean;
  /** Set false while draining the queue, so a replay cannot re-queue itself. */
  queueWhenOffline?: boolean;
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<ApiResult<T>> {
  const method = options.method ?? 'GET';
  const isWrite = method !== 'GET';

  if (isWrite && isOffline()) {
    // The write is parked rather than lost, and the message says which happened.
    if ((options.queueWhenOffline ?? true) && isQueueable(path)) {
      enqueueMutation({
        method: method as QueuedMutation['method'],
        path,
        body: options.body,
        label: describeMutation(method, path),
      });
      throw new OfflineError(
        true,
        'You are offline. This change is queued and will be sent when you reconnect.',
      );
    }
    throw new OfflineError(false, 'You are offline. This cannot be saved until you reconnect.');
  }

  const send = () =>
    fetch(`${API_BASE}${path}`, {
      method,
      credentials: 'same-origin',
      headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
    });

  let response = await send();

  if (response.status === 401 && (options.retryOnUnauthenticated ?? true)) {
    // The access token expired — refresh transparently and retry the write once.
    if (await refreshSession()) response = await send();
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    if (!response.ok) throw new ApiError('internal', `Request failed (${response.status})`, undefined, response.status);
    return { data: (await response.text()) as unknown as T };
  }

  const payload = (await response.json()) as
    | ApiResult<T>
    | { error: { code: ErrorCode; message: string; details?: unknown } };

  if ('error' in payload) {
    throw new ApiError(payload.error.code, payload.error.message, payload.error.details, response.status);
  }
  if (!response.ok) {
    throw new ApiError('internal', `Request failed (${response.status})`, undefined, response.status);
  }
  return payload;
}

/**
 * Sends everything the queue is holding, oldest first, and reports what happened.
 *
 * Order matters — two edits to the same issue must land in the order they were made —
 * so this is strictly serial. A replayed write that the server rejects (most often a 409
 * against the `updated_at` it was queued with) is dropped and named in the report rather
 * than retried forever; the screen behind it is invalidated, so the user sees the truth.
 */
export async function replayQueuedMutations(): Promise<{
  sent: number;
  failed: { label: string; message: string }[];
}> {
  const failed: { label: string; message: string }[] = [];
  let sent = 0;

  for (const entry of readQueue()) {
    if (isOffline()) break;
    try {
      await apiRequest(entry.path, { method: entry.method, body: entry.body, queueWhenOffline: false });
      removeFromQueue(entry.id);
      sent++;
    } catch (error) {
      // Offline again mid-drain: leave this one and everything after it for next time.
      if (error instanceof OfflineError) break;
      removeFromQueue(entry.id);
      failed.push({
        label: entry.label,
        message: error instanceof ApiError ? error.message : 'The server refused it.',
      });
    }
  }

  return { sent, failed };
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await apiRequest<T>(path, { signal })).data;
}

export async function apiGetWithMeta<T>(path: string, signal?: AbortSignal): Promise<ApiResult<T>> {
  return apiRequest<T>(path, { signal });
}

export async function apiPost<T>(path: string, body?: unknown): Promise<T> {
  return (await apiRequest<T>(path, { method: 'POST', body })).data;
}

export async function apiPatch<T>(path: string, body: unknown): Promise<T> {
  return (await apiRequest<T>(path, { method: 'PATCH', body })).data;
}

export async function apiPut<T>(path: string, body: unknown): Promise<T> {
  return (await apiRequest<T>(path, { method: 'PUT', body })).data;
}

export async function apiDelete<T>(path: string): Promise<T> {
  return (await apiRequest<T>(path, { method: 'DELETE' })).data;
}
