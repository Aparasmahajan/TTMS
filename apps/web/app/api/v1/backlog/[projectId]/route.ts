import { ok, withAuth } from '@/lib/server/api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = withAuth<{ projectId: string }>(async ({ runtime, actor, params }) => {
  const project = await runtime.services.projects.get(actor, params.projectId);
  const backlog = await runtime.services.sprints.backlog(actor, project.id);

  const ids = [...backlog.sections.flatMap((s) => s.issueIds), ...backlog.backlogIssueIds];
  const issues = await runtime.repos.issues.listByIds(actor.tenantId, ids);
  const views = await runtime.services.issues.toViews(actor.tenantId, issues);

  const [statuses, types, access] = await Promise.all([
    runtime.repos.statuses.listForProject(actor.tenantId, project.id),
    runtime.repos.issueTypes.listForProject(actor.tenantId, project.id),
    runtime.services.access.accessFor(actor.tenantId, actor.userId, project.id),
  ]);

  return ok({
    project,
    ...backlog,
    issues: views,
    statuses,
    issueTypes: types,
    permissions: [...access.permissions],
  });
});
