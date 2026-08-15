'use client';

import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from '@/lib/client/api';
import { useOfflineWatcher, useQueuedMutationCount } from '@/lib/client/hooks';
import { useTransientStore, useUiStore } from '@/lib/client/stores';
import { Icon } from '@/components/primitives';

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            refetchOnWindowFocus: false,
            retry: (failureCount, error) => {
              // Never retry a decision the server already made.
              if (error instanceof ApiError) {
                if (['forbidden', 'not_found', 'gone', 'validation_failed', 'conflict', 'unauthenticated'].includes(error.code)) {
                  return false;
                }
              }
              return failureCount < 2;
            },
          },
          mutations: { retry: false },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeSync />
      <OfflineSync />
      {children}
      <ToastRegion />
    </QueryClientProvider>
  );
}

function ThemeSync() {
  const theme = useUiStore((state) => state.theme);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return null;
}

function OfflineSync() {
  useOfflineWatcher();
  const offline = useTransientStore((state) => state.offline);
  const queued = useQueuedMutationCount();

  // Shown while offline, and while a queue is still waiting after coming back.
  if (!offline && queued === 0) return null;

  return (
    <div
      className={offline ? 'banner banner-danger' : 'banner'}
      role="status"
      style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 90 }}
    >
      <Icon.Warning />
      {offline ? 'You are offline. ' : 'Sending queued changes. '}
      {queued === 0
        ? 'Changes you make now are queued and sent — and conflict-checked — when you reconnect.'
        : `${queued} change${queued === 1 ? '' : 's'} waiting to be sent. Each is checked against the current row on the way in, so nothing overwrites work done in the meantime.`}
    </div>
  );
}

/** Toasts are announced to assistive technology as they arrive. */
function ToastRegion() {
  const toasts = useTransientStore((state) => state.toasts);
  const dismiss = useTransientStore((state) => state.dismissToast);

  return (
    <div className="toast-region" role="region" aria-label="Notifications">
      <div aria-live="polite" aria-atomic="false">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.tone}`}>
            <div style={{ flex: 1 }}>
              {toast.message}
              {toast.action && (
                <>
                  {' '}
                  <a href={toast.action.href}>{toast.action.label}</a>
                </>
              )}
            </div>
            <button className="btn btn-quiet btn-icon btn-sm" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
              <Icon.Close />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
