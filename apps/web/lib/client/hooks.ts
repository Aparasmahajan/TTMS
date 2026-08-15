'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import type { MeResponse, PermissionKey } from '@ttms/shared';
import { permissionDeniedReason } from '@ttms/shared';
import { apiGet, replayQueuedMutations } from './api';
import { readQueue, subscribeToQueue } from './offline-queue';
import { toast, useTransientStore } from './stores';

/** The session. Everything permission-related on the client reads from this. */
export function useMe(options?: Partial<UseQueryOptions<MeResponse>>) {
  return useQuery<MeResponse>({
    queryKey: ['me'],
    queryFn: ({ signal }) => apiGet<MeResponse>('/me', signal),
    staleTime: 60_000,
    retry: false,
    ...options,
  });
}

export interface PermissionCheck {
  /** True when the control should work. */
  can: (permission: PermissionKey) => boolean;
  /** The sentence a disabled control shows, or null when it is allowed. */
  reason: (permission: PermissionKey) => string | null;
}

/**
 * Client-side permission checks exist only to disable and explain controls. The server
 * enforces the same keys with the same helper, so the two cannot disagree.
 */
export function usePermissions(projectId?: string | null): PermissionCheck {
  const { data } = useMe();

  const held = new Set<string>(data?.orgPermissions ?? []);
  const projectKey = projectId
    ? data?.projects.find((p) => p.projectId === projectId)?.projectKey
    : undefined;
  if (projectId) {
    for (const permission of data?.projects.find((p) => p.projectId === projectId)?.permissions ?? []) {
      held.add(permission);
    }
  }

  const can = useCallback((permission: PermissionKey) => held.has(permission), [data, projectId]);

  return {
    can,
    reason: (permission) => (held.has(permission) ? null : permissionDeniedReason(permission, projectKey)),
  };
}

/** Esc closes; focus is trapped inside the dialog while it is open. */
export function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    node?.querySelector<HTMLElement>('[data-autofocus], input, textarea, select, button')?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const focusable = [...node.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )].filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previous?.focus();
    };
  }, [open, onClose]);

  return ref;
}

/** True while the pointer/keyboard focus is inside a text field. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

/**
 * Watches the connection, and drains the offline queue when it comes back.
 *
 * Replay is serial and conflict-checked (`replayQueuedMutations`), and whatever the
 * outcome the whole cache is invalidated afterwards, so the screen shows what the server
 * actually holds rather than an optimistic guess that may not have landed.
 */
export function useOfflineWatcher(): void {
  const setOffline = useTransientStore((state) => state.setOffline);
  const queryClient = useQueryClient();

  useEffect(() => {
    const goOffline = () => setOffline(true);

    const goOnline = async () => {
      setOffline(false);
      const pending = readQueue().length;
      if (pending > 0) {
        const { sent, failed } = await replayQueuedMutations();
        if (sent > 0) {
          toast(`Back online. ${sent} queued change${sent === 1 ? '' : 's'} sent.`, 'success');
        }
        for (const failure of failed) {
          toast(`The queued ${failure.label} was not applied: ${failure.message}`, 'error');
        }
      }
      void queryClient.invalidateQueries();
    };

    const onOnline = () => void goOnline();
    window.addEventListener('offline', goOffline);
    window.addEventListener('online', onOnline);
    setOffline(!navigator.onLine);
    // A tab that starts online with a queue left over from last time drains immediately.
    if (navigator.onLine && readQueue().length > 0) void goOnline();

    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [setOffline, queryClient]);
}

/** How many writes are waiting to be sent. Drives the offline banner's count. */
export function useQueuedMutationCount(): number {
  const [count, setCount] = useState(() => readQueue().length);
  useEffect(() => subscribeToQueue(() => setCount(readQueue().length)), []);
  return count;
}

/** Debounces a fast-changing value — the search box, the query editor. */
export function useDebounced<T>(value: T, delay = 200): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
