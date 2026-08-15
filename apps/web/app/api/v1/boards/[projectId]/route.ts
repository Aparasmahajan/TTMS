import { sortByRank } from '@ttms/shared';
import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Everything one board render needs. Sprint-scoped when agile is on, all open issues
 * when it is off — the scoping decision is made here, not in the browser.
 */
export const GET = withAuth<{ projectId: string }>(async ({ runtime, actor, params, request }) => {
  const url = new URL(request.url);
  const requestedSprint = url.searchParams.get('sprintId');

  const project = await runtime.services.projects.get(actor, params.projectId);
  const [statuses, types, sprints, users, members] = await Promise.all([
    runtime.repos.statuses.listForProject(actor.tenantId, project.id),
    runtime.repos.issueTypes.listForProject(actor.tenantId, project.id),
    runtime.repos.sprints.listForProject(actor.tenantId, project.id),
    runtime.repos.users.list(actor.tenantId),
    runtime.services.projects.listMembers(actor, project.id),
  ]);

  const activeSprint = sprints.find((s) => s.state === 'active') ?? null;
  const scopedSprintId = project.features.agile
    ? requestedSprint === 'all'
      ? undefined
      : (requestedSprint ?? activeSprint?.id ?? null)
    : undefined;

  const all = await runtime.repos.issues.listForProject(actor.tenantId, project.id);
  const doneIds = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.id));

  const scoped = sortByRank(
    project.features.agile && scopedSprintId !== undefined
      ? all.filter((issue) => (issue.sprint_id ?? null) === scopedSprintId)
      : // Agile off: the board shows every issue that is not finished.
        all.filter((issue) => !doneIds.has(issue.status_id) || isRecentlyDone(issue.resolved_at)),
  );

  const access = await runtime.services.access.accessFor(actor.tenantId, actor.userId, project.id);

  return ok({
    project,
    statuses,
    issueTypes: types,
    sprints,
    activeSprintId: activeSprint?.id ?? null,
    scopedSprintId: scopedSprintId ?? null,
    issues: await runtime.services.issues.toViews(actor.tenantId, scoped),
    people: members.map((m) => m.user).filter(Boolean),
    allUsers: users.filter((u) => u.status !== 'deactivated'),
    permissions: [...access.permissions],
    roleKeys: [...access.roleKeys],
  });
});

/** Cards finished in the last two days stay visible so a board does not empty abruptly. */
function isRecentlyDone(resolvedAt: string | null): boolean {
  if (!resolvedAt) return false;
  return Date.now() - Date.parse(resolvedAt) < 2 * 86_400_000;
}
