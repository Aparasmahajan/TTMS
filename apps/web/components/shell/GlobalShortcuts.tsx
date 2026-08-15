'use client';

import { useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { isTypingTarget } from '@/lib/client/hooks';
import { useTransientStore } from '@/lib/client/stores';

/**
 * The global keyboard layer.
 *
 *   c create · / search · g then b/l/k/s go to board/list/backlog/settings
 *   . command palette · ? shortcut sheet · Esc close
 *
 * No shortcut fires while a text input has focus — that rule is enforced once, here.
 */
export function GlobalShortcuts() {
  const router = useRouter();
  const params = useParams<{ key?: string }>();
  const openCreate = useTransientStore((state) => state.openCreateModal);
  const setPaletteOpen = useTransientStore((state) => state.setPaletteOpen);
  const setShortcutsOpen = useTransientStore((state) => state.setShortcutsOpen);

  // `g` starts a two-key sequence; it lapses after a second so it cannot swallow typing.
  const pendingG = useRef(false);
  const gTimer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      const projectKey = params?.key;

      if (pendingG.current) {
        pendingG.current = false;
        clearTimeout(gTimer.current);
        const destination: Record<string, string> = { b: 'board', l: 'list', k: 'backlog', s: 'settings' };
        const view = destination[event.key.toLowerCase()];
        if (view && projectKey) {
          event.preventDefault();
          router.push(`/projects/${projectKey}/${view}`);
          return;
        }
      }

      switch (event.key) {
        case 'c':
          event.preventDefault();
          openCreate({});
          break;
        case '/':
          event.preventDefault();
          window.dispatchEvent(new CustomEvent('ttms:focus-search'));
          break;
        case '.':
          event.preventDefault();
          setPaletteOpen(true);
          break;
        case '?':
          event.preventDefault();
          setShortcutsOpen(true);
          break;
        case 'g':
          pendingG.current = true;
          gTimer.current = setTimeout(() => {
            pendingG.current = false;
          }, 1000);
          break;
        default:
          break;
      }
    }

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      clearTimeout(gTimer.current);
    };
  }, [router, params, openCreate, setPaletteOpen, setShortcutsOpen]);

  return null;
}
