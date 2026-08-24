// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const replace = vi.fn();
let searchParams = new URLSearchParams();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace, refresh: vi.fn(), back: vi.fn() }),
  useParams: () => ({ key: 'OPS' }),
  useSearchParams: () => searchParams,
  usePathname: () => '/issues',
}));

/**
 * jsdom gives every element a height of zero, so a real virtualizer computes a window of no
 * rows and the grid renders empty — every assertion below would fail on nothing rather than
 * on the component. The stub windows nothing and hands back every row; what it removes from
 * the test is precisely the measurement, which jsdom could not exercise anyway. Virtualized
 * behaviour under a real layout is covered in `e2e/screens.spec.ts`, and the ordering and
 * paging it sits on are covered at 20,000 rows in `packages/core/src/__tests__/scale.test.ts`.
 */
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: () => number }) => {
    const size = estimateSize();
    return {
      getTotalSize: () => count * size,
      getVirtualItems: () =>
        Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * size, size })),
      measureElement: () => undefined,
    };
  },
}));

const apiGetWithMeta = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return {
    ...actual,
    apiGet: (path: string) => apiGetWithMeta(path).then((result: { data: unknown }) => result.data),
    apiGetWithMeta: (path: string) => apiGetWithMeta(path),
    apiPost: (path: string, body: unknown) => apiPost(path, body),
    apiPatch: (path: string, body: unknown) => apiPatch(path, body),
  };
});

import { IssueListView } from './IssueListView';
import { anIssue, aUser } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';

/**
 * The list view (§8.6).
 *
 * The behaviour worth pinning is the one the brief calls out twice: the chips and the text
 * query are two views of **one** JSON object, so editing either must move the other, and
 * the whole filter state lives in the URL so a view can be pasted to someone else. After
 * that: sorting, bulk actions over a selection, and what a bad query does.
 *
 * Row virtualization is not asserted here — jsdom reports every element as zero-height, so
 * the virtualizer renders an empty window and a test of it would pass on nothing. The
 * ordering and paging it sits on top of are covered by
 * `packages/core/src/__tests__/scale.test.ts` at 20,000 rows.
 */

const PROJECT = {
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
};

const ISSUES = [
  anIssue({ id: 'i1', key: 'OPS-1', summary: 'Rotate the storage keys', priority: 'high' }),
  anIssue({ id: 'i2', key: 'OPS-2', summary: 'Tune the flush window', priority: 'low' }),
  anIssue({ id: 'i3', key: 'OPS-3', summary: 'Document the restore path', priority: 'medium' }),
];

const PERMISSIONS = ['issue.view', 'issue.edit.any', 'issue.transition', 'issue.assign', 'filter.save'];

const ME = {
  user: aUser(),
  tenant: { id: 'tenant-1', name: 'Northwind', slug: 'northwind', plan: 'pilot' },
  tenants: [{ id: 'tenant-1', name: 'Northwind', slug: 'northwind' }],
  orgPermissions: PERMISSIONS,
  orgRoleKeys: ['org_admin'],
  projects: [{ projectId: 'project-1', projectKey: 'OPS', permissions: PERMISSIONS, roleKeys: ['org_admin'] }],
};

let lastIssuesPath = '';

beforeEach(() => {
  vi.clearAllMocks();
  searchParams = new URLSearchParams();
  lastIssuesPath = '';

  apiGetWithMeta.mockImplementation((path: string) => {
    if (path === '/me') return Promise.resolve({ data: ME });
    if (path === '/projects') return Promise.resolve({ data: [PROJECT] });
    if (path === '/filters') return Promise.resolve({ data: [] });
    if (path.startsWith('/issues?')) {
      lastIssuesPath = path;
      return Promise.resolve({ data: ISSUES, meta: { total: ISSUES.length, nextCursor: null } });
    }
    return Promise.resolve({ data: [] });
  });
});

async function renderList() {
  const view = renderWithProviders(<IssueListView />);
  await screen.findByText('Rotate the storage keys');
  return view;
}

