'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Local UI state. Server state lives in TanStack Query; anything here is a preference or
 * a transient interaction, never a copy of a record.
 */

export interface Toast {
  id: string;
  message: string;
  tone: 'info' | 'error' | 'success';
  action?: { label: string; href: string };
}

interface UiState {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;

  /** Last view visited per project key, restored when the project is reopened. */
  lastViewByProject: Record<string, string>;
  setLastView: (projectKey: string, view: string) => void;

  starredProjects: string[];
  toggleStar: (projectKey: string) => void;

  theme: 'light' | 'dark';
  setTheme: (theme: 'light' | 'dark') => void;

  /** Create-issue modal remembers the last project and type. */
  lastCreateContext: { projectId?: string; typeId?: string; sprintId?: string | null };
  setCreateContext: (context: { projectId?: string; typeId?: string; sprintId?: string | null }) => void;

  boardPrefs: Record<string, { swimlane: string; collapsedColumns: string[] }>;
  setBoardPref: (projectKey: string, pref: Partial<{ swimlane: string; collapsedColumns: string[] }>) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      sidebarCollapsed: false,
      toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

      lastViewByProject: {},
      setLastView: (projectKey, view) =>
        set((state) => ({ lastViewByProject: { ...state.lastViewByProject, [projectKey]: view } })),

      starredProjects: [],
      toggleStar: (projectKey) =>
        set((state) => ({
          starredProjects: state.starredProjects.includes(projectKey)
            ? state.starredProjects.filter((key) => key !== projectKey)
            : [...state.starredProjects, projectKey],
        })),

      theme: 'light',
      setTheme: (theme) => {
        set({ theme });
        if (typeof document !== 'undefined') document.documentElement.dataset.theme = theme;
      },

      lastCreateContext: {},
      setCreateContext: (context) =>
        set((state) => ({ lastCreateContext: { ...state.lastCreateContext, ...context } })),

      boardPrefs: {},
      setBoardPref: (projectKey, pref) =>
        set((state) => ({
          boardPrefs: {
            ...state.boardPrefs,
            [projectKey]: {
              swimlane: pref.swimlane ?? state.boardPrefs[projectKey]?.swimlane ?? 'none',
              collapsedColumns: pref.collapsedColumns ?? state.boardPrefs[projectKey]?.collapsedColumns ?? [],
            },
          },
        })),
    }),
    { name: 'ttms.ui' },
  ),
);

interface TransientState {
  toasts: Toast[];
  pushToast: (toast: Omit<Toast, 'id'>) => void;
  dismissToast: (id: string) => void;

  createModalOpen: boolean;
  createModalDefaults: { projectId?: string; sprintId?: string | null; parentId?: string; epicId?: string };
  openCreateModal: (defaults?: TransientState['createModalDefaults']) => void;
  closeCreateModal: () => void;

  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;

  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;

  offline: boolean;
  setOffline: (offline: boolean) => void;
}

export const useTransientStore = create<TransientState>((set) => ({
  toasts: [],
  pushToast: (toast) => {
    const id = Math.random().toString(36).slice(2);
    set((state) => ({ toasts: [...state.toasts, { ...toast, id }] }));
    setTimeout(() => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })), 6000);
  },
  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  createModalOpen: false,
  createModalDefaults: {},
  openCreateModal: (defaults = {}) => set({ createModalOpen: true, createModalDefaults: defaults }),
  closeCreateModal: () => set({ createModalOpen: false }),

  paletteOpen: false,
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  shortcutsOpen: false,
  setShortcutsOpen: (shortcutsOpen) => set({ shortcutsOpen }),

  offline: false,
  setOffline: (offline) => set({ offline }),
}));

export function toast(message: string, tone: Toast['tone'] = 'info', action?: Toast['action']): void {
  useTransientStore.getState().pushToast({ message, tone, action });
}
