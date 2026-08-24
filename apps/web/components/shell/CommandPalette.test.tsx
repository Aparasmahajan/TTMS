// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
}));

const apiGet = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return { ...actual, apiGet: (path: string) => apiGet(path) };
});

import { CommandPalette } from './CommandPalette';
import { renderWithProviders } from '@/test/harness';
import { useTransientStore, useUiStore } from '@/lib/client/stores';

/**
 * The command palette (§9: "fuzzy search over issues, projects, people and actions").
 *
 * Four kinds of thing in one list, which is the part worth testing: an issue key typed in full
 * has to win, an action has to be reachable by its initials, and the whole thing has to be
 * operable from the keyboard alone since `.` is how it opens.
 */

const PROJECTS = [
  {
    id: 'project-1',
    tenant_id: 'tenant-1',
    key: 'OPS',
    name: 'Platform Operations',
    description: '',
    lead_user_id: null,
    issue_counter: 9,
    features: { agile: true },
    default_assignee: 'unassigned',
    archived: false,
    created_at: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'project-2',
    tenant_id: 'tenant-1',
    key: 'SUP',
    name: 'Customer Support',
    description: '',
    lead_user_id: null,
    issue_counter: 4,
    features: { agile: false },
    default_assignee: 'unassigned',
    archived: false,
    created_at: '2026-01-01T00:00:00.000Z',
  },
];

const SEARCH = {
  issues: [{ id: 'i1', key: 'OPS-4', summary: 'Rotate the storage keys', type_icon_key: 'square', type_name: 'Task' }],
  projects: [],
  people: [{ id: 'user-2', display_name: 'Grace Hopper', email: 'grace@example.com' }],
};

beforeEach(() => {
  vi.clearAllMocks();
  useTransientStore.setState({ paletteOpen: true, createModalOpen: false });
  useUiStore.setState({ theme: 'light' });

  apiGet.mockImplementation((path: string) => {
    if (path === '/projects') return Promise.resolve(PROJECTS);
    if (path.startsWith('/search?')) return Promise.resolve(SEARCH);
    return Promise.resolve([]);
  });
});

async function openPalette() {
  const view = renderWithProviders(<CommandPalette />);
  await screen.findByRole('dialog', { name: 'Command palette' });
  await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/projects'));
  return view;
}

describe('what it offers', () => {
  it('lists the actions and every project before anything is typed', async () => {
    await openPalette();

    expect(screen.getByRole('option', { name: /Create issue/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /Go to all issues/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /OPS · Platform Operations/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /SUP · Customer Support/ })).toBeInTheDocument();
  });

  it('names the theme it would switch to, not the one in use', async () => {
    await openPalette();
    expect(screen.getByRole('option', { name: /Switch to dark theme/ })).toBeInTheDocument();

    useUiStore.setState({ theme: 'dark' });
    await waitFor(() => expect(screen.getByRole('option', { name: /Switch to light theme/ })).toBeInTheDocument());
  });

  it('matches an action on a subsequence of its label', async () => {
    await openPalette();

    // "gta" → "Go to all issues", which is the whole point of a fuzzy palette.
    await userEvent.type(screen.getByRole('combobox'), 'gta');
    await waitFor(() => expect(screen.getByRole('option', { name: /Go to all issues/ })).toBeInTheDocument());
    expect(screen.queryByRole('option', { name: /Create issue/ })).not.toBeInTheDocument();
  });

  it('puts a matching issue above the actions', async () => {
    await openPalette();
    await userEvent.type(screen.getByRole('combobox'), 'OPS-4');

    const options = await waitFor(() => {
      const found = screen.getAllByRole('option');
      expect(found[0]!.textContent).toContain('OPS-4');
      return found;
    });
    // An issue key typed in full is almost never a request for an action.
    expect(options[0]!.textContent).toContain('Rotate the storage keys');
  });

  it('offers a person as a filter over their issues', async () => {
    await openPalette();
    await userEvent.type(screen.getByRole('combobox'), 'grace');

    const person = await screen.findByRole('option', { name: /Issues assigned to Grace Hopper/ });
    await userEvent.click(person);

    expect(push).toHaveBeenCalledWith(expect.stringContaining('/issues?q='));
    expect(decodeURIComponent(push.mock.calls[0]![0] as string)).toContain('assignee = "Grace Hopper"');
  });

  it('says so when nothing matches', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/projects') return Promise.resolve([]);
      return Promise.resolve({ issues: [], projects: [], people: [] });
    });
    await openPalette();

    await userEvent.type(screen.getByRole('combobox'), 'zzzzz');
    expect(await screen.findByText('No matches')).toBeInTheDocument();
  });
});

describe('operating it from the keyboard', () => {
  it('focuses the input on open, so `.` is the only key needed to start', async () => {
    await openPalette();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
  });

  it('moves the active option with the arrows and names it for a screen reader', async () => {
    await openPalette();
    const input = screen.getByRole('combobox');

    const first = screen.getAllByRole('option')[0]!;
    expect(input).toHaveAttribute('aria-activedescendant', first.id);
    expect(first).toHaveAttribute('aria-selected', 'true');

    await userEvent.keyboard('{ArrowDown}');
    const second = screen.getAllByRole('option')[1]!;
    await waitFor(() => expect(input).toHaveAttribute('aria-activedescendant', second.id));
    expect(second).toHaveAttribute('aria-selected', 'true');

    // And it stops at the top rather than wrapping into the last item.
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    await waitFor(() => expect(input).toHaveAttribute('aria-activedescendant', first.id));
  });

  it('runs the active option on Enter and closes', async () => {
    await openPalette();

    await userEvent.type(screen.getByRole('combobox'), 'gtp');
    await waitFor(() => expect(screen.getByRole('option', { name: /Go to projects/ })).toBeInTheDocument());
    await userEvent.keyboard('{Enter}');

    expect(push).toHaveBeenCalledWith('/projects');
    expect(useTransientStore.getState().paletteOpen).toBe(false);
  });

  it('resets the selection when the term changes, so Enter cannot fire a stale row', async () => {
    await openPalette();
    const input = screen.getByRole('combobox');

    await userEvent.keyboard('{ArrowDown}{ArrowDown}');
    await userEvent.type(input, 'gtp');

    await waitFor(() => {
      const options = screen.getAllByRole('option');
      expect(options[0]).toHaveAttribute('aria-selected', 'true');
    });
  });

  it('closes on Escape without running anything', async () => {
    await openPalette();
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(useTransientStore.getState().paletteOpen).toBe(false));
    expect(push).not.toHaveBeenCalled();
  });

  it('hands the create modal over rather than navigating to it', async () => {
    await openPalette();
    await userEvent.click(screen.getByRole('option', { name: /Create issue/ }));

    expect(useTransientStore.getState().createModalOpen).toBe(true);
    expect(useTransientStore.getState().paletteOpen).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
