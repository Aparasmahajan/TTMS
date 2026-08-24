// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  useParams: () => ({ key: 'OPS' }),
  useSearchParams: () => new URLSearchParams(),
}));

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return {
    ...actual,
    apiGet: (path: string) => apiGet(path),
    apiPost: (path: string, body: unknown) => apiPost(path, body),
    apiPatch: (path: string, body: unknown) => apiPatch(path, body),
  };
});

import { BoardView } from './BoardView';
import { anIssue, aUser } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';
import { useUiStore } from '@/lib/client/stores';

/**
 * The board (§8.3).
 *
 * Covers what the board decides rather than what dnd-kit does: which cards land in which
 * column, what the header says about a WIP limit, what the quick filters remove, how
 * swimlanes group, and the keyboard path — arrows, Enter, `i`, and `1`…`9` driving the
 * shared workflow engine.
 *
 * Two things are deliberately not here. Pointer drag needs a real layout, so it lives in
 * `e2e/board.spec.ts`, and the keyboard drag is asserted in `e2e/accessibility.spec.ts`.
 * Virtualization past 100 cards needs measured heights, which jsdom does not have — a
 * component test of it would pass on an empty column; the ordering it depends on is covered
 * by `packages/core/src/__tests__/scale.test.ts` at 500 cards.
 */

const PROJECT = {
  id: 'project-1',
  tenant_id: 'tenant-1',
  key: 'OPS',
  name: 'Platform Operations',
  description: '',
  lead_user_id: 'user-1',
  issue_counter: 9,
  features: { agile: true },
  default_assignee: 'unassigned',
  archived: false,
  created_at: '2026-01-01T00:00:00.000Z',
};

