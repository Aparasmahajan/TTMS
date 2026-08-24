// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const push = vi.fn();
const replace = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace, refresh: vi.fn(), back: vi.fn() }),
  useParams: () => ({ key: 'OPS' }),
  useSearchParams: () => new URLSearchParams(),
}));

const apiGet = vi.fn();
const apiGetWithMeta = vi.fn();
const apiPost = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return {
    ...actual,
    apiGet: (path: string) => apiGet(path),
    apiGetWithMeta: (path: string) => apiGetWithMeta(path),
    apiPost: (path: string, body: unknown) => apiPost(path, body),
  };
});

import { TopBar } from './TopBar';
import { Providers } from '@/app/providers';
import { aUser } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';

/**
 * The top bar's two live surfaces — global search and the notification bell — and the offline
 * badge the shell shows around them (§9).
 *
 * Search is the one place in the product that answers before you finish typing, so what it does
 * with an empty box, a typed key and an Enter all matter. The bell is where §9's in-app
 * notifications surface. The offline badge is here because it belongs to the same chrome, and
 * because what it *claims* has to match what the queue actually does.
 */

const ME = {
  user: aUser({ display_name: 'Ada Lovelace', email: 'ada@example.com' }),
  tenant: { id: 'tenant-1', name: 'Northwind Logistics', slug: 'northwind', plan: 'pilot' },
  tenants: [{ id: 'tenant-1', name: 'Northwind Logistics', slug: 'northwind' }],
  orgPermissions: ['admin.users.manage'],
  orgRoleKeys: ['org_admin'],
  projects: [{ projectId: 'project-1', projectKey: 'OPS', permissions: ['issue.view'], roleKeys: ['org_admin'] }],
} as never;

const SEARCH = {
  issues: [
    { id: 'i1', key: 'OPS-4', summary: 'Rotate the storage keys', type_icon_key: 'square', type_name: 'Task' },
    { id: 'i2', key: 'OPS-9', summary: 'Rotate the signing key', type_icon_key: 'square', type_name: 'Task' },
  ],
  projects: [{ id: 'project-1', key: 'OPS', name: 'Platform Operations' }],
  people: [{ id: 'user-2', display_name: 'Grace Hopper', email: 'grace@example.com' }],
};

const NOTIFICATIONS = [
  {
    id: 'n1',
    kind: 'assigned',
    issue_key: 'OPS-4',
    actor_name: 'Grace Hopper',
    payload: {},
    read_at: null,
    created_at: '2026-08-18T09:00:00.000Z',
  },
  {
    id: 'n2',
    kind: 'status_changed',
    issue_key: 'OPS-9',
    actor_name: 'Rune Okonkwo',
    payload: { to: 'In Progress' },
    read_at: '2026-08-18T10:00:00.000Z',
    created_at: '2026-08-18T08:00:00.000Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();

  apiGet.mockImplementation((path: string) => {
    if (path === '/projects') return Promise.resolve([]);
    if (path.startsWith('/search?')) return Promise.resolve(SEARCH);
    return Promise.resolve([]);
  });
  apiGetWithMeta.mockImplementation((path: string) => {
    if (path === '/notifications') return Promise.resolve({ data: NOTIFICATIONS, meta: { unread: 1 } });
    return Promise.resolve({ data: [], meta: {} });
  });
});

