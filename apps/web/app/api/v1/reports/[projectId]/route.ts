import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** All three reports come back as server-computed series; the client draws plain SVG. */
export const GET = withAuth<{ projectId: string }>(async ({ runtime, actor, params, request }) => {
  const url = new URL(request.url);
  const sprintId = url.searchParams.get('sprintId');

  const sprints = await runtime.repos.sprints.listForProject(actor.tenantId, params.projectId);
  const target =
    sprints.find((s) => s.id === sprintId) ??
    sprints.find((s) => s.state === 'active') ??
    [...sprints].reverse().find((s) => s.state === 'closed') ??
    null;

  const [velocity, cfd] = await Promise.all([
    runtime.services.reports.velocity(actor, params.projectId),
    runtime.services.reports.cumulativeFlow(actor, params.projectId, 30),
  ]);
  const burndown = target ? await runtime.services.reports.burndown(actor, target.id) : null;

  return ok({ sprints, selectedSprintId: target?.id ?? null, burndown, velocity, cumulativeFlow: cfd });
});