const STATUSES = [
  { id: 'status-1', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Open', category: 'todo', order_index: 0, wip_limit: null },
  { id: 'status-2', tenant_id: 'tenant-1', project_id: 'project-1', name: 'In Progress', category: 'in_progress', order_index: 1, wip_limit: 2 },
  { id: 'status-3', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Done', category: 'done', order_index: 2, wip_limit: null },
];

const TYPES = [
  { id: 'type-1', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Task', icon_key: 'square', color_key: 'neutral', is_subtask: false, is_epic: false, order_index: 0 },
];

const ADA = aUser({ id: 'user-1', display_name: 'Ada Lovelace' });
const GRACE = aUser({ id: 'user-2', display_name: 'Grace Hopper', email: 'grace@example.com' });

const ISSUES = [
  anIssue({ id: 'i1', key: 'OPS-1', summary: 'Rotate the storage keys', status_id: 'status-1', rank: 'a', assignee_id: 'user-1', assignee_name: 'Ada Lovelace' }),
  anIssue({ id: 'i2', key: 'OPS-2', summary: 'Tune the flush window', status_id: 'status-1', rank: 'b', assignee_id: null, assignee_name: null, labels: ['infra'] }),
  anIssue({ id: 'i3', key: 'OPS-3', summary: 'Document the restore path', status_id: 'status-2', rank: 'c', assignee_id: 'user-2', assignee_name: 'Grace Hopper' }),
  anIssue({ id: 'i4', key: 'OPS-4', summary: 'Instrument the queue', status_id: 'status-2', rank: 'd', assignee_id: 'user-2', assignee_name: 'Grace Hopper', priority: 'high' }),
  anIssue({ id: 'i5', key: 'OPS-5', summary: 'Prune old backups', status_id: 'status-2', rank: 'e', assignee_id: null, assignee_name: null }),
];

const PERMISSIONS = [
  'issue.view',
  'issue.create',
  'issue.edit.any',
  'issue.transition',
  'issue.assign',
  'issue.rank',
];

const ME = {
  user: ADA,
  tenant: { id: 'tenant-1', name: 'Northwind', slug: 'northwind', plan: 'pilot' },
  tenants: [{ id: 'tenant-1', name: 'Northwind', slug: 'northwind' }],
  orgPermissions: [],
  orgRoleKeys: [],
  projects: [{ projectId: 'project-1', projectKey: 'OPS', permissions: PERMISSIONS, roleKeys: ['member'] }],
};

function boardPayload(issues = ISSUES) {
  return {
    project: PROJECT,
    statuses: STATUSES,
    issueTypes: TYPES,
    sprints: [],
    activeSprintId: null,
    scopedSprintId: null,
    issues,
    people: [ADA, GRACE],
    allUsers: [ADA, GRACE],
    permissions: PERMISSIONS,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUiStore.setState({ boardPrefs: {} });

  apiGet.mockImplementation((path: string) => {
    if (path === '/me') return Promise.resolve(ME);
    if (path.startsWith('/boards/')) return Promise.resolve(boardPayload());
    if (path.startsWith('/issues/')) {
      return Promise.resolve({
        issue: ISSUES[0],
        transitions: [
          { to_status_id: 'status-2', name: 'Start work', requiredFields: [] },
          { to_status_id: 'status-3', name: 'Resolve', requiredFields: ['resolution'] },
        ],
      });
    }
    return Promise.resolve([]);
  });
});

async function renderBoard() {
  const view = renderWithProviders(<BoardView projectKey="OPS" projectId="project-1" />);
  await screen.findByText('Rotate the storage keys');
  return view;
}

/** The cards in the column with the given status name. */
function column(name: string): HTMLElement {
  const header = screen.getByText(new RegExp(`^${name}`, 'i'));
  const element = header.closest('.board-column');
  expect(element, `the ${name} column`).not.toBeNull();
  return element as HTMLElement;
}

describe('columns', () => {
  it('draws one column per status, in the workflow’s order', async () => {
    await renderBoard();
    const headers = document.querySelectorAll('.board-column-header');
    expect([...headers].map((header) => header.textContent)).toEqual([
      expect.stringContaining('Open'),
      expect.stringContaining('In Progress'),
      expect.stringContaining('Done'),
    ]);
  });

  it('puts each card in the column its status names', async () => {
    await renderBoard();
    expect(within(column('Open')).getByText('Rotate the storage keys')).toBeInTheDocument();
    expect(within(column('In Progress')).getByText('Instrument the queue')).toBeInTheDocument();
    expect(within(column('Open')).queryByText('Instrument the queue')).not.toBeInTheDocument();
  });

  it('counts the cards in every column', async () => {
    await renderBoard();
    expect(column('In Progress').querySelector('.board-column-header')!.textContent).toContain('3');
    expect(column('Open').querySelector('.board-column-header')!.textContent).toContain('2');
  });

  it('shows the limit and warns past it, once the project enables WIP limits', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/me') return Promise.resolve(ME);
      if (path.startsWith('/boards/')) {
        return Promise.resolve({
          ...boardPayload(),
          project: { ...PROJECT, features: { agile: true, wipLimits: true } },
        });
      }
      return Promise.resolve([]);
    });
    await renderBoard();

    // In Progress holds three against a limit of two.
    const header = column('In Progress').querySelector('.board-column-header')!;
    expect(header.textContent).toContain('3 / 2');
    expect(header.className).toContain('wip-exceeded');
    expect(screen.getByText(/Over the limit of 2/)).toBeInTheDocument();

    // Open has no limit at all, so it is not a warning.
    expect(column('Open').querySelector('.board-column-header')!.className).not.toContain('wip-exceeded');
  });

  it('stays silent about limits while the feature is off, even over one', async () => {
    // `wipLimits` defaults to false, and a project with agile on but limits off must not be
    // told off for a column of three — that is the flag doing its job.
    await renderBoard();
    const header = column('In Progress').querySelector('.board-column-header')!;
    expect(header.className).not.toContain('wip-exceeded');
    expect(header.textContent).not.toContain('/');
    expect(screen.queryByText(/Over the limit/)).not.toBeInTheDocument();
  });

  it('renders an empty column rather than hiding it', async () => {
    await renderBoard();
    const done = column('Done');
    expect(done).toBeInTheDocument();
    expect(done.querySelectorAll('.card')).toHaveLength(0);
  });
});