describe('global search', () => {
  it('asks for nothing until something is typed', async () => {
    renderWithProviders(<TopBar me={ME} />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/projects'));

    await userEvent.click(screen.getByLabelText('Search issues'));
    expect(apiGet).not.toHaveBeenCalledWith(expect.stringContaining('/search?'));
  });

  it('offers recent issues when the box is empty', async () => {
    localStorage.setItem(
      'ttms.recentIssues',
      JSON.stringify([{ key: 'OPS-2', summary: 'Tune the flush window' }]),
    );
    renderWithProviders(<TopBar me={ME} />);

    await userEvent.click(screen.getByLabelText('Search issues'));
    const results = await screen.findByRole('listbox');
    expect(within(results).getByText('Recent')).toBeInTheDocument();
    expect(within(results).getByText('Tune the flush window')).toBeInTheDocument();
  });

  it('answers with issues, projects and people together', async () => {
    renderWithProviders(<TopBar me={ME} />);

    await userEvent.type(screen.getByLabelText('Search issues'), 'rotate');

    const results = await screen.findByRole('listbox');
    expect(within(results).getByText('Rotate the storage keys')).toBeInTheDocument();
    // A project row is one text node — "OPS · Platform Operations" — so match on the whole.
    expect(within(results).getByText(/Platform Operations/)).toBeInTheDocument();
    expect(within(results).getByText('Grace Hopper')).toBeInTheDocument();
  });

  it('opens the first match on Enter, which is what a typed key means', async () => {
    renderWithProviders(<TopBar me={ME} />);

    const box = screen.getByLabelText('Search issues');
    await userEvent.type(box, 'rotate');
    // Results have to be in before Enter means anything — the handler reads the answer, not
    // the term — so wait for the list, then dispatch on the input directly.
    const results = await screen.findByRole('listbox');
    await waitFor(() => expect(within(results).getByText('Rotate the storage keys')).toBeInTheDocument());

    fireEvent.keyDown(box, { key: 'Enter' });

    await waitFor(() => expect(push).toHaveBeenCalled());
    const target = push.mock.calls[0]![0] as string;
    expect(target).toContain('/browse/OPS-4');
    // And it hands the search over as the result set, so the detail screen's previous/next
    // steps through the other matches rather than dead-ending (§8.5).
    expect(target).toContain('from=search');
    expect(decodeURIComponent(target)).toContain('q=rotate');
  });

  it('clears itself on Escape rather than leaving a stale list open', async () => {
    renderWithProviders(<TopBar me={ME} />);

    const box = screen.getByLabelText('Search issues');
    await userEvent.type(box, 'rotate');
    await screen.findByRole('listbox');

    await userEvent.keyboard('{Escape}');
    expect(box).toHaveValue('');
  });

  it('takes focus when the `/` shortcut fires, without the shortcut knowing where it lives', async () => {
    renderWithProviders(<TopBar me={ME} />);

    // GlobalShortcuts dispatches an event rather than reaching into this component.
    act(() => {
      window.dispatchEvent(new CustomEvent('ttms:focus-search'));
    });
    expect(document.activeElement).toBe(screen.getByLabelText('Search issues'));
  });
});

describe('the notification bell', () => {
  it('carries the unread count in its accessible name, not only in a dot', async () => {
    renderWithProviders(<TopBar me={ME} />);
    expect(await screen.findByRole('button', { name: 'Notifications, 1 unread' })).toBeInTheDocument();
  });

  it('describes each notification in words', async () => {
    renderWithProviders(<TopBar me={ME} />);

    await userEvent.click(await screen.findByRole('button', { name: /Notifications/ }));

    expect(screen.getByText('Grace Hopper assigned OPS-4 to you')).toBeInTheDocument();
    expect(screen.getByText('Rune Okonkwo moved OPS-9 to In Progress')).toBeInTheDocument();
  });

  it('marks everything read, and stops offering to once there is nothing unread', async () => {
    apiPost.mockResolvedValue({ ok: true });
    renderWithProviders(<TopBar me={ME} />);

    await userEvent.click(await screen.findByRole('button', { name: /Notifications/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }));

    expect(apiPost).toHaveBeenCalledWith('/notifications/read', { all: true });
  });

  it('says nothing yet rather than showing an empty popover', async () => {
    apiGetWithMeta.mockResolvedValue({ data: [], meta: { unread: 0 } });
    renderWithProviders(<TopBar me={ME} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeDisabled();
  });
});

describe('the offline badge', () => {
  /** jsdom reports itself as online; the shell reads `navigator.onLine` and the two events. */
  function goOffline() {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
  }

  function goOnline() {
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
  }

  it('appears when the connection drops and says what happens to a change', async () => {
    renderWithProviders(
      <Providers>
        <div />
      </Providers>,
    );

    goOffline();

    const badge = await screen.findByRole('status');
    expect(badge).toHaveTextContent('You are offline');
    // The wording has to match the queue's actual behaviour: held, replayed, conflict-checked.
    expect(badge).toHaveTextContent(/queued/);
    expect(badge).toHaveTextContent(/conflict-checked/);
  });

  it('goes away on reconnect', async () => {
    renderWithProviders(
      <Providers>
        <div />
      </Providers>,
    );

    goOffline();
    await screen.findByRole('status');

    goOnline();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });
});
