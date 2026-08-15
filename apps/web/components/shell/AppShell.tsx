'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useMe } from '@/lib/client/hooks';
import { useTransientStore } from '@/lib/client/stores';
import { TopBar } from './TopBar';
import { Sidebar } from './Sidebar';
import { GlobalShortcuts } from './GlobalShortcuts';
import { CommandPalette } from './CommandPalette';
import { ShortcutsSheet } from './ShortcutsSheet';
import { CreateIssueModal } from '@/components/issue/CreateIssueModal';
import { StorageBanner } from './StorageBanner';
import { ErrorState } from '@/components/primitives';

/**
 * Fixed top bar, collapsible sidebar, one scrolling main region. The shell owns the
 * global keyboard layer and the three global overlays; screens own nothing chrome-like.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { data, isLoading, isError, error, refetch } = useMe();

  const createOpen = useTransientStore((state) => state.createModalOpen);
  const paletteOpen = useTransientStore((state) => state.paletteOpen);
  const shortcutsOpen = useTransientStore((state) => state.shortcutsOpen);

  useEffect(() => {
    if (isError && (error as { code?: string })?.code === 'unauthenticated') {
      const next = encodeURIComponent(window.location.pathname + window.location.search);
      router.replace(`/login?next=${next}`);
    }
  }, [isError, error, router]);

  if (isLoading) {
    return (
      <div className="shell">
        <div className="topbar" />
        <div className="shell-body">
          <div className="sidebar" />
          <main className="main" id="main">
            <div className="page">
              <div className="skeleton" style={{ width: 220, height: 14, marginBottom: 'var(--space-6)' }} />
              <div className="skeleton" style={{ width: '100%', height: 200 }} />
            </div>
          </main>
        </div>
      </div>
    );
  }

  if (isError || !data) {
    return (
      <main className="page" id="main">
        <ErrorState
          body={(error as Error | undefined)?.message ?? 'The session could not be loaded.'}
          onRetry={() => void refetch()}
        />
      </main>
    );
  }

  return (
    <div className="shell">
      <GlobalShortcuts />
      <TopBar me={data} />
      <StorageBanner />
      <div className="shell-body">
        <Sidebar me={data} />
        <main className="main" id="main">
          {children}
        </main>
      </div>
      {createOpen && <CreateIssueModal />}
      {paletteOpen && <CommandPalette />}
      {shortcutsOpen && <ShortcutsSheet />}
    </div>
  );
}