describe('quick filters and the text filter', () => {
  it('narrows to my issues', async () => {
    await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'My issues' }));

    expect(screen.getByText('Rotate the storage keys')).toBeInTheDocument();
    expect(screen.queryByText('Instrument the queue')).not.toBeInTheDocument();
  });

  it('narrows to unassigned', async () => {
    await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'Unassigned' }));

    expect(screen.getByText('Tune the flush window')).toBeInTheDocument();
    expect(screen.getByText('Prune old backups')).toBeInTheDocument();
    expect(screen.queryByText('Rotate the storage keys')).not.toBeInTheDocument();
  });

  it('filters on free text over the key and the summary', async () => {
    await renderBoard();
    await userEvent.type(screen.getByPlaceholderText('Filter cards'), 'restore');

    await waitFor(() => expect(screen.queryByText('Rotate the storage keys')).not.toBeInTheDocument());
    expect(screen.getByText('Document the restore path')).toBeInTheDocument();
  });

  it('says so when a filter leaves nothing, rather than showing empty columns', async () => {
    await renderBoard();
    await userEvent.type(screen.getByPlaceholderText('Filter cards'), 'nothing matches this');

    await waitFor(() => expect(document.querySelectorAll('.card')).toHaveLength(0));
    expect(screen.getByText(/no (cards|issues)/i)).toBeInTheDocument();
  });
});

describe('swimlanes', () => {
  it('groups by assignee, with one lane per person and one for nobody', async () => {
    await renderBoard();

    await userEvent.selectOptions(screen.getByLabelText(/swimlane/i), 'assignee');

    const lanes = [...document.querySelectorAll('.swimlane-header')].map((lane) => lane.textContent);
    expect(lanes.some((lane) => lane?.includes('Ada Lovelace'))).toBe(true);
    expect(lanes.some((lane) => lane?.includes('Grace Hopper'))).toBe(true);
    expect(lanes.some((lane) => /unassigned/i.test(lane ?? ''))).toBe(true);
  });

  it('remembers the choice per project, so returning to a board keeps it', async () => {
    await renderBoard();
    await userEvent.selectOptions(screen.getByLabelText(/swimlane/i), 'priority');

    await waitFor(() => expect(useUiStore.getState().boardPrefs.OPS?.swimlane).toBe('priority'));
  });
});

describe('the keyboard path', () => {
  it('moves focus with the arrow keys and opens with Enter', async () => {
    await renderBoard();

    const first = screen.getByRole('button', { name: /OPS-1\./ });
    first.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-issue-id', 'i2'));

    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-issue-id', 'i3'));

    await userEvent.keyboard('{Enter}');
    expect(push).toHaveBeenCalledWith(expect.stringContaining('/browse/OPS-3'));
  });

  it('assigns to me with `i`', async () => {
    apiPatch.mockResolvedValue({ ...ISSUES[0], assignee_id: 'user-1' });
    await renderBoard();

    screen.getByRole('button', { name: /OPS-2\./ }).focus();
    await userEvent.keyboard('i');

    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith('/issues/i2', expect.objectContaining({ assignee_id: 'user-1' })),
    );
  });

  it('transitions with `1`, through the transitions the server allows', async () => {
    apiPost.mockResolvedValue(ISSUES[0]);
    await renderBoard();

    screen.getByRole('button', { name: /OPS-1\./ }).focus();
    await userEvent.keyboard('1');

    // The first allowed transition, not the first status: the engine decides, not the board.
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/issues/i1/transition', expect.objectContaining({ to_status_id: 'status-2' })),
    );
  });

  it('says so when there is no nth transition rather than doing nothing', async () => {
    const { useTransientStore } = await import('@/lib/client/stores');
    await renderBoard();

    screen.getByRole('button', { name: /OPS-1\./ }).focus();
    await userEvent.keyboard('9');

    // The toast region belongs to the shell, so the assertion is on the store it renders.
    await waitFor(() =>
      expect(useTransientStore.getState().toasts.map((entry) => entry.message).join(' ')).toMatch(
        /no transition 9/i,
      ),
    );
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('permissions', () => {
  it('explains a control it has disabled rather than ignoring the key', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/me') {
        return Promise.resolve({
          ...ME,
          projects: [{ projectId: 'project-1', projectKey: 'OPS', permissions: ['issue.view'], roleKeys: ['viewer'] }],
        });
      }
      if (path.startsWith('/boards/')) return Promise.resolve(boardPayload());
      return Promise.resolve([]);
    });

    const { useTransientStore } = await import('@/lib/client/stores');
    await renderBoard();
    screen.getByRole('button', { name: /OPS-2\./ }).focus();
    await userEvent.keyboard('i');

    // A viewer's keypress is answered with the missing permission, not with silence.
    await waitFor(() =>
      expect(useTransientStore.getState().toasts.map((entry) => entry.message).join(' ')).toMatch(/issue\.assign/),
    );
    expect(apiPatch).not.toHaveBeenCalled();
  });
});