/** The query the view last asked the server for, decoded. */
function sentQuery(): string {
  const match = /query=([^&]*)/.exec(lastIssuesPath);
  return decodeURIComponent(match?.[1] ?? '');
}

describe('the chips and the query box are one object', () => {
  it('turns a typed query into chips', async () => {
    await renderList();

    const box = screen.getByLabelText('Query');
    await userEvent.clear(box);
    await userEvent.type(box, 'priority = "high"');

    // The chip bar is generated from the parsed query, not from what was typed. Scoped to
    // the chip, because "high" is also a value in the priority column of a row.
    const chip = await waitFor(() => {
      const element = screen.getByText('priority').closest('.chip');
      expect(element).not.toBeNull();
      return element as HTMLElement;
    });
    expect(within(chip).getByText('=')).toBeInTheDocument();
    expect(within(chip).getByText('high')).toBeInTheDocument();
    expect(within(chip).getByRole('button', { name: 'Remove priority filter' })).toBeInTheDocument();
  });

  it('turns a removed chip back into a query', async () => {
    searchParams = new URLSearchParams({ q: 'priority = "high" AND assignee = "nobody"' });
    await renderList();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove priority filter' })).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Remove priority filter' }));

    // What is left is a query the parser produced, not string surgery on the old one.
    await waitFor(() => expect(screen.getByLabelText('Query')).toHaveValue('assignee = "nobody"'));
  });

  it('says a query is more complex than the chips can show rather than losing it', async () => {
    searchParams = new URLSearchParams({ q: '(priority = "high" OR priority = "highest") AND status = "Open"' });
    await renderList();

    expect(await screen.findByText('Advanced query')).toBeInTheDocument();
    // And the query itself is intact, which is the point of saying so.
    expect(screen.getByLabelText('Query')).toHaveValue(
      '(priority = "high" OR priority = "highest") AND status = "Open"',
    );
  });

  it('keeps the whole view in the URL, so it can be pasted', async () => {
    await renderList();

    const box = screen.getByLabelText('Query');
    await userEvent.clear(box);
    await userEvent.type(box, 'priority = "low"');

    // The URL is written after the query settles — the box is debounced by 300ms and every
    // keystroke restarts it — so this waits past the default window for the call that
    // carries the finished query, rather than for the first one.
    await waitFor(
      () => {
        // Read the parameter rather than the string: URLSearchParams encodes a space as `+`,
        // which decodeURIComponent leaves alone, so a substring match on the decoded URL
        // never finds the query.
        const queries = replace.mock.calls.map(
          ([url]) => new URL(String(url), 'http://localhost').searchParams.get('q'),
        );
        expect(queries).toContain('priority = "low"');
      },
      { timeout: 3_000 },
    );
  });

  it('reports a broken query with its position, and does not ask the server', async () => {
    await renderList();
    const callsBefore = apiGetWithMeta.mock.calls.filter(([path]) => String(path).startsWith('/issues?')).length;

    const box = screen.getByLabelText('Query');
    await userEvent.clear(box);
    await userEvent.type(box, 'priority == ');

    const error = await screen.findByRole('alert');
    expect(error.textContent).toMatch(/position \d+/);
    expect(box).toHaveAttribute('aria-invalid', 'true');

    const callsAfter = apiGetWithMeta.mock.calls.filter(([path]) => String(path).startsWith('/issues?')).length;
    expect(callsAfter).toBe(callsBefore);
  });
});

describe('sorting', () => {
  it('sorts by a column, then reverses on a second click, through the query', async () => {
    await renderList();

    await userEvent.click(screen.getByRole('button', { name: 'Priority, not sorted' }));
    await waitFor(() => expect(sentQuery()).toContain('ORDER BY priority ASC'));

    await userEvent.click(screen.getByRole('button', { name: 'Priority, sorted ascending' }));
    await waitFor(() => expect(sentQuery()).toContain('ORDER BY priority DESC'));
  });

  it('announces the sort state in the control’s name rather than with an invalid attribute', async () => {
    await renderList();
    // aria-sort is only legal on a columnheader; the header here is a button, so the state
    // has to be in the name. (Found by axe — see e2e/accessibility.spec.ts.)
    const header = screen.getByRole('button', { name: 'Key, not sorted' });
    expect(header).not.toHaveAttribute('aria-sort');
  });
});

