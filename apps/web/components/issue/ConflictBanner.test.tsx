// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConflictBanner } from './ConflictBanner';
import { anIssue } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';

/**
 * The 409 banner (§7, §10, §15).
 *
 * The clause it exists for is "nothing is ever silently overwritten": a concurrent edit
 * has to be shown, field by field, and neither version may be written until the person
 * chooses. That is what these assertions hold in place.
 */

const mine = anIssue({
  summary: 'Rotate the storage keys',
  priority: 'high',
  labels: ['infra'],
  updated_at: '2026-08-10T09:00:00.000Z',
});

const theirs = anIssue({
  summary: 'Rotate storage keys quarterly',
  priority: 'highest',
  labels: ['infra'],
  updated_at: '2026-08-10T09:05:00.000Z',
});

describe('what it shows', () => {
  it('announces itself and explains that nothing was lost', () => {
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: theirs, fields: ['summary'] }}
        mine={mine}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent('Someone else changed this issue while you were editing.');
    expect(banner).toHaveTextContent('Nothing has been overwritten.');
  });

  it('puts both versions of each changed field side by side', () => {
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: theirs, fields: ['summary', 'priority'] }}
        mine={mine}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    const rows = screen.getAllByRole('row');
    const summaryRow = rows.find((row) => within(row).queryByText('summary'))!;
    expect(within(summaryRow).getByText('Rotate storage keys quarterly')).toBeInTheDocument();
    expect(within(summaryRow).getByText('Rotate the storage keys')).toBeInTheDocument();

    const priorityRow = rows.find((row) => within(row).queryByText('priority'))!;
    expect(within(priorityRow).getByText('highest')).toBeInTheDocument();
    expect(within(priorityRow).getByText('high')).toBeInTheDocument();
  });

  it('lists only the fields that actually differ, not everything the server named', () => {
    renderWithProviders(
      <ConflictBanner
        // The server reported labels as colliding, but both sides hold ['infra'].
        conflict={{ current: theirs, fields: ['summary', 'labels'] }}
        mine={mine}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    expect(screen.getByText('summary')).toBeInTheDocument();
    expect(screen.queryByText('labels')).not.toBeInTheDocument();
  });

  it('shows an em dash for an empty value rather than a blank cell', () => {
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: anIssue({ resolution: 'Completed' }), fields: ['resolution'] }}
        mine={anIssue({ resolution: null })}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    const row = screen.getAllByRole('row').find((candidate) => within(candidate).queryByText('resolution'))!;
    expect(within(row).getByText('Completed')).toBeInTheDocument();
    expect(within(row).getByText('—')).toBeInTheDocument();
  });

  it('joins a list value rather than printing an object', () => {
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: anIssue({ labels: ['infra', 'urgent'] }), fields: ['labels'] }}
        mine={anIssue({ labels: ['infra'] })}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    expect(screen.getByText('infra, urgent')).toBeInTheDocument();
  });
});

describe('what it does', () => {
  it('hands back exactly the changed fields on keep-mine', async () => {
    const onKeepMine = vi.fn();
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: theirs, fields: ['summary', 'priority', 'labels'] }}
        mine={mine}
        onKeepMine={onKeepMine}
        onTakeTheirs={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    // labels did not differ, so it must not be written back.
    expect(onKeepMine).toHaveBeenCalledWith(['summary', 'priority']);
  });

  it('takes theirs without writing anything', async () => {
    const onTakeTheirs = vi.fn();
    const onKeepMine = vi.fn();
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: theirs, fields: ['summary'] }}
        mine={mine}
        onKeepMine={onKeepMine}
        onTakeTheirs={onTakeTheirs}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Take theirs' }));
    expect(onTakeTheirs).toHaveBeenCalledOnce();
    expect(onKeepMine).not.toHaveBeenCalled();
  });

  it('still offers both choices when the difference cannot be shown as a table', () => {
    renderWithProviders(
      <ConflictBanner
        conflict={{ current: mine, fields: [] }}
        mine={mine}
        onKeepMine={vi.fn()}
        onTakeTheirs={vi.fn()}
      />,
    );

    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Take theirs' })).toBeInTheDocument();
  });
});
