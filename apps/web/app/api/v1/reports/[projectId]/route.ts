import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The cumulative-flow window, in days. §8.10 specifies thirty, which stays the default;
 * the wider windows are for a project whose cycle is longer than a month. Bounded because
 * the diagram is computed by replaying the audit log day by day.
 */
const FLOW_WINDOWS = [7, 14, 30, 60, 90] as const;
const DEFAULT_WINDOW = 30;

/** All four reports come back as server-computed series; the client draws plain SVG. */
export const GET = withAuth<{ projectId: string }>(async ({ runtime, actor, params, request }) => {
  const url = new URL(request.url);
  const sprintId = url.searchParams.get('sprintId');
  const epicId = url.searchParams.get('epicId');
  const requested = Number(url.searchParams.get('days'));
  const days = (FLOW_WINDOWS as readonly number[]).includes(requested) ? requested : DEFAULT_WINDOW;

  const sprints = await runtime.repos.sprints.listForProject(actor.tenantId, params.projectId);
  const target =
    sprints.find((s) => s.id === sprintId) ??
    sprints.find((s) => s.state === 'active') ??
    [...sprints].reverse().find((s) => s.state === 'closed') ??
    null;

  const [velocity, cfd, epics] = await Promise.all([
    runtime.services.reports.velocity(actor, params.projectId),
    runtime.services.reports.cumulativeFlow(actor, params.projectId, days),
    runtime.services.reports.listEpics(actor, params.projectId),
  ]);
  const burndown = target ? await runtime.services.reports.burndown(actor, target.id) : null;

  // The picker's default is the first epic that is not finished — a burnt-down epic is a
  // flat line, and opening the screen on one says nothing about the work in flight.
  const chosenEpic =
    epics.find((epic) => epic.id === epicId) ?? epics.find((epic) => !epic.done) ?? epics[0] ?? null;
  const epicBurndown = chosenEpic ? await runtime.services.reports.epicBurndown(actor, chosenEpic.id) : null;

  return ok({
    sprints,
    selectedSprintId: target?.id ?? null,
    burndown,
    velocity,
    cumulativeFlow: cfd,
    // Echoed so the client labels the chart with the window it actually got rather than
    // the one it asked for — they differ when the parameter is out of range.
    cumulativeFlowDays: days,
    epics,
    selectedEpicId: chosenEpic?.id ?? null,
    epicBurndown,
  });
});
