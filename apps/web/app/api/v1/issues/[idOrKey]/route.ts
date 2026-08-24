import { UpdateIssueRequest } from '@ttms/shared';
import { ok, parseBody, withAuth } from '@/lib/server/api';
import { resolveIssueForWrite } from '@/lib/server/issues';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The issue plus everything the detail screen needs in one round trip. */
export const GET = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params }) => {
  const issue = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  const [views, transitions, comments, links, activity, subtasks, statuses, types, sprints] =
    await Promise.all([
      runtime.services.issues.toViews(actor.tenantId, [issue]),
      runtime.services.issues.availableTransitions(actor, issue),
      runtime.services.comments.list(actor, issue.id),
      runtime.services.issues.listLinks(actor, issue.id),
      runtime.services.audit.listForIssue(actor.tenantId, issue.id),
      runtime.repos.issues.listSubtasks(actor.tenantId, issue.id),
      runtime.repos.statuses.listForProject(actor.tenantId, issue.project_id),
      runtime.repos.issueTypes.listForProject(actor.tenantId, issue.project_id),
      runtime.repos.sprints.listForProject(actor.tenantId, issue.project_id),
    ]);

  return ok({
    issue: views[0],
    transitions: transitions.allowed.map((t) => ({
      to_status_id: t.to.id,
      name: t.to.name,
      category: t.to.category,
      requiredFields: t.requiredFields,
    })),
    blockedTransitions: transitions.blocked.map((t) => ({
      to_status_id: t.to?.id ?? null,
      name: t.to?.name ?? t.transition.name,
      reason: t.reason,
    })),
    comments,
    links,
    activity,
    subtasks: await runtime.services.issues.toViews(actor.tenantId, subtasks),
    statuses,
    issueTypes: types,
    sprints,
  });
});

export const PATCH = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params, request }) => {
  // Body first: whether the caller is holding the row decides 404 against 410.
  const input = await parseBody(request, UpdateIssueRequest);
  const existing = await resolveIssueForWrite(
    runtime,
    actor,
    decodeURIComponent(params.idOrKey),
    input.updated_at,
  );
  const updated = await runtime.services.issues.update(actor, existing.id, input);
  const [view] = await runtime.services.issues.toViews(actor.tenantId, [updated]);
  return ok(view);
});

export const DELETE = withAuth<{ idOrKey: string }>(async ({ runtime, actor, params }) => {
  const existing = await runtime.services.issues.getByKeyOrId(actor, decodeURIComponent(params.idOrKey));
  await runtime.services.issues.delete(actor, existing.id);
  return ok({ deleted: true });
});