describe('the column resizer', () => {
  it('is a splitter that announces its width, and moves with the arrow keys', async () => {
    await renderList();

    const resizer = screen.getByRole('separator', { name: 'Resize the Key column' });
    const before = Number(resizer.getAttribute('aria-valuenow'));
    expect(before).toBeGreaterThan(0);

    resizer.focus();
    await userEvent.keyboard('{ArrowRight}');

    await waitFor(() => expect(Number(resizer.getAttribute('aria-valuenow'))).toBeGreaterThan(before));
    expect(resizer).toHaveAttribute('aria-valuemin');
    expect(resizer).toHaveAttribute('aria-valuemax');
  });
});

describe('selection and bulk actions', () => {
  it('shows the bulk bar only once something is selected', async () => {
    await renderList();
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('Select OPS-1'));
    expect(screen.getByRole('region', { name: 'Bulk actions' })).toBeInTheDocument();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('selects every row from the header, and clears again', async () => {
    await renderList();

    await userEvent.click(screen.getByLabelText('Select all'));
    expect(screen.getByText('3 selected')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('sends one bulk request for the whole selection', async () => {
    apiPost.mockResolvedValue({ succeeded: ['i1', 'i2'], failed: [] });
    await renderList();

    await userEvent.click(screen.getByLabelText('Select OPS-1'));
    await userEvent.click(screen.getByLabelText('Select OPS-2'));
    await userEvent.selectOptions(screen.getByLabelText('Set priority'), 'highest');

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    expect(apiPost).toHaveBeenCalledWith('/issues/bulk', {
      issue_ids: ['i1', 'i2'],
      action: { kind: 'set_priority', priority: 'highest' },
    });
  });

  it('reports a partial refusal instead of claiming everything worked', async () => {
    const { useTransientStore } = await import('@/lib/client/stores');
    apiPost.mockResolvedValue({
      succeeded: ['i1'],
      failed: [{ id: 'i2', message: 'Requires issue.edit.any in this project' }],
    });
    await renderList();

    await userEvent.click(screen.getByLabelText('Select all'));
    await userEvent.selectOptions(screen.getByLabelText('Set priority'), 'low');

    // The toast region is the shell's; this component only pushes onto the store.
    await waitFor(() => {
      const messages = useTransientStore.getState().toasts.map((entry) => entry.message);
      expect(messages.some((message) => /1 updated, 1 refused/.test(message))).toBe(true);
      expect(messages.some((message) => /Requires issue\.edit\.any/.test(message))).toBe(true);
    });
  });
});

describe('states', () => {
  it('draws an empty state rather than an empty grid', async () => {
    apiGetWithMeta.mockImplementation((path: string) => {
      if (path === '/me') return Promise.resolve({ data: ME });
      if (path === '/projects') return Promise.resolve({ data: [PROJECT] });
      if (path === '/filters') return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [], meta: { total: 0, nextCursor: null } });
    });

    renderWithProviders(<IssueListView />);
    expect(await screen.findByText(/no issues/i)).toBeInTheDocument();
  });

  it('offers a retry when the request fails', async () => {
    const { ApiError } = await import('@/lib/client/api');
    apiGetWithMeta.mockImplementation((path: string) => {
      if (path === '/me') return Promise.resolve({ data: ME });
      if (path === '/projects') return Promise.resolve({ data: [PROJECT] });
      if (path === '/filters') return Promise.resolve({ data: [] });
      return Promise.reject(new ApiError('internal', 'Something went wrong on our side.'));
    });

    renderWithProviders(<IssueListView />);
    expect(await screen.findByText('Something went wrong on our side.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeInTheDocument();
  });

  it('renders a row per issue with the key as a link', async () => {
    await renderList();
    const rows = document.querySelectorAll('.list-grid:not(.list-header)');
    expect(rows).toHaveLength(3);
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'OPS-1' })).toBeInTheDocument();
  });
});
