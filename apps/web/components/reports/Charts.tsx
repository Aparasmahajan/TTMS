'use client';

import { useId } from 'react';

/**
 * The four §8.10 charts, drawn by hand.
 *
 * There is no charting dependency in this build and there is not meant to be one: the
 * server computes the series (`report.service.ts`) and this file turns numbers into
 * paths. Colour comes from the token file through CSS classes, never from an attribute
 * literal, so the dark theme is still a token swap.
 *
 * Nothing is carried by colour alone. The burndown pairs a solid accent line with square
 * markers against a dashed grey ideal; velocity pairs an outlined bar with a filled one
 * and prints both numbers; the cumulative-flow bands are distinguished by hatch geometry
 * and labelled in the legend. Every chart also emits a screen-reader table of the same
 * numbers, so the drawing is never the only way to read it.
 */

const W = 720;
const H = 260;
const PAD = { top: 14, right: 16, bottom: 36, left: 46 };
const PLOT = { w: W - PAD.left - PAD.right, h: H - PAD.top - PAD.bottom };

export interface BurndownPoint {
  date: string;
  remaining: number;
  ideal: number;
}

export interface VelocityPoint {
  sprintId: string;
  sprintName: string;
  committed: number;
  completed: number;
}

export interface CumulativeFlowPoint {
  date: string;
  counts: Record<string, number>;
}

export interface EpicBurndownPoint {
  date: string;
  total: number;
  remaining: number;
}

// ---------------------------------------------------------------------------
// Scales and frame
// ---------------------------------------------------------------------------

/** Round tick steps, so the axis reads 0/5/10/15 rather than 0/4.3/8.6. */
function ticksFor(max: number): number[] {
  if (!Number.isFinite(max) || max <= 0) return [0, 1];
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * magnitude).find((candidate) => candidate >= rough) ?? magnitude * 10;
  const out: number[] = [];
  for (let value = 0; value <= max + step / 2; value += step) {
    out.push(Math.round(value * 100) / 100);
  }
  if (out.length < 2) out.push(step);
  return out;
}

function yOf(value: number, top: number): number {
  if (top <= 0) return PAD.top + PLOT.h;
  return PAD.top + PLOT.h - (value / top) * PLOT.h;
}

function xOf(index: number, count: number): number {
  if (count <= 1) return PAD.left + PLOT.w / 2;
  return PAD.left + (index / (count - 1)) * PLOT.w;
}

/** Dates crowd fast at 30 points; show at most eight and always the last one. */
function labelEvery(count: number): number {
  return Math.max(1, Math.ceil(count / 8));
}

function shortDate(iso: string): string {
  return iso.slice(5).replace('-', '/');
}

function Grid({ ticks, top }: { ticks: number[]; top: number }) {
  return (
    <g aria-hidden>
      {ticks.map((tick) => (
        <g key={tick}>
          <line className="chart-grid" x1={PAD.left} x2={PAD.left + PLOT.w} y1={yOf(tick, top)} y2={yOf(tick, top)} />
          <text className="chart-tick" x={PAD.left - 6} y={yOf(tick, top) + 3} textAnchor="end">
            {tick}
          </text>
        </g>
      ))}
      <line className="chart-axis" x1={PAD.left} x2={PAD.left} y1={PAD.top} y2={PAD.top + PLOT.h} />
      <line
        className="chart-axis"
        x1={PAD.left}
        x2={PAD.left + PLOT.w}
        y1={PAD.top + PLOT.h}
        y2={PAD.top + PLOT.h}
      />
    </g>
  );
}

