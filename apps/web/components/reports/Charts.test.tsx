// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import {
  BurndownChart,
  CumulativeFlowChart,
  EpicBurndownChart,
  VelocityChart,
  type CumulativeFlowPoint,
} from './Charts';
import { renderWithProviders } from '@/test/harness';

/**
 * The four §8.10 charts. They are pure functions from a server-computed series to SVG,
 * which makes the two clauses they exist under cheap to assert: no charting dependency
 * (so the paths are ours, and testable), and nothing carried by colour alone (so every
 * series is also reachable as text).
 */

const BURNDOWN = [
  { date: '2026-08-01', remaining: 20, ideal: 20 },
  { date: '2026-08-02', remaining: 18, ideal: 15 },
  { date: '2026-08-03', remaining: 8, ideal: 10 },
  { date: '2026-08-04', remaining: 5, ideal: 5 },
  { date: '2026-08-05', remaining: 0, ideal: 0 },
];

const VELOCITY = [
  { sprintId: 's1', sprintName: 'OPS Sprint 1', committed: 21, completed: 18 },
  { sprintId: 's2', sprintName: 'OPS Sprint 2', committed: 24, completed: 24 },
];

const FLOW = [
  { date: '2026-08-01', counts: { Open: 5, 'In Progress': 2, Done: 1 } },
  { date: '2026-08-02', counts: { Open: 4, 'In Progress': 3, Done: 2 } },
];

/** Colour must come from the token file through a class, never from an attribute. */
function assertNoLiteralColours(container: HTMLElement) {
  for (const node of container.querySelectorAll('*')) {
    for (const attribute of ['fill', 'stroke']) {
      const value = node.getAttribute(attribute);
      if (value && value !== 'none' && !value.startsWith('url(')) {
        expect.fail(`${node.nodeName} carries a literal ${attribute}="${value}"`);
      }
    }
  }
}

describe('burndown', () => {
  it('draws both series, and names them without relying on colour', () => {
    const { container } = renderWithProviders(<BurndownChart points={BURNDOWN} sprintName="OPS Sprint 3" />);

    expect(container.querySelector('.chart-line-actual')).not.toBeNull();
    // The ideal line is dashed, which is what tells it apart in greyscale.
    expect(container.querySelector('.chart-line-ideal')).not.toBeNull();

    const legend = within(container.querySelector('.chart-legend') as HTMLElement);
    expect(legend.getByText('Points remaining')).toBeInTheDocument();
    expect(legend.getByText('Ideal')).toBeInTheDocument();
  });

  it('marks every actual point with a shape, not just a line', () => {
    const { container } = renderWithProviders(<BurndownChart points={BURNDOWN} sprintName="OPS Sprint 3" />);
    // Inside the plot only — the legend carries a swatch of the same marker.
    expect(container.querySelectorAll('svg.chart .chart-marker-actual')).toHaveLength(BURNDOWN.length);
  });

  it('publishes the same numbers as a table for anyone who cannot see the drawing', () => {
    renderWithProviders(<BurndownChart points={BURNDOWN} sprintName="OPS Sprint 3" />);

    const table = screen.getByRole('table', { name: /Burndown for OPS Sprint 3/ });
    const firstRow = within(table).getByRole('row', { name: /2026-08-01/ });
    // date, remaining, ideal — the same three numbers the line is drawn from.
    expect(within(firstRow).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['20', '20']);
    expect(within(table).getAllByRole('row')).toHaveLength(BURNDOWN.length + 1);
  });

  it('hides the drawing itself from assistive technology, since the table carries it', () => {
    const { container } = renderWithProviders(<BurndownChart points={BURNDOWN} sprintName="OPS Sprint 3" />);
    expect(container.querySelector('svg.chart')).toHaveAttribute('aria-hidden', 'true');
  });

  it('takes its colour from tokens, not from attributes', () => {
    const { container } = renderWithProviders(<BurndownChart points={BURNDOWN} sprintName="OPS Sprint 3" />);
    assertNoLiteralColours(container);
  });

  it('survives a one-day sprint without dividing by zero', () => {
    const { container } = renderWithProviders(
      <BurndownChart points={[{ date: '2026-08-01', remaining: 3, ideal: 0 }]} sprintName="Short" />,
    );
    expect(container.querySelector('.chart-line-actual')?.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+$/);
  });
});

