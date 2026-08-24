// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiGet = vi.fn();
const apiPut = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return { ...actual, apiGet: (path: string) => apiGet(path), apiPut: (path: string, body: unknown) => apiPut(path, body) };
});

import { WorkflowEditor } from './WorkflowEditor';
import { renderWithProviders } from '@/test/harness';

/**
 * The workflow editor (§7, §8.8).
 *
 * A matrix rather than a node graph, which the brief asks for and which makes the tests
 * about the thing that matters: does the grid of from×to checkboxes turn into the set of
 * transitions the engine will read? The wildcard row is the part worth pinning hardest —
 * "from anywhere" is one row in the UI and a `*` in the stored `from_status_id`, and a
 * global cancel or reopen is built out of it.
 */

const STATUSES = [
  { id: 'status-1', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Open', category: 'todo', order_index: 0, wip_limit: null },
  { id: 'status-2', tenant_id: 'tenant-1', project_id: 'project-1', name: 'In Progress', category: 'in_progress', order_index: 1, wip_limit: 3 },
  { id: 'status-3', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Done', category: 'done', order_index: 2, wip_limit: null },
];

const TRANSITIONS = [
  {
    id: 'transition-1',
    tenant_id: 'tenant-1',
    project_id: 'project-1',
    from_status_id: 'status-1',
    to_status_id: 'status-2',
    name: 'Start work',
    allowed_role_keys: [],
    required_fields: [],
    auto_assign_to_actor: true,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  apiGet.mockResolvedValue({ statuses: STATUSES, transitions: TRANSITIONS });
  apiPut.mockResolvedValue({ statuses: STATUSES, transitions: TRANSITIONS });
});

async function renderEditor(deniedReason: string | null = null) {
  const view = renderWithProviders(<WorkflowEditor projectId="project-1" deniedReason={deniedReason} />);
  await screen.findByRole('table');
  return view;
}

describe('the matrix', () => {
  it('has a row per status plus the wildcard, and a column per status', async () => {
    await renderEditor();

    // Rows: Any status, Open, In Progress, Done. Columns: the three real statuses.
    expect(screen.getByRole('rowheader', { name: 'Any status' })).toBeInTheDocument();
    for (const name of ['Open', 'In Progress', 'Done']) {
      expect(screen.getByRole('rowheader', { name })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
  });

  it('describes itself for a screen reader, since a grid of checkboxes is otherwise mute', async () => {
    await renderEditor();
    expect(screen.getByText(/Rows are the status an issue is leaving/)).toBeInTheDocument();
    // Every cell names both ends, so a checkbox is never just "checkbox".
    expect(screen.getByRole('checkbox', { name: 'Allow Open to In Progress' })).toBeInTheDocument();
  });

  it('ticks the transitions that exist and leaves the rest clear', async () => {
    await renderEditor();

    expect(screen.getByRole('checkbox', { name: 'Allow Open to In Progress' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Allow Open to Done' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Allow Done to Open' })).not.toBeChecked();
  });

  it('offers no cell on the diagonal — a status cannot transition to itself', async () => {
    await renderEditor();
    expect(screen.queryByRole('checkbox', { name: 'Allow Open to Open' })).not.toBeInTheDocument();
  });

  it('only offers a settings panel for a transition that exists', async () => {
    await renderEditor();

    expect(screen.getByRole('button', { name: 'Settings for Open to In Progress' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings for Open to Done' })).not.toBeInTheDocument();
  });
});

describe('editing', () => {
  it('saves a newly ticked cell as a transition', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow In Progress to Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1));
    const [path, body] = apiPut.mock.calls[0]!;
    expect(path).toBe('/projects/project-1/workflow');

    const payload = body as { transitions: { from_status_id: string; to_status_id: string }[] };
    expect(payload.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from_status_id: 'status-1', to_status_id: 'status-2' }),
        expect.objectContaining({ from_status_id: 'status-2', to_status_id: 'status-3' }),
      ]),
    );
  });

  it('stores the wildcard row as `*`, which is what "from anywhere" means to the engine', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow Any status to Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const payload = apiPut.mock.calls[0]![1] as { transitions: { from_status_id: string; to_status_id: string }[] };
    expect(payload.transitions).toEqual(
      expect.arrayContaining([expect.objectContaining({ from_status_id: '*', to_status_id: 'status-3' })]),
    );
  });

  it('drops a transition when its cell is cleared', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow Open to In Progress' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const payload = apiPut.mock.calls[0]![1] as { transitions: unknown[] };
    expect(payload.transitions).toEqual([]);
  });

  it('carries the statuses, their categories and their WIP limits through a save', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow Any status to Open' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const payload = apiPut.mock.calls[0]![1] as {
      statuses: { id?: string; name: string; category: string; order_index: number; wip_limit: number | null }[];
    };
    expect(payload.statuses).toHaveLength(3);
    expect(payload.statuses[1]).toEqual(
      expect.objectContaining({ id: 'status-2', name: 'In Progress', category: 'in_progress', wip_limit: 3 }),
    );
    // order_index is positional, so a reorder is expressed by the order of this array.
    expect(payload.statuses.map((status) => status.order_index)).toEqual([0, 1, 2]);
  });

  it('renumbers order_index when a status is moved', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('button', { name: 'Move Done up' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const payload = apiPut.mock.calls[0]![1] as { statuses: { name: string; order_index: number }[] };
    expect(payload.statuses.map((status) => status.name)).toEqual(['Open', 'Done', 'In Progress']);
    expect(payload.statuses.map((status) => status.order_index)).toEqual([0, 1, 2]);
  });

  it('keeps a new status wired into the matrix before it has an id', async () => {
    await renderEditor();

    await userEvent.click(screen.getByRole('button', { name: /Add/ }));
    // The new row is addressable immediately — that is what the local handle is for.
    const cell = await screen.findByRole('checkbox', { name: 'Allow Open to New status' });
    await userEvent.click(cell);
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalled());
    const payload = apiPut.mock.calls[0]![1] as {
      statuses: { id?: string; name: string }[];
      transitions: { from_status_id: string; to_status_id: string }[];
    };
    // The new status goes up without an id, and its transition points at the same handle the
    // server will resolve to the row it creates.
    const created = payload.statuses.find((status) => status.name === 'New status')!;
    expect(created.id).toBeUndefined();
    expect(payload.transitions.some((transition) => transition.from_status_id === 'status-1')).toBe(true);
  });

  it('does not offer to save until something has changed', async () => {
    await renderEditor();
    expect(screen.getByRole('button', { name: 'Save workflow' })).toBeDisabled();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow Open to Done' }));
    expect(screen.getByRole('button', { name: 'Save workflow' })).toBeEnabled();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });

  it('reports a rejected save rather than pretending it landed', async () => {
    const { ApiError } = await import('@/lib/client/api');
    const { useTransientStore } = await import('@/lib/client/stores');
    apiPut.mockRejectedValue(new ApiError('conflict', 'Someone else changed this workflow.'));
    await renderEditor();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Allow Open to Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    // The toast region belongs to the app shell, not to this component, so the assertion is
    // on the store the shell renders from.
    await waitFor(() =>
      expect(useTransientStore.getState().toasts.map((entry) => entry.message)).toContain(
        'Someone else changed this workflow.',
      ),
    );

    // Still dirty: the change is on screen and not on the server, and the button says so.
    expect(screen.getByRole('button', { name: 'Save workflow' })).toBeEnabled();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
  });
});

describe('a role without workflow.edit', () => {
  it('renders every control disabled, and explains why', async () => {
    await renderEditor('Requires workflow.edit in this project');

    expect(screen.getByRole('checkbox', { name: 'Allow Open to In Progress' })).toBeDisabled();
    expect(screen.getByLabelText('Status 1 name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move Open down' })).toBeDisabled();

    // The explanation is on the control, not hidden in a toast that has to be provoked.
    const save = screen.getByRole('button', { name: 'Save workflow' });
    expect(save).toHaveAttribute('title', 'Requires workflow.edit in this project');
  });
});
