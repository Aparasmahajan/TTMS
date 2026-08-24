// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { permissionDeniedReason } from '@ttms/shared';
import {
  DeniedState,
  EmptyState,
  ErrorState,
  GuardedButton,
  PriorityMarker,
  ProgressBar,
  TypeMarker,
  formatDate,
  formatRelative,
} from './primitives';
import { renderWithProviders } from '@/test/harness';

/**
 * The primitive kit carries two definition-of-done clauses on its own:
 * "every mutating control is disabled with an explanation" (§15) and "priority and type
 * are never colour alone" (§12). Both are asserted here rather than eyeballed.
 */

describe('GuardedButton', () => {
  it('works normally when nothing is denied', async () => {
    const onClick = vi.fn();
    renderWithProviders(
      <GuardedButton deniedReason={null} onClick={onClick}>
        Delete
      </GuardedButton>,
    );

    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toBeEnabled();
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('is disabled and says why, rather than failing silently', async () => {
    const onClick = vi.fn();
    const reason = permissionDeniedReason('issue.delete', 'OPS');

    renderWithProviders(
      <GuardedButton deniedReason={reason} onClick={onClick}>
        Delete
      </GuardedButton>,
    );

    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Requires issue.delete in OPS');
    expect(button).toHaveAttribute('aria-disabled', 'true');

    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('keeps its own disabled state even when permitted', () => {
    renderWithProviders(
      <GuardedButton deniedReason={null} disabled>
        Save
      </GuardedButton>,
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('markers never rely on colour', () => {
  it('gives priority a glyph and a readable name', () => {
    renderWithProviders(<PriorityMarker priority="highest" />);
    // The name is present for assistive technology even when it is not shown.
    expect(screen.getByText('Highest')).toBeInTheDocument();
    expect(screen.getByTitle('Priority: Highest')).toBeInTheDocument();
  });

  it('shows the priority name in text when asked', () => {
    renderWithProviders(<PriorityMarker priority="low" withText />);
    expect(screen.getByText('Low')).toBeVisible();
  });

  it('labels the issue type on its shape', () => {
    renderWithProviders(<TypeMarker iconKey="triangle" name="Bug" />);
    expect(screen.getByTitle('Bug')).toBeInTheDocument();
    expect(screen.getByLabelText('Type: Bug')).toBeInTheDocument();
  });

  it('falls back to a square for an unknown icon key rather than rendering nothing', () => {
    renderWithProviders(<TypeMarker iconKey="not-a-shape" name="Custom" />);
    expect(screen.getByLabelText('Type: Custom')).toBeInTheDocument();
  });
});

describe('the four screen states', () => {
  it('offers the action on an empty state', async () => {
    const onCreate = vi.fn();
    renderWithProviders(
      <EmptyState
        title="Nothing on this board"
        body="This sprint has no issues yet."
        action={<button onClick={onCreate}>Create issue</button>}
      />,
    );

    expect(screen.getByText('Nothing on this board')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create issue' }));
    expect(onCreate).toHaveBeenCalledOnce();
  });

  it('announces an error and offers a retry', async () => {
    const onRetry = vi.fn();
    renderWithProviders(<ErrorState body="The board could not be loaded." onRetry={onRetry} />);

    expect(screen.getByRole('alert')).toHaveTextContent('The board could not be loaded.');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('does not offer a retry when there is nothing to retry', () => {
    renderWithProviders(<ErrorState body="This issue has been deleted." />);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('explains a denial instead of showing an empty screen', () => {
    renderWithProviders(<DeniedState reason="Requires project.view in OPS" />);
    expect(screen.getByText('Requires project.view in OPS')).toBeInTheDocument();
  });
});

describe('ProgressBar', () => {
  it('reports its value to assistive technology', () => {
    renderWithProviders(<ProgressBar done={3} total={4} label="Sub-task progress" />);
    const bar = screen.getByRole('progressbar', { name: 'Sub-task progress' });
    expect(bar).toHaveAttribute('aria-valuenow', '75');
  });

  it('does not divide by zero on an empty list', () => {
    renderWithProviders(<ProgressBar done={0} total={0} label="Sub-task progress" />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  });
});

describe('date formatting', () => {
  it('renders an em dash rather than "Invalid Date"', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('not a date')).toBe('—');
    expect(formatRelative(undefined)).toBe('—');
  });

  it('formats a date as a plain ISO day', () => {
    expect(formatDate('2026-08-15T14:32:00.000Z')).toBe('2026-08-15');
  });

  it('describes recent times in relative terms', () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000).toISOString();
    expect(formatRelative(twoHoursAgo)).toBe('2h ago');
  });
});