/** The numbers behind the picture, for screen readers and for copy-paste. */
function DataTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: string[];
  rows: (string | number)[][];
}) {
  return (
    <div className="visually-hidden">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>
              {row.map((cell, cellIndex) =>
                cellIndex === 0 ? (
                  <th key={cellIndex} scope="row">
                    {cell}
                  </th>
                ) : (
                  <td key={cellIndex}>{cell}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Burndown
// ---------------------------------------------------------------------------

export function BurndownChart({ points, sprintName }: { points: BurndownPoint[]; sprintName: string }) {
  const ticks = ticksFor(Math.max(...points.map((point) => Math.max(point.remaining, point.ideal)), 0));
  const top = ticks[ticks.length - 1] ?? 1;
  const every = labelEvery(points.length);

  const path = (pick: (point: BurndownPoint) => number) =>
    points.map((point, index) => `${index === 0 ? 'M' : 'L'}${xOf(index, points.length)} ${yOf(pick(point), top)}`).join(' ');

  return (
    <figure className="chart-figure">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden focusable="false">
        <Grid ticks={ticks} top={top} />

        <path className="chart-line-ideal" d={path((point) => point.ideal)} />
        <path className="chart-line-actual" d={path((point) => point.remaining)} />

        {points.map((point, index) => (
          <rect
            key={point.date}
            className="chart-marker-actual"
            x={xOf(index, points.length) - 2.5}
            y={yOf(point.remaining, top) - 2.5}
            width={5}
            height={5}
          />
        ))}

        {points.map((point, index) =>
          index % every === 0 || index === points.length - 1 ? (
            <text
              key={point.date}
              className="chart-tick"
              x={xOf(index, points.length)}
              y={PAD.top + PLOT.h + 14}
              textAnchor="middle"
            >
              {shortDate(point.date)}
            </text>
          ) : null,
        )}
      </svg>

      <div className="chart-legend">
        <span className="chart-legend-item">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden focusable="false">
            <path className="chart-line-actual" d="M1 5h24" />
            <rect className="chart-marker-actual" x="10.5" y="2.5" width="5" height="5" />
          </svg>
          Points remaining
        </span>
        <span className="chart-legend-item">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden focusable="false">
            <path className="chart-line-ideal" d="M1 5h24" />
          </svg>
          Ideal
        </span>
      </div>

      <DataTable
        caption={`Burndown for ${sprintName}: points remaining and ideal, per day`}
        headers={['Day', 'Remaining', 'Ideal']}
        rows={points.map((point) => [point.date, point.remaining, point.ideal])}
      />
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Epic burndown
// ---------------------------------------------------------------------------

/**
 * Scope against remaining, per day, for one epic.
 *
 * Two real lines and no ideal, because an epic has no agreed end date to draw one to. The
 * scope line is what a sprint burndown does not have and what an epic needs: when it
 * climbs as fast as the remaining line falls, the epic is being added to as fast as it is
 * being finished, and that is visible here at a glance and nowhere else in the product.
 */
export function EpicBurndownChart({
  points,
  epicKey,
  epicSummary,
  unit,
}: {
  points: EpicBurndownPoint[];
  epicKey: string;
  epicSummary: string;
  unit: 'points' | 'issues';
}) {
  const ticks = ticksFor(Math.max(...points.map((point) => point.total), 0));
  const top = ticks[ticks.length - 1] ?? 1;
  const every = labelEvery(points.length);
  const noun = unit === 'points' ? 'Points' : 'Issues';

  const path = (pick: (point: EpicBurndownPoint) => number) =>
    points
      .map((point, index) => `${index === 0 ? 'M' : 'L'}${xOf(index, points.length)} ${yOf(pick(point), top)}`)
      .join(' ');

  /** A triangle, so the scope series is not the accent line with a different colour. */
  const triangle = (x: number, y: number) => `M${x} ${y - 3} L${x + 3} ${y + 2.5} L${x - 3} ${y + 2.5} Z`;

  return (
    <figure className="chart-figure">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden focusable="false">
        <Grid ticks={ticks} top={top} />

        <path className="chart-line-scope" d={path((point) => point.total)} />
        <path className="chart-line-actual" d={path((point) => point.remaining)} />

        {points.map((point, index) =>
          index % every === 0 || index === points.length - 1 ? (
            <g key={point.date}>
              <path
                className="chart-marker-scope"
                d={triangle(xOf(index, points.length), yOf(point.total, top))}
              />
              <rect
                className="chart-marker-actual"
                x={xOf(index, points.length) - 2.5}
                y={yOf(point.remaining, top) - 2.5}
                width={5}
                height={5}
              />
            </g>
          ) : null,
        )}

        {points.map((point, index) =>
          index % every === 0 || index === points.length - 1 ? (
            <text
              key={point.date}
              className="chart-tick"
              x={xOf(index, points.length)}
              y={PAD.top + PLOT.h + 14}
              textAnchor="middle"
            >
              {shortDate(point.date)}
            </text>
          ) : null,
        )}
      </svg>

      <div className="chart-legend">
        <span className="chart-legend-item">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden focusable="false">
            <path className="chart-line-scope" d="M1 5h24" />
            <path className="chart-marker-scope" d="M13 2 L16 7.5 L10 7.5 Z" />
          </svg>
          {noun} in scope (triangle)
        </span>
        <span className="chart-legend-item">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden focusable="false">
            <path className="chart-line-actual" d="M1 5h24" />
            <rect className="chart-marker-actual" x="10.5" y="2.5" width="5" height="5" />
          </svg>
          {noun} remaining (square)
        </span>
      </div>

      <DataTable
        caption={`Epic burndown for ${epicKey} ${epicSummary}: ${noun.toLowerCase()} in scope and remaining, per day`}
        headers={['Day', `${noun} in scope`, `${noun} remaining`]}
        rows={points.map((point) => [point.date, point.total, point.remaining])}
      />
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Velocity
// ---------------------------------------------------------------------------

export function VelocityChart({ points }: { points: VelocityPoint[] }) {
  const ticks = ticksFor(Math.max(...points.map((point) => Math.max(point.committed, point.completed)), 0));
  const top = ticks[ticks.length - 1] ?? 1;
  const slot = PLOT.w / points.length;
  const barWidth = Math.min(28, slot * 0.32);
  const average =
    points.length === 0 ? 0 : Math.round((points.reduce((sum, point) => sum + point.completed, 0) / points.length) * 10) / 10;

  return (
    <figure className="chart-figure">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden focusable="false">
        <Grid ticks={ticks} top={top} />

        {points.map((point, index) => {
          const centre = PAD.left + slot * (index + 0.5);
          const base = PAD.top + PLOT.h;
          const committedY = yOf(point.committed, top);
          const completedY = yOf(point.completed, top);
          return (
            <g key={point.sprintId}>
              <rect
                className="chart-bar-committed"
                x={centre - barWidth - 2}
                y={committedY}
                width={barWidth}
                height={Math.max(0, base - committedY)}
              />
              <rect
                className="chart-bar-completed"
                x={centre + 2}
                y={completedY}
                width={barWidth}
                height={Math.max(0, base - completedY)}
              />
              <text className="chart-value" x={centre - barWidth / 2 - 2} y={committedY - 4} textAnchor="middle">
                {point.committed}
              </text>
              <text className="chart-value" x={centre + barWidth / 2 + 2} y={completedY - 4} textAnchor="middle">
                {point.completed}
              </text>
              <text className="chart-tick" x={centre} y={base + 14} textAnchor="middle">
                {point.sprintName.length > 14 ? `${point.sprintName.slice(0, 13)}…` : point.sprintName}
              </text>
            </g>
          );
        })}

        {average > 0 && (
          <g>
            <line
              className="chart-line-ideal"
              x1={PAD.left}
              x2={PAD.left + PLOT.w}
              y1={yOf(average, top)}
              y2={yOf(average, top)}
            />
            <text className="chart-value" x={PAD.left + PLOT.w} y={yOf(average, top) - 4} textAnchor="end">
              mean {average}
            </text>
          </g>
        )}
      </svg>

      <div className="chart-legend">
        <span className="chart-legend-item">
          <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden focusable="false">
            <rect className="chart-bar-committed" x="1" y="1" width="12" height="8" />
          </svg>
          Committed (outline, left)
        </span>
        <span className="chart-legend-item">
          <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden focusable="false">
            <rect className="chart-bar-completed" x="1" y="1" width="12" height="8" />
          </svg>
          Completed (filled, right)
        </span>
        <span className="chart-legend-item">
          <svg width="26" height="10" viewBox="0 0 26 10" aria-hidden focusable="false">
            <path className="chart-line-ideal" d="M1 5h24" />
          </svg>
          Mean completed
        </span>
      </div>

      <DataTable
        caption="Velocity: committed and completed points per closed sprint"
        headers={['Sprint', 'Committed', 'Completed']}
        rows={points.map((point) => [point.sprintName, point.committed, point.completed])}
      />
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Cumulative flow
// ---------------------------------------------------------------------------

/** Six hatch geometries, cycled. Bands are told apart by pattern, not by hue. */
const HATCHES = [
  { id: 'solid', paths: [] as string[], fill: true },
  { id: 'diagonal', paths: ['M0 6 L6 0'], fill: false },
  { id: 'back-diagonal', paths: ['M0 0 L6 6'], fill: false },
  { id: 'horizontal', paths: ['M0 3 L6 3'], fill: false },
  { id: 'vertical', paths: ['M3 0 L3 6'], fill: false },
  { id: 'cross', paths: ['M0 3 L6 3', 'M3 0 L3 6'], fill: false },
];

export function CumulativeFlowChart({ points }: { points: CumulativeFlowPoint[] }) {
  const uid = useId().replace(/:/g, '');

  // Band order is the status order the server sent, and it must not shuffle between days.
  const bands: string[] = [];
  for (const point of points) {
    for (const name of Object.keys(point.counts)) if (!bands.includes(name)) bands.push(name);
  }

  const totals = points.map((point) => bands.reduce((sum, band) => sum + (point.counts[band] ?? 0), 0));
  const ticks = ticksFor(Math.max(...totals, 0));
  const top = ticks[ticks.length - 1] ?? 1;
  const every = labelEvery(points.length);

  /** Stacked: each band sits on the cumulative total of the bands below it. */
  const cumulative = (index: number, upTo: number) =>
    bands.slice(0, upTo).reduce((sum, band) => sum + (points[index]?.counts[band] ?? 0), 0);

  return (
    <figure className="chart-figure">
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden focusable="false">
        <defs>
          {HATCHES.map((hatch) => (
            <pattern key={hatch.id} id={`${uid}-${hatch.id}`} width="6" height="6" patternUnits="userSpaceOnUse">
              {hatch.fill && <rect className="chart-pattern-fill" width="6" height="6" />}
              {hatch.paths.map((d) => (
                <path key={d} className="chart-pattern-stroke" d={d} />
              ))}
            </pattern>
          ))}
        </defs>

        <Grid ticks={ticks} top={top} />

        {bands.map((band, bandIndex) => {
          const hatch = HATCHES[bandIndex % HATCHES.length]!;
          const upper = points.map((_, index) => `${xOf(index, points.length)},${yOf(cumulative(index, bandIndex + 1), top)}`);
          const lower = points
            .map((_, index) => `${xOf(index, points.length)},${yOf(cumulative(index, bandIndex), top)}`)
            .reverse();
          return (
            <polygon
              key={band}
              className="chart-band"
              fill={`url(#${uid}-${hatch.id})`}
              points={[...upper, ...lower].join(' ')}
            />
          );
        })}

        {points.map((point, index) =>
          index % every === 0 || index === points.length - 1 ? (
            <text
              key={point.date}
              className="chart-tick"
              x={xOf(index, points.length)}
              y={PAD.top + PLOT.h + 14}
              textAnchor="middle"
            >
              {shortDate(point.date)}
            </text>
          ) : null,
        )}
      </svg>

      <div className="chart-legend">
        {bands.map((band, bandIndex) => {
          const hatch = HATCHES[bandIndex % HATCHES.length]!;
          return (
            <span key={band} className="chart-legend-item">
              <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden focusable="false">
                <rect className="chart-band" fill={`url(#${uid}-${hatch.id})`} x="0.5" y="0.5" width="13" height="9" />
              </svg>
              {band}
            </span>
          );
        })}
      </div>

      <DataTable
        caption="Cumulative flow: issue count per status per day"
        headers={['Day', ...bands]}
        rows={points.map((point) => [point.date, ...bands.map((band) => point.counts[band] ?? 0)])}
      />
    </figure>
  );
}
