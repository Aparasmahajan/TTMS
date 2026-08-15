'use client';

/**
 * The offline mutation queue (§10).
 *
 * A write attempted with no connection is parked here instead of being lost, and sent
 * when the browser comes back. It lives in localStorage rather than in memory because
 * "offline" and "the tab was closed" arrive together often enough to matter.
 *
 * What is *not* queued: anything to do with the session (login, refresh, logout, tenant
 * switch). Replaying a stale credential exchange twenty minutes later is never right.
 *
 * Every queued entry keeps the `updated_at` the client held when the change was made, so
 * a replay lands on the same optimistic-concurrency check as a live write: if the row
 * moved on while the tab was offline, the server answers 409 and the entry is reported
 * rather than silently overwriting somebody.
 */

const STORAGE_KEY = 'ttms.offlineQueue';
const CHANGED_EVENT = 'ttms:offline-queue';
/** A queue that grows without bound is a bug, not a feature. */
const MAX_ENTRIES = 200;

export interface QueuedMutation {
  id: string;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  /** What to call this in the banner and in the replay report. */
  label: string;
  queuedAt: string;
}

export function readQueue(): QueuedMutation[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(raw) ? (raw as QueuedMutation[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(entries: QueuedMutation[]): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
}

export function enqueueMutation(entry: Omit<QueuedMutation, 'id' | 'queuedAt'>): QueuedMutation {
  const queued: QueuedMutation = {
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    queuedAt: new Date().toISOString(),
  };
  writeQueue([...readQueue(), queued].slice(-MAX_ENTRIES));
  return queued;
}

export function removeFromQueue(id: string): void {
  writeQueue(readQueue().filter((entry) => entry.id !== id));
}

export function clearQueue(): void {
  writeQueue([]);
}

/** Notifies the banner. Also fires across tabs, which is why `storage` is listened to. */
export function subscribeToQueue(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) listener();
  };
  window.addEventListener(CHANGED_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(CHANGED_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Session calls must never be replayed later. */
export function isQueueable(path: string): boolean {
  return !path.startsWith('/auth/');
}

/** A short human name for a queued write, for the banner and the replay report. */
export function describeMutation(method: string, path: string): string {
  const issue = /^\/issues\/([^/?]+)/.exec(path)?.[1];
  const noun = issue ? decodeURIComponent(issue) : path.split('?')[0];
  if (path.includes('/transition')) return `transition of ${noun}`;
  if (path.includes('/comments')) return `comment on ${noun}`;
  if (path.includes('/rank')) return `move of ${noun}`;
  if (method === 'DELETE') return `deletion of ${noun}`;
  if (method === 'POST' && path === '/issues') return 'new issue';
  return `change to ${noun}`;
}