describe('epic burndown', () => {
  const EPIC = [
    { date: '2026-06-01', total: 5, remaining: 5 },
    { date: '2026-06-02', total: 5, remaining: 3 },
    { date: '2026-06-03', total: 9, remaining: 7 },
    { date: '2026-06-04', total: 9, remaining: 4 },
  ];

  function render(unit: 'points' | 'issues' = 'points', points = EPIC) {
    return renderWithProviders(
      <EpicBurndownChart points={points} epicKey="OPS-100" epicSummary="Migrate to Postgres" unit={unit} />,
    );
  }

  it('draws scope and remaining as two distinct lines', () => {
    const { container } = render();
    expect(container.querySelector('.chart-line-scope')).not.toBeNull();
    expect(container.querySelector('.chart-line-actual')).not.toBeNull();
  });

  it('tells the two series apart by shape as well as by line, for a monochrome printout', () => {
    const { container } = render();
    // A triangle for scope, a square for remaining — the same distinction the legend names.
    expect(container.querySelectorAll('svg.chart .chart-marker-scope').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('svg.chart .chart-marker-actual').length).toBeGreaterThan(0);

    const legend = within(container.querySelector('.chart-legend') as HTMLElement);
    expect(legend.getByText(/Points in scope \(triangle\)/)).toBeInTheDocument();
    expect(legend.getByText(/Points remaining \(square\)/)).toBeInTheDocument();
  });

  it('says "issues" everywhere when the epic is unestimated, rather than labelling counts as points', () => {
    const { container } = render('issues');

    const legend = within(container.querySelector('.chart-legend') as HTMLElement);
    expect(legend.getByText(/Issues in scope \(triangle\)/)).toBeInTheDocument();
    expect(legend.getByText(/Issues remaining \(square\)/)).toBeInTheDocument();

    const table = screen.getByRole('table', { name: /Epic burndown for OPS-100/ });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Day',
      'Issues in scope',
      'Issues remaining',
    ]);
  });

  it('publishes both series as a table, naming the epic it is of', () => {
    render();

    const table = screen.getByRole('table', { name: /Epic burndown for OPS-100 Migrate to Postgres/ });
    const row = within(table).getByRole('row', { name: /2026-06-03/ });
    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['9', '7']);
    expect(within(table).getAllByRole('row')).toHaveLength(EPIC.length + 1);
  });

  it('hides the drawing itself from assistive technology, since the table carries it', () => {
    const { container } = render();
    expect(container.querySelector('svg.chart')).toHaveAttribute('aria-hidden', 'true');
  });

  it('takes its colour from tokens, not from attributes', () => {
    const { container } = render();
    assertNoLiteralColours(container);
  });

  it('survives a single-day epic without dividing by zero', () => {
    const { container } = render('points', [{ date: '2026-06-01', total: 3, remaining: 3 }]);
    expect(container.querySelector('.chart-line-scope')?.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+$/);
  });

  it('draws a flat scope line at zero rather than NaN when nothing is estimated yet', () => {
    const { container } = render('points', [
      { date: '2026-06-01', total: 0, remaining: 0 },
      { date: '2026-06-02', total: 0, remaining: 0 },
    ]);
    for (const selector of ['.chart-line-scope', '.chart-line-actual']) {
      expect(container.querySelector(selector)?.getAttribute('d')).not.toMatch(/NaN/);
    }
  });
});

describe('velocity', () => {
  it('prints both numbers on every sprint, so the bars are not the only signal', () => {
    const { container } = renderWithProviders(<VelocityChart points={VELOCITY} />);

    const printed = [...container.querySelectorAll('svg.chart .chart-value')].map((node) => node.textContent);
    expect(printed).toContain('21');
    expect(printed).toContain('18');
    expect(printed.filter((value) => value === '24')).toHaveLength(2);
  });

  it('distinguishes committed from completed by fill and by position, and says which is which', () => {
    const { container } = renderWithProviders(<VelocityChart points={VELOCITY} />);

    expect(container.querySelectorAll('.chart-bar-committed').length).toBeGreaterThan(0);
    expect(container.querySelectorAll('.chart-bar-completed').length).toBeGreaterThan(0);
    expect(screen.getByText(/Committed \(outline, left\)/)).toBeInTheDocument();
    expect(screen.getByText(/Completed \(filled, right\)/)).toBeInTheDocument();
  });

  it('draws the mean of completed points', () => {
    renderWithProviders(<VelocityChart points={VELOCITY} />);
    expect(screen.getByText('mean 21')).toBeInTheDocument();
  });

  it('truncates a long sprint name rather than overlapping its neighbour', () => {
    renderWithProviders(
      <VelocityChart points={[{ sprintId: 's', sprintName: 'A very long sprint name indeed', committed: 1, completed: 1 }]} />,
    );
    expect(screen.getByText('A very long s…')).toBeInTheDocument();
  });

  it('lists every sprint in the table', () => {
    renderWithProviders(<VelocityChart points={VELOCITY} />);
    const table = screen.getByRole('table', { name: /Velocity/ });
    expect(within(table).getByRole('row', { name: /OPS Sprint 1/ })).toBeInTheDocument();
    expect(within(table).getByRole('row', { name: /OPS Sprint 2/ })).toBeInTheDocument();
  });
});

describe('cumulative flow', () => {
  it('draws one band per status and names each in the legend', () => {
    const { container } = renderWithProviders(<CumulativeFlowChart points={FLOW} />);

    expect(container.querySelectorAll('polygon.chart-band')).toHaveLength(3);
    for (const status of ['Open', 'In Progress', 'Done']) {
      expect(screen.getAllByText(status).length).toBeGreaterThan(0);
    }
  });

  it('tells the bands apart by hatch geometry rather than by hue', () => {
    const { container } = renderWithProviders(<CumulativeFlowChart points={FLOW} />);

    const fills = [...container.querySelectorAll('polygon.chart-band')].map((band) => band.getAttribute('fill'));
    expect(new Set(fills).size).toBe(3);
    for (const fill of fills) expect(fill).toMatch(/^url\(#/);
  });

  it('gives the table a column per status', () => {
    renderWithProviders(<CumulativeFlowChart points={FLOW} />);

    const table = screen.getByRole('table', { name: /Cumulative flow/ });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Day',
      'Open',
      'In Progress',
      'Done',
    ]);
  });

  it('keeps the band order stable when a later day gains a status', () => {
    const uneven: CumulativeFlowPoint[] = [
      { date: '2026-08-01', counts: { Open: 2 } },
      { date: '2026-08-02', counts: { Open: 1, Done: 1 } },
    ];
    renderWithProviders(<CumulativeFlowChart points={uneven} />);

    const table = screen.getByRole('table', { name: /Cumulative flow/ });
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Day', 'Open', 'Done']);
    // The missing count reads as zero rather than blank.
    const secondRow = within(table).getByRole('row', { name: /2026-08-01/ });
    expect(within(secondRow).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['2', '0']);
  });

  it('takes its colour from tokens, not from attributes', () => {
    const { container } = renderWithProviders(<CumulativeFlowChart points={FLOW} />);
    assertNoLiteralColours(container);
  });
});
