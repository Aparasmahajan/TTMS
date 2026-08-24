// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }) }));

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return { ...actual, apiGet: (path: string) => apiGet(path), apiPost: (path: string, body: unknown) => apiPost(path, body) };
});

import { CreateIssueModal } from './CreateIssueModal';
import { aUser } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';
import { useTransientStore, useUiStore } from '@/lib/client/stores';

/**
 * The create modal (§8.7). The behaviours worth holding: a missing summary is refused on
 * the client with focus moved to the offending field, "create another" keeps the project
 * and type while clearing the rest, and a draft survives an accidental dismissal.
 */

const PROJECT = {
  id: 'project-1',
  tenant_id: 'tenant-1',
  key: 'OPS',
  name: 'Operations',
  description: '',
  lead_user_id: null,
  issue_counter: 3,
  features: { agile: true },
  default_assignee: 'unassigned',
  archived: false,
  created_at: '2026-01-01T00:00:00.000Z',
};

const TYPES = [
  { id: 'type-1', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Task', icon_key: 'square', color_key: 'neutral', is_subtask: false, is_epic: false, order_index: 0 },
  { id: 'type-2', tenant_id: 'tenant-1', project_id: 'project-1', name: 'Bug', icon_key: 'triangle', color_key: 'neutral', is_subtask: false, is_epic: false, order_index: 1 },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useUiStore.setState({ lastCreateContext: {} });
  useTransientStore.setState({ createModalOpen: true, createModalDefaults: {} });

  apiGet.mockImplementation((path: string) => {
    if (path === '/projects') return Promise.resolve([PROJECT]);
    if (path.startsWith('/projects/project-1/members')) return Promise.resolve([{ user: aUser() }]);
    if (path.startsWith('/projects/')) return Promise.resolve({ project: PROJECT, issueTypes: TYPES });
    if (path.startsWith('/sprints')) return Promise.resolve([]);
    return Promise.resolve([]);
  });
});

async function openModal() {
  const view = renderWithProviders(<CreateIssueModal />);
  // Wait for the project bundle, which is what populates the type list.
  await screen.findByRole('dialog');
  await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/projects'));
  return view;
}

describe('validation', () => {
  it('refuses an empty summary on the client and says so', async () => {
    await openModal();

    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('A summary is required.')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('puts focus on the field that is wrong', async () => {
    await openModal();
    const summary = screen.getByLabelText(/summary/i);

    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(summary).toHaveFocus());
  });

  it('does not accept a summary of only whitespace', async () => {
    await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), '   ');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('A summary is required.')).toBeInTheDocument();
    expect(apiPost).not.toHaveBeenCalled();
  });
});

describe('creating', () => {
  it('posts the trimmed summary and splits labels on commas', async () => {
    apiPost.mockResolvedValue({ id: 'issue-9', key: 'OPS-9' });
    await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), '  Rotate the keys  ');
    await userEvent.type(screen.getByLabelText(/labels/i), 'infra, urgent ,');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledOnce());
    const [path, body] = apiPost.mock.calls[0]!;
    expect(path).toBe('/issues');
    expect(body).toMatchObject({
      project_id: 'project-1',
      summary: 'Rotate the keys',
      labels: ['infra', 'urgent'],
    });
  });

  it('opens the new issue when "create another" is off', async () => {
    apiPost.mockResolvedValue({ id: 'issue-9', key: 'OPS-9' });
    await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), 'One and done');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/browse/OPS-9'));
  });

  it('stays open and clears the summary when "create another" is on', async () => {
    apiPost.mockResolvedValue({ id: 'issue-9', key: 'OPS-9' });
    await openModal();

    await userEvent.click(screen.getByLabelText('Create another'));
    await userEvent.type(screen.getByLabelText(/summary/i), 'First of several');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(screen.getByLabelText(/summary/i)).toHaveValue(''));
    expect(push).not.toHaveBeenCalled();
    // The project is retained, so the next one lands in the same place.
    expect(useUiStore.getState().lastCreateContext.projectId).toBe('project-1');
  });

  it('surfaces a server refusal instead of closing over it', async () => {
    const { ApiError } = await import('@/lib/client/api');
    apiPost.mockRejectedValue(new ApiError('validation_failed', 'Summary is too long for this project'));
    await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), 'Something');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Summary is too long for this project')).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('draft recovery', () => {
  it('keeps what was typed so an accidental dismissal does not lose it', async () => {
    const { unmount } = await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), 'Half-written thought');
    await waitFor(() => expect(localStorage.getItem('ttms.createDraft')).toContain('Half-written thought'));

    unmount();
    await openModal();

    expect(await screen.findByDisplayValue('Half-written thought')).toBeInTheDocument();
  });

  it('clears the draft once the issue is created', async () => {
    apiPost.mockResolvedValue({ id: 'issue-9', key: 'OPS-9' });
    await openModal();

    await userEvent.type(screen.getByLabelText(/summary/i), 'Finished thought');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    await waitFor(() => expect(localStorage.getItem('ttms.createDraft')).toBeNull());
  });
});
