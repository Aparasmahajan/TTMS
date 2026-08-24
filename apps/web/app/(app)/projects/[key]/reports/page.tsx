'use client';

import { Suspense, useEffect } from 'react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { Project, Sprint } from '@ttms/shared';
import { ApiError, apiGet } from '@/lib/client/api';
import { useProjectByKey } from '@/lib/client/project';
import { useUiStore } from '@/lib/client/stores';
import { DeniedState, EmptyState, ErrorState, Icon, SkeletonRows } from '@/components/primitives';
import {
  BurndownChart,
  CumulativeFlowChart,
  EpicBurndownChart,
  VelocityChart,
  type BurndownPoint,
  type CumulativeFlowPoint,
  type EpicBurndownPoint,
  type VelocityPoint,
} from '@/components/reports/Charts';

interface EpicSummary {
  id: string;
  key: string;
  summary: string;
  done: boolean;
}

interface ReportsData {
  sprints: Sprint[];
  selectedSprintId: string | null;
  burndown: { points: BurndownPoint[]; sprintName: string } | null;
  velocity: VelocityPoint[];
  cumulativeFlow: CumulativeFlowPoint[];
  cumulativeFlowDays: number;
  epics: EpicSummary[];
  selectedEpicId: string | null;
  epicBurndown: {
    epicId: string;
    epicKey: string;
    epicSummary: string;
    unit: 'points' | 'issues';
    points: EpicBurndownPoint[];
  } | null;
}

/** The windows the server will compute a cumulative flow over. §8.10 specifies thirty. */
const FLOW_WINDOWS = [7, 14, 30, 60, 90] as const;

/**
 * Reports (§8.10). Three charts, agile-gated, drawn from series the server computed.
 *
 * The sprint the burndown is scoped to lives in the URL like every other filter, so a
 * report can be pasted to someone else and land on the same sprint.
 */
