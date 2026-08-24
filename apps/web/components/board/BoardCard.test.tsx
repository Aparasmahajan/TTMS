// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BoardCard } from './BoardCard';
import { anIssue } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';

/**
 * The board card (§8.3, §12). It is the densest thing in the product and the most
 * repeated, so what it must and must not show is worth pinning down.
 */

describe('what the card shows', () => {
  it('describes itself in one label for a screen reader', () => {
    renderWithProviders(
      <BoardCard issue={anIssue({ assignee_name: 'Grace Hopper', status_name: 'In Progress' })} agile />,
    );
    expect(
      screen.getByRole('button', { name: 'OPS-1. Storage hardening. In Progress. Grace Hopper' }),
    ).toBeInTheDocument();
  });

  it('carries the key, the summary and the markers', () => {
    renderWithProviders(
      <BoardCard issue={anIssue({ key: 'OPS-42', summary: 'Rotate the storage keys' })} agile />,
    );

    expect(screen.getByText('OPS-42')).toBeInTheDocument();
    expect(screen.getByText('Rotate the storage keys')).toBeInTheDocument();
    // Type is a shape *with* a label, never colour alone.
    expect(screen.getByLabelText('Type: Task')).toBeInTheDocument();
  });

  it('shows points and labels when there are any', () => {
    renderWithProviders(
      <BoardCard issue={anIssue({ story_points: 5, labels: ['infra', 'urgent'] })} agile />,
    );

    expect(screen.getByTitle('5 story points')).toBeInTheDocument();
    expect(screen.getByText('infra')).toBeInTheDocument();
    expect(screen.getByText('urgent')).toBeInTheDocument();
  });

  it('hides story points when the project is not agile', () => {
    renderWithProviders(<BoardCard issue={anIssue({ story_points: 5 })} agile={false} />);
    expect(screen.queryByTitle('5 story points')).not.toBeInTheDocument();
  });

  it('says unassigned rather than showing an empty avatar', () => {
    renderWithProviders(<BoardCard issue={anIssue({ assignee_id: null, assignee_name: null })} agile />);
    expect(screen.getByTitle('Unassigned')).toBeInTheDocument();
  });

  it('names the assignee when there is one', () => {
    renderWithProviders(
      <BoardCard issue={anIssue({ assignee_id: 'user-2', assignee_name: 'Grace Hopper' })} agile />,
    );
    expect(screen.getByTitle('Grace Hopper')).toBeInTheDocument();
  });

  it('lets a 200-character single word wrap instead of widening the column', () => {
    const summary = 'A'.repeat(200);
    renderWithProviders(<BoardCard issue={anIssue({ summary })} agile />);
    expect(screen.getByText(summary)).toHaveClass('wrap-anywhere');
  });
});

describe('how the card behaves', () => {
  it('opens on double click and on Enter, so the mouse is not required', async () => {
    const onOpen = vi.fn();
    renderWithProviders(<BoardCard issue={anIssue()} agile focused onOpen={onOpen} />);

    // A single click must not open it — that is how a card is selected and dragged.
    const card = screen.getByRole('button', { name: /OPS-1\. Storage hardening/ });
    await userEvent.click(card);
    expect(onOpen).not.toHaveBeenCalled();

    await userEvent.dblClick(card);
    expect(onOpen).toHaveBeenCalledOnce();

    card.focus();
    await userEvent.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('carries its issue id, which is what the keyboard layer moves focus by', () => {
    renderWithProviders(<BoardCard issue={anIssue({ id: 'issue-99' })} agile />);
    expect(document.querySelector('[data-issue-id="issue-99"]')).not.toBeNull();
  });
});
