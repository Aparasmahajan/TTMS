// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { BoardCard } from './BoardCard';
import { Markdown } from '@/lib/client/markdown';
import { anIssue } from '@/test/fixtures';
import { renderWithProviders } from '@/test/harness';

/**
 * Right-to-left text in cards and table cells (§10, "Session and client").
 *
 * Two halves, because neither alone is worth much. The markup half asserts that
 * user-authored text carries `dir="auto"`: a card puts a right-to-left summary next to an
 * always-left-to-right key and priority marker, and without isolation the punctuation at
 * the boundary migrates into the neighbouring run — the classic bidi bug where "OPS-1"
 * renders as "1-OPS". The stylesheet half asserts the `[dir='rtl']` rules still exist,
 * because jsdom does not load `globals.css` and so cannot fail when someone deletes them.
 */

const ARABIC = 'إصلاح خط أنابيب التصدير';
const HEBREW = 'תיקון צינור הייצוא';

describe('right-to-left text in a card', () => {
  it('renders a right-to-left summary intact, character for character', () => {
    renderWithProviders(<BoardCard issue={anIssue({ summary: ARABIC })} agile />);
    // Nothing in the render path may normalise, reverse or re-encode the string.
    expect(screen.getByText(ARABIC).textContent).toBe(ARABIC);
  });

  it('isolates the summary so the left-to-right key beside it cannot be reordered', () => {
    renderWithProviders(<BoardCard issue={anIssue({ key: 'OPS-1', summary: ARABIC })} agile />);

    expect(screen.getByText(ARABIC)).toHaveAttribute('dir', 'auto');
    // The key is not user text and stays in the document's direction.
    expect(screen.getByText('OPS-1')).not.toHaveAttribute('dir');
  });

  it('isolates each label chip, which sit in a row with numbers and counts', () => {
    renderWithProviders(<BoardCard issue={anIssue({ labels: [HEBREW, 'infra'] })} agile />);

    expect(screen.getByText(HEBREW)).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('infra')).toHaveAttribute('dir', 'auto');
  });

  it('still exposes one accessible name mixing both directions', () => {
    renderWithProviders(
      <BoardCard issue={anIssue({ key: 'OPS-7', summary: ARABIC, status_name: 'Open' })} agile />,
    );
    // The label is read, not rendered, so it is deliberately a plain concatenation.
    expect(screen.getByRole('button', { name: `OPS-7. ${ARABIC}. Open. Unassigned` })).toBeInTheDocument();
  });

  it('wraps a right-to-left one-word string rather than widening the column', () => {
    const long = 'ا'.repeat(200);
    renderWithProviders(<BoardCard issue={anIssue({ summary: long })} agile />);
    expect(screen.getByText(long)).toHaveClass('wrap-anywhere');
  });
});

describe('right-to-left text in a comment body', () => {
  it('lets each rendered block pick its own base direction', () => {
    const { container } = renderWithProviders(<Markdown source={`${ARABIC}\n\nSecond paragraph`} />);
    const root = container.querySelector('.markdown');
    expect(root).toHaveAttribute('dir', 'auto');
    expect(root?.textContent).toContain(ARABIC);
  });
});

describe('the stylesheet rules jsdom cannot apply', () => {
  const css = readFileSync(path.join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');

  it('still aligns cards and list rows for a right-to-left document', () => {
    expect(css).toMatch(/\[dir='rtl'\][^{]*\.card/);
    expect(css).toMatch(/\[dir='rtl'\][^{]*\.list-grid/);
  });

  it('keeps the wrap utility a right-to-long-word summary depends on', () => {
    expect(css).toMatch(/\.wrap-anywhere\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});