export default function ReportsPage() {
  const params = useParams<{ key: string }>();
  const projectKey = params.key;
  const { data: project, isLoading } = useProjectByKey(projectKey);
  const setLastView = useUiStore((state) => state.setLastView);

  useEffect(() => setLastView(projectKey, 'reports'), [projectKey, setLastView]);

  if (isLoading) {
    return (
      <div className="page-wide">
        <SkeletonRows rows={10} columns={3} />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="page">
        <EmptyState title="Project not found" body={`No project with key ${projectKey} is visible to you.`} />
      </div>
    );
  }

  // The sidebar hides this entry when agile is off; a pasted URL has to explain itself.
  if (!project.features.agile) {
    return (
      <div className="page">
        <EmptyState
          title="Reports need agile features"
          body={`${project.key} has agile switched off, so it has no sprints to burn down or measure velocity against. Turn agile on under Settings → Features and the reports appear here.`}
          action={
            <Link className="btn" href={`/projects/${project.key}/settings`}>
              Open project settings
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <Suspense
      fallback={
        <div className="page-wide">
          <SkeletonRows rows={10} columns={3} />
        </div>
      }
    >
      <Reports project={project} />
    </Suspense>
  );
}

function Reports({ project }: { project: Project }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const sprintParam = searchParams.get('sprint');
  const daysParam = searchParams.get('days');
  const epicParam = searchParams.get('epic');

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['reports', project.id, sprintParam, daysParam, epicParam],
    queryFn: ({ signal }) => {
      const query = new URLSearchParams();
      if (sprintParam) query.set('sprintId', sprintParam);
      if (daysParam) query.set('days', daysParam);
      if (epicParam) query.set('epicId', epicParam);
      return apiGet<ReportsData>(
        `/reports/${project.id}${query.toString() ? `?${query}` : ''}`,
        signal,
      );
    },
  });

  /** Every control on this screen writes to the URL, so a report can be pasted (§8.6). */
  const setParam = (name: string, value: string) => {
    const next = new URLSearchParams(searchParams.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    router.replace(`${pathname}${next.toString() ? `?${next}` : ''}`, { scroll: false });
  };

  if (isLoading) {
    return (
      <div className="page-wide">
        <SkeletonRows rows={10} columns={3} />
      </div>
    );
  }

  if (isError || !data) {
    const apiError = error instanceof ApiError ? error : null;
    if (apiError?.code === 'forbidden') {
      return (
        <div className="page">
          <DeniedState reason={apiError.message} />
        </div>
      );
    }
    if (apiError?.code === 'validation_failed') {
      // The server gates on agile too; this is the race where it was switched off mid-visit.
      return (
        <div className="page">
          <EmptyState title="Reports are not available for this project" body={apiError.message} />
        </div>
      );
    }
    return (
      <div className="page">
        <ErrorState body={apiError?.message ?? 'The reports could not be loaded.'} onRetry={() => void refetch()} />
      </div>
    );
  }

  const burndownSprint = sprintParam ?? data.selectedSprintId ?? '';
  const flowDays = data.cumulativeFlowDays;

  return (
    <div className="page-wide report-grid">
      {/* Print header: on screen this is nothing, on paper it is what says which project,
          which window and when — a printout with no such line is not evidence of anything. */}
      <div className="print-only print-header">
        <strong>
          {project.key} — {project.name}
        </strong>
        <span>
          Reports · cumulative flow over the last {flowDays} days · printed{' '}
          {new Date().toLocaleString()}
        </span>
      </div>

      <div className="row no-print" style={{ justifyContent: 'flex-end' }}>
        <button className="btn btn-sm" onClick={() => window.print()}>
          <Icon.Print /> Print
        </button>
      </div>

      <section className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Sprint burndown</h3>
          {data.sprints.length > 0 && (
            <div className="row-tight">
              <label className="meta" htmlFor="report-sprint">
                Sprint
              </label>
              <select
                id="report-sprint"
                className="select"
                style={{ width: 200 }}
                value={burndownSprint}
                onChange={(event) => setParam('sprint', event.target.value)}
              >
                {data.sprints.map((sprint) => (
                  <option key={sprint.id} value={sprint.id}>
                    {sprint.name}
                    {sprint.state === 'active' ? ' (active)' : sprint.state === 'closed' ? ' (closed)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="panel-body">
          {data.burndown && data.burndown.points.length > 0 ? (
            <BurndownChart points={data.burndown.points} sprintName={data.burndown.sprintName} />
          ) : (
            <EmptyState
              title="No sprint to burn down"
              body={`${project.key} has no started sprint yet. Start one from the backlog and the burndown fills in day by day.`}
              action={
                <Link className="btn" href={`/projects/${project.key}/backlog`}>
                  Open the backlog
                </Link>
              }
            />
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Epic burndown</h3>
          {data.epics.length > 0 && (
            <div className="row-tight">
              <label className="meta" htmlFor="report-epic">
                Epic
              </label>
              <select
                id="report-epic"
                className="select"
                style={{ width: 240 }}
                value={epicParam ?? data.selectedEpicId ?? ''}
                onChange={(event) => setParam('epic', event.target.value)}
              >
                {data.epics.map((epic) => (
                  <option key={epic.id} value={epic.id}>
                    {epic.key} — {epic.summary}
                    {epic.done ? ' (done)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="panel-body">
          {data.epicBurndown && data.epicBurndown.points.length > 0 ? (
            <EpicBurndownChart
              points={data.epicBurndown.points}
              epicKey={data.epicBurndown.epicKey}
              epicSummary={data.epicBurndown.epicSummary}
              unit={data.epicBurndown.unit}
            />
          ) : (
            <EmptyState
              title={data.epics.length === 0 ? 'No epics yet' : 'Nothing under this epic yet'}
              body={
                data.epics.length === 0
                  ? `An epic burndown needs an epic. Create one in ${project.key} with an issue type marked as an epic, then put issues under it.`
                  : `${data.epicBurndown?.epicKey ?? 'This epic'} has no issues under it, so there is no scope to burn down. Set the epic on an issue from its detail screen.`
              }
              action={
                <Link className="btn" href={`/projects/${project.key}/backlog`}>
                  Open the backlog
                </Link>
              }
            />
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Velocity</h3>
          <span className="meta">Last {Math.min(10, Math.max(data.velocity.length, 1))} closed sprints</span>
        </div>
        <div className="panel-body">
          {data.velocity.length > 0 ? (
            <VelocityChart points={data.velocity} />
          ) : (
            <EmptyState
              title="No closed sprints yet"
              body="Velocity compares committed against completed points, so it needs at least one completed sprint."
            />
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-header">
          <h3 className="panel-title">Cumulative flow</h3>
          <div className="row-tight">
            <label className="meta" htmlFor="report-flow-days">
              Window
            </label>
            <select
              id="report-flow-days"
              className="select no-print"
              style={{ width: 140 }}
              value={String(flowDays)}
              onChange={(event) => setParam('days', event.target.value === '30' ? '' : event.target.value)}
            >
              {FLOW_WINDOWS.map((days) => (
                <option key={days} value={days}>
                  Last {days} days
                </option>
              ))}
            </select>
            <span className="meta print-only">Last {flowDays} days</span>
          </div>
        </div>
        <div className="panel-body">
          {data.cumulativeFlow.some((point) => Object.values(point.counts).some((count) => count > 0)) ? (
            <CumulativeFlowChart points={data.cumulativeFlow} />
          ) : (
            <EmptyState
              title="Nothing to plot yet"
              body={`The cumulative flow diagram counts issues per status per day. Once this project has issues, ${flowDays} days of history appear here.`}
            />
          )}
        </div>
      </section>
    </div>
  );
}
