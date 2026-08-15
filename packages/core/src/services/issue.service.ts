import {
  DEFAULT_RESOLUTIONS,
  INVERSE_LINK_TYPE,
  RankExhaustedError,
  applyTransition,
  evaluateTransitions,
  initialRanks,
  rankBetween,
  sortByRank,
  type BulkIssueRequest,
  type CreateIssueRequest,
  type Issue,
  type IssueLinkType,
  type IssueView,
  type Status,
  type Transition,
  type UpdateIssueRequest,
  WorkflowError,
} from '@ttms/shared';
import { badRequest, conflict, forbidden, gone, notFound, validationFailed, ServiceError } from '../errors.js';
import type { RepoTx, Repositories } from '../repos/types.js';
import { AuditService, diffFields } from './audit.service.js';
import type { AccessService, Actor } from './access.service.js';
import type { NotificationService } from './notification.service.js';

/** Fields whose changes are worth an audit row and an activity-feed line. */
const AUDITED_FIELDS = [
  'summary',
  'description',
  'status_id',
  'resolution',
  'priority',
  'assignee_id',
  'reporter_id',
  'sprint_id',
  'parent_id',
  'epic_id',
  'type_id',
  'story_points',
  'original_estimate_min',
  'labels',
  'components',
  'due_date',
  'watchers',
  'rank',
  'key',
  'project_id',
] as const;

export interface IssueContext {
  statuses: Status[];
  transitions: Transition[];
}

export class IssueService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  /**
   * Denormalises issues into the shape the UI consumes. Still no storage concept in
   * sight — this is a join, expressed in the language of the domain.
   */
  async toViews(tenantId: string, issues: readonly Issue[]): Promise<IssueView[]> {
    if (issues.length === 0) return [];

    const [projects, users] = await Promise.all([
      this.repos.projects.list(tenantId, { includeArchived: true }),
      this.repos.users.list(tenantId),
    ]);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const userById = new Map(users.map((u) => [u.id, u]));

    const projectIds = [...new Set(issues.map((i) => i.project_id))];
    const typeById = new Map<string, Awaited<ReturnType<typeof this.repos.issueTypes.findById>>>();
    const statusById = new Map<string, Status>();
    for (const projectId of projectIds) {
      for (const type of await this.repos.issueTypes.listForProject(tenantId, projectId)) {
        typeById.set(type.id, type);
      }
      for (const status of await this.repos.statuses.listForProject(tenantId, projectId)) {
        statusById.set(status.id, status);
      }
    }

    const referenced = new Set<string>();
    for (const issue of issues) {
      if (issue.epic_id) referenced.add(issue.epic_id);
      if (issue.parent_id) referenced.add(issue.parent_id);
    }
    const relatedById = new Map(
      (await this.repos.issues.listByIds(tenantId, [...referenced])).map((i) => [i.id, i]),
    );

    const views: IssueView[] = [];
    for (const issue of issues) {
      const type = typeById.get(issue.type_id);
      const status = statusById.get(issue.status_id);
      const subtasks = await this.repos.issues.listSubtasks(tenantId, issue.id);
      const doneStatusIds = new Set(
        [...statusById.values()].filter((s) => s.category === 'done').map((s) => s.id),
      );
      views.push({
        ...issue,
        type_name: type?.name ?? 'Unknown',
        type_icon_key: type?.icon_key ?? 'square',
        type_is_epic: type?.is_epic ?? false,
        type_is_subtask: type?.is_subtask ?? false,
        status_name: status?.name ?? 'Unknown',
        status_category: status?.category ?? 'todo',
        project_key: projectById.get(issue.project_id)?.key ?? '???',
        assignee_name: issue.assignee_id ? (userById.get(issue.assignee_id)?.display_name ?? null) : null,
        reporter_name: userById.get(issue.reporter_id)?.display_name ?? null,
        epic_key: issue.epic_id ? (relatedById.get(issue.epic_id)?.key ?? null) : null,
        parent_key: issue.parent_id ? (relatedById.get(issue.parent_id)?.key ?? null) : null,
        subtask_count: subtasks.length,
        subtask_done_count: subtasks.filter((s) => doneStatusIds.has(s.status_id)).length,
        comment_count: await this.repos.comments.countForIssue(tenantId, issue.id),
      });
    }
    return views;
  }

  async getByKeyOrId(actor: Actor, keyOrId: string): Promise<Issue> {
    const byId = /^[0-9a-f-]{36}$/i.test(keyOrId)
      ? await this.repos.issues.findById(actor.tenantId, keyOrId)
      : null;
    const issue = byId ?? (await this.repos.issues.findByKey(actor.tenantId, keyOrId));
    if (!issue) throw notFound(`Issue ${keyOrId} not found`);
    await this.access.require(actor, issue.project_id, 'issue.view');
    return issue;
  }

  async context(tenantId: string, projectId: string): Promise<IssueContext> {
    const [statuses, transitions] = await Promise.all([
      this.repos.statuses.listForProject(tenantId, projectId),
      this.repos.transitions.listForProject(tenantId, projectId),
    ]);
    return { statuses, transitions };
  }

  async listForBoard(actor: Actor, projectId: string, sprintId?: string | null): Promise<IssueView[]> {
    await this.access.require(actor, projectId, 'issue.view');
    const issues = await this.repos.issues.listForProject(actor.tenantId, projectId);
    const scoped = sprintId === undefined ? issues : issues.filter((i) => (i.sprint_id ?? null) === sprintId);
    return this.toViews(actor.tenantId, sortByRank(scoped));
  }

  /** Issues the actor may see anywhere in the tenant, for search and the list view. */
  async listVisible(actor: Actor): Promise<IssueView[]> {
    const summary = await this.access.accessSummary(actor.tenantId, actor.userId);
    const readable = new Set(
      summary.projects.filter((p) => p.access.permissions.has('issue.view')).map((p) => p.projectId),
    );
    if (readable.size === 0) return [];
    const issues = await this.repos.issues.listForTenant(actor.tenantId, {
      projectIds: [...readable],
    });
    return this.toViews(actor.tenantId, issues);
  }

  // -------------------------------------------------------------------------
  // Create
  // -------------------------------------------------------------------------

  async create(actor: Actor, input: CreateIssueRequest): Promise<Issue> {
    const { project } = await this.access.requireWritableProject(actor, input.project_id, 'issue.create');
    const { statuses } = await this.context(actor.tenantId, project.id);

    const type = await this.repos.issueTypes.findById(actor.tenantId, input.type_id);
    if (!type || type.project_id !== project.id) {
      throw validationFailed('That issue type does not belong to this project', { field: 'type_id' });
    }

    const first = statuses[0];
    if (!first) throw validationFailed('This project has no statuses configured');
    const status = input.status_id
      ? (statuses.find((s) => s.id === input.status_id) ?? first)
      : first;

    if (input.parent_id) await this.assertParentValid(actor.tenantId, null, input.parent_id, project.id);
    if (input.epic_id) await this.assertEpicValid(actor.tenantId, null, input.epic_id, project.id);
    if (input.sprint_id) await this.assertSprintValid(actor.tenantId, input.sprint_id, project.id);

    const assignee =
      input.assignee_id ?? (project.default_assignee === 'lead' ? project.lead_user_id : null);

    return this.repos.transaction('issue.create', async (tx) => {
      // The number comes from the project counter, incremented in this same job.
      const number = await this.repos.projects.nextIssueNumber(actor.tenantId, tx, project.id);
      const key = `${project.key}-${number}`;

      const rank = await this.nextRankForColumn(actor.tenantId, project.id, status.id);

      const issue = await this.repos.issues.create(actor.tenantId, tx, {
        project_id: project.id,
        key,
        type_id: type.id,
        summary: input.summary,
        description: input.description,
        status_id: status.id,
        resolution: null,
        priority: input.priority,
        assignee_id: assignee,
        reporter_id: actor.userId,
        sprint_id: project.features.agile ? input.sprint_id : null,
        parent_id: input.parent_id,
        epic_id: project.features.agile ? input.epic_id : null,
        story_points: project.features.agile ? input.story_points : null,
        original_estimate_min: project.features.timeEstimates ? input.original_estimate_min : null,
        labels: input.labels,
        components: input.components,
        due_date: input.due_date,
        rank,
        resolved_at: null,
        watchers: [actor.userId],
        alias_keys: [],
      });

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issue.id,
        action: 'created',
      });

      if (issue.assignee_id) {
        await this.notifications.issueAssigned(actor.tenantId, tx, {
          issue,
          actorId: actor.userId,
          assigneeId: issue.assignee_id,
        });
      }

      return issue;
    });
  }

  // -------------------------------------------------------------------------
  // Update
  // -------------------------------------------------------------------------

  async update(actor: Actor, issueId: string, input: UpdateIssueRequest): Promise<Issue> {
    const existing = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!existing) throw gone('This issue has been deleted.');
    const { project } = await this.access.requireWritableProject(actor, existing.project_id, 'issue.view');
    await this.access.requireIssueEdit(actor, existing.project_id, existing.reporter_id);

    const { updated_at: knownUpdatedAt, ...patch } = input;

    if (patch.assignee_id !== undefined && patch.assignee_id !== existing.assignee_id) {
      await this.access.require(actor, existing.project_id, 'issue.assign');
    }

    if (patch.parent_id) {
      await this.assertParentValid(actor.tenantId, existing.id, patch.parent_id, existing.project_id);
    }
    if (patch.epic_id) {
      await this.assertEpicValid(actor.tenantId, existing.id, patch.epic_id, existing.project_id);
    }
    if (patch.sprint_id) {
      await this.assertSprintValid(actor.tenantId, patch.sprint_id, existing.project_id);
    }
    if (patch.assignee_id) await this.assertUserExists(actor.tenantId, patch.assignee_id);

    // Agile fields cannot be set on a project with agile switched off.
    if (!project.features.agile) {
      delete patch.sprint_id;
      delete patch.epic_id;
      delete patch.story_points;
    }

    return this.repos.transaction('issue.update', async (tx) => {
      const current = await this.repos.issues.findById(actor.tenantId, issueId);
      if (!current) throw gone('This issue has been deleted.');
      this.assertNotStale(current, knownUpdatedAt, patch);

      const changes = diffFields(current as unknown as Record<string, unknown>, patch, AUDITED_FIELDS);
      if (changes.length === 0) return current;

      const updated = await this.repos.issues.update(actor.tenantId, tx, issueId, patch as Partial<Issue>);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'updated',
        changes,
      });

      if (patch.assignee_id && patch.assignee_id !== current.assignee_id) {
        await this.notifications.issueAssigned(actor.tenantId, tx, {
          issue: updated,
          actorId: actor.userId,
          assigneeId: patch.assignee_id,
        });
      }
      return updated;
    });
  }

  /**
   * Optimistic concurrency: if the stored updated_at differs from the one the client
   * knew, answer 409 with the current row and the fields that actually collide, so the
   * client can offer keep-mine / take-theirs per field. Never silently overwrite.
   */
  private assertNotStale(current: Issue, knownUpdatedAt: string, patch: Record<string, unknown>): void {
    if (current.updated_at === knownUpdatedAt) return;
    const collisions = Object.keys(patch).filter((field) => field in current);
    throw conflict('This issue changed while you were editing it.', {
      current,
      fields: collisions,
    });
  }

  // -------------------------------------------------------------------------
  // Transition
  // -------------------------------------------------------------------------

  async transition(
    actor: Actor,
    issueId: string,
    input: { updated_at: string; to_status_id: string; resolution?: string | null; fields?: Record<string, unknown> },
  ): Promise<Issue> {
    const existing = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!existing) throw gone('This issue has been deleted.');
    await this.access.requireWritableProject(actor, existing.project_id, 'issue.view');
    const access = await this.access.accessFor(actor.tenantId, actor.userId, existing.project_id);
    const { statuses, transitions } = await this.context(actor.tenantId, existing.project_id);

    return this.repos.transaction('issue.transition', async (tx) => {
      const current = await this.repos.issues.findById(actor.tenantId, issueId);
      if (!current) throw gone('This issue has been deleted.');
      this.assertNotStale(current, input.updated_at, { status_id: input.to_status_id });

      let outcome;
      try {
        outcome = applyTransition(
          current,
          input.to_status_id,
          statuses,
          transitions,
          { permissions: access.permissions, roleKeys: access.roleKeys },
          actor.userId,
          { resolution: input.resolution ?? null, ...(input.fields ?? {}) },
          tx.now,
        );
      } catch (error) {
        if (error instanceof WorkflowError) {
          throw error.code === 'role_not_permitted'
            ? forbidden(error.message, error.details)
            : validationFailed(error.message, error.details);
        }
        throw error;
      }

      const fromStatus = statuses.find((s) => s.id === current.status_id);
      const toStatus = statuses.find((s) => s.id === outcome.status_id);

      // A column change puts the card at the bottom of its new column.
      const rank = await this.nextRankForColumn(actor.tenantId, current.project_id, outcome.status_id);

      const patch: Partial<Issue> = {
        status_id: outcome.status_id,
        resolution: outcome.resolution,
        resolved_at: outcome.resolved_at,
        rank,
      };
      if (outcome.assignee_id !== undefined) patch.assignee_id = outcome.assignee_id;

      const updated = await this.repos.issues.update(actor.tenantId, tx, issueId, patch);

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'transitioned',
        changes: [
          { field: 'status_id', from: fromStatus?.name ?? current.status_id, to: toStatus?.name ?? outcome.status_id },
          ...(outcome.resolution !== current.resolution
            ? [{ field: 'resolution', from: current.resolution, to: outcome.resolution }]
            : []),
        ],
      });

      await this.notifications.issueStatusChanged(actor.tenantId, tx, {
        issue: updated,
        actorId: actor.userId,
        fromStatus: fromStatus?.name ?? '',
        toStatus: toStatus?.name ?? '',
      });

      return updated;
    });
  }

  /** What the client may offer, computed by the same engine the server enforces. */
  async availableTransitions(actor: Actor, issue: Issue) {
    const access = await this.access.accessFor(actor.tenantId, actor.userId, issue.project_id);
    const { statuses, transitions } = await this.context(actor.tenantId, issue.project_id);
    return evaluateTransitions(issue, statuses, transitions, {
      permissions: access.permissions,
      roleKeys: access.roleKeys,
    });
  }

  // -------------------------------------------------------------------------
  // Ranking
  // -------------------------------------------------------------------------

  async rank(
    actor: Actor,
    issueId: string,
    input: {
      after_issue_id?: string | null;
      before_issue_id?: string | null;
      status_id?: string;
      sprint_id?: string | null;
    },
  ): Promise<Issue> {
    const existing = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!existing) throw gone('This issue has been deleted.');
    await this.access.requireWritableProject(actor, existing.project_id, 'issue.rank');

    return this.repos.transaction('issue.rank', async (tx) => {
      const current = await this.repos.issues.findById(actor.tenantId, issueId);
      if (!current) throw gone('This issue has been deleted.');

      let bounds = await this.rankBounds(actor.tenantId, current, input);

      let rank: string;
      try {
        rank = rankBetween(bounds.lower, bounds.upper);
      } catch (error) {
        if (!(error instanceof RankExhaustedError)) throw error;
        // The gap can no longer be split: rebalance the project, then retry once.
        await this.rebalanceProject(actor.tenantId, tx, current.project_id);
        bounds = await this.rankBounds(actor.tenantId, current, input);
        rank = rankBetween(bounds.lower, bounds.upper);
      }

      const patch: Partial<Issue> = { rank };
      if (input.status_id && input.status_id !== current.status_id) {
        const status = await this.repos.statuses.findById(actor.tenantId, input.status_id);
        if (!status || status.project_id !== current.project_id) {
          throw validationFailed('That status does not belong to this project');
        }
        patch.status_id = status.id;
        if (status.category === 'done' && !current.resolved_at) {
          patch.resolved_at = tx.now;
          patch.resolution = current.resolution ?? DEFAULT_RESOLUTIONS[0];
        }
        if (status.category !== 'done' && current.resolved_at) {
          patch.resolved_at = null;
          patch.resolution = null;
        }
      }
      if (input.sprint_id !== undefined) patch.sprint_id = input.sprint_id;

      const updated = await this.repos.issues.update(actor.tenantId, tx, issueId, patch);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'ranked',
        changes: diffFields(current as unknown as Record<string, unknown>, patch, AUDITED_FIELDS),
      });
      return updated;
    });
  }

  /**
   * Turns "put me after A / before B" into a live pair of neighbouring ranks.
   *
   * The anchors alone are not enough: two users dropping onto the same anchor at the
   * same moment would both compute the identical midpoint and collide. Re-deriving the
   * tightest bounds from the ranks that exist right now — inside the write queue —
   * makes the second drop land next to the first instead of on top of it.
   */
  private async rankBounds(
    tenantId: string,
    moving: Issue,
    input: { after_issue_id?: string | null; before_issue_id?: string | null },
  ): Promise<{ lower: string | null; upper: string | null }> {
    const after = input.after_issue_id
      ? await this.repos.issues.findById(tenantId, input.after_issue_id)
      : null;
    const before = input.before_issue_id
      ? await this.repos.issues.findById(tenantId, input.before_issue_id)
      : null;

    const others = (await this.repos.issues.listForProject(tenantId, moving.project_id))
      .filter((issue) => issue.id !== moving.id && issue.rank.length > 0)
      .map((issue) => issue.rank)
      .sort();

    let lower = after?.rank ?? null;
    let upper = before?.rank ?? null;

    if (upper !== null) {
      // The nearest rank below the anchor, which may have appeared a moment ago.
      const tightened = others.filter((rank) => rank < upper!).at(-1) ?? null;
      if (tightened !== null && (lower === null || tightened > lower)) lower = tightened;
    } else if (lower !== null) {
      const tightened = others.find((rank) => rank > lower!) ?? null;
      if (tightened !== null) upper = tightened;
    } else {
      // No anchors at all: append to the end of the project's ordering.
      lower = others.at(-1) ?? null;
    }

    return { lower, upper };
  }

  private async rebalanceProject(tenantId: string, tx: RepoTx, projectId: string): Promise<void> {
    const issues = sortByRank(await this.repos.issues.listForProject(tenantId, projectId));
    const ranks = initialRanks(issues.length);
    for (const [index, issue] of issues.entries()) {
      await this.repos.issues.update(tenantId, tx, issue.id, {
        rank: ranks[index]!,
        updated_at: issue.updated_at,
      });
    }
  }

  private async nextRankForColumn(tenantId: string, projectId: string, statusId: string): Promise<string> {
    const column = sortByRank(
      await this.repos.issues.listForProject(tenantId, projectId, { statusIds: [statusId] }),
    );
    const last = column[column.length - 1];
    try {
      return rankBetween(last?.rank ?? null, null);
    } catch {
      return initialRanks(column.length + 1).at(-1)!;
    }
  }

  // -------------------------------------------------------------------------
  // Move, clone, delete
  // -------------------------------------------------------------------------

  /**
   * Moving to another project issues a new key, keeps the old one as an alias so old
   * links resolve, maps the status onto the target workflow, and clears sprint and epic
   * when they do not exist there. Subtasks move with their parent.
   */
  async move(actor: Actor, issueId: string, targetProjectId: string, statusMap?: Record<string, string>): Promise<Issue> {
    const existing = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!existing) throw gone('This issue has been deleted.');
    await this.access.require(actor, existing.project_id, 'issue.move');
    const { project: target } = await this.access.requireWritableProject(actor, targetProjectId, 'issue.create');
    if (target.id === existing.project_id) return existing;

    const [sourceStatuses, targetStatuses, targetTypes] = await Promise.all([
      this.repos.statuses.listForProject(actor.tenantId, existing.project_id),
      this.repos.statuses.listForProject(actor.tenantId, target.id),
      this.repos.issueTypes.listForProject(actor.tenantId, target.id),
    ]);

    const sourceStatus = sourceStatuses.find((s) => s.id === existing.status_id);
    const mappedId = statusMap?.[existing.status_id];
    const targetStatus =
      targetStatuses.find((s) => s.id === mappedId) ??
      targetStatuses.find((s) => s.name === sourceStatus?.name) ??
      targetStatuses.find((s) => s.category === sourceStatus?.category) ??
      targetStatuses[0];
    if (!targetStatus) throw validationFailed('The target project has no statuses configured');

    const sourceType = await this.repos.issueTypes.findById(actor.tenantId, existing.type_id);
    const targetType =
      targetTypes.find((t) => t.name === sourceType?.name) ??
      targetTypes.find((t) => t.is_subtask === (sourceType?.is_subtask ?? false)) ??
      targetTypes[0];
    if (!targetType) throw validationFailed('The target project has no issue types configured');

    return this.repos.transaction('issue.move', async (tx) => {
      const number = await this.repos.projects.nextIssueNumber(actor.tenantId, tx, target.id);
      const newKey = `${target.key}-${number}`;
      const rank = await this.nextRankForColumn(actor.tenantId, target.id, targetStatus.id);

      const updated = await this.repos.issues.update(actor.tenantId, tx, issueId, {
        project_id: target.id,
        key: newKey,
        alias_keys: [...existing.alias_keys, existing.key],
        status_id: targetStatus.id,
        type_id: targetType.id,
        sprint_id: null,
        epic_id: null,
        rank,
      });

      // A subtask follows its parent, keeping the tree inside one project.
      for (const subtask of await this.repos.issues.listSubtasks(actor.tenantId, issueId)) {
        const subNumber = await this.repos.projects.nextIssueNumber(actor.tenantId, tx, target.id);
        const subType =
          targetTypes.find((t) => t.is_subtask) ?? targetType;
        await this.repos.issues.update(actor.tenantId, tx, subtask.id, {
          project_id: target.id,
          key: `${target.key}-${subNumber}`,
          alias_keys: [...subtask.alias_keys, subtask.key],
          status_id: targetStatus.id,
          type_id: subType.id,
          sprint_id: null,
          epic_id: null,
        });
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'moved',
        changes: [
          { field: 'project_id', from: existing.project_id, to: target.id },
          { field: 'key', from: existing.key, to: newKey },
        ],
      });
      return updated;
    });
  }

  async clone(
    actor: Actor,
    issueId: string,
    options: { summary?: string; include_subtasks?: boolean; include_links?: boolean },
  ): Promise<Issue> {
    const source = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!source) throw gone('This issue has been deleted.');
    await this.access.require(actor, source.project_id, 'issue.clone');
    const { project } = await this.access.requireWritableProject(actor, source.project_id, 'issue.create');

    return this.repos.transaction('issue.clone', async (tx) => {
      const number = await this.repos.projects.nextIssueNumber(actor.tenantId, tx, project.id);
      const rank = await this.nextRankForColumn(actor.tenantId, project.id, source.status_id);
      const clone = await this.repos.issues.create(actor.tenantId, tx, {
        ...source,
        key: `${project.key}-${number}`,
        summary: options.summary ?? `Copy of ${source.summary}`,
        reporter_id: actor.userId,
        resolution: null,
        resolved_at: null,
        rank,
        alias_keys: [],
        watchers: [actor.userId],
      });

      if (options.include_subtasks) {
        for (const subtask of await this.repos.issues.listSubtasks(actor.tenantId, issueId)) {
          const subNumber = await this.repos.projects.nextIssueNumber(actor.tenantId, tx, project.id);
          await this.repos.issues.create(actor.tenantId, tx, {
            ...subtask,
            key: `${project.key}-${subNumber}`,
            parent_id: clone.id,
            reporter_id: actor.userId,
            resolution: null,
            resolved_at: null,
            alias_keys: [],
            watchers: [actor.userId],
          });
        }
      }

      if (options.include_links) {
        for (const link of await this.repos.issueLinks.listForIssue(actor.tenantId, issueId)) {
          const isSource = link.source_issue_id === issueId;
          await this.repos.issueLinks.create(actor.tenantId, tx, {
            source_issue_id: isSource ? clone.id : link.source_issue_id,
            target_issue_id: isSource ? link.target_issue_id : clone.id,
            type: link.type,
            created_by: actor.userId,
          });
        }
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: clone.id,
        action: 'cloned',
        changes: [{ field: 'source', from: source.key, to: clone.key }],
      });
      return clone;
    });
  }

  async delete(actor: Actor, issueId: string): Promise<void> {
    const existing = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!existing) return;
    await this.access.requireWritableProject(actor, existing.project_id, 'issue.delete');

    await this.repos.transaction('issue.delete', async (tx) => {
      // Deleting an epic detaches its children; it never cascades.
      for (const child of await this.repos.issues.listByEpic(actor.tenantId, issueId)) {
        await this.repos.issues.update(actor.tenantId, tx, child.id, {
          epic_id: null,
          updated_at: child.updated_at,
        });
      }
      for (const subtask of await this.repos.issues.listSubtasks(actor.tenantId, issueId)) {
        await this.repos.issues.delete(actor.tenantId, tx, subtask.id);
      }
      await this.repos.issueLinks.deleteForIssue(actor.tenantId, tx, issueId);
      await this.repos.issues.delete(actor.tenantId, tx, issueId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'deleted',
        changes: [{ field: 'key', from: existing.key, to: '' }],
      });
    });
  }

  // -------------------------------------------------------------------------
  // Links
  // -------------------------------------------------------------------------

  async link(actor: Actor, issueId: string, type: IssueLinkType, targetKey: string) {
    const source = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!source) throw gone('This issue has been deleted.');
    await this.access.require(actor, source.project_id, 'issue.link');

    const target = await this.repos.issues.findByKey(actor.tenantId, targetKey);
    if (!target) throw notFound(`No issue with key ${targetKey}`);
    if (target.id === source.id) throw validationFailed('An issue cannot be linked to itself');

    if (type === 'blocks' || type === 'is_blocked_by') {
      const from = type === 'blocks' ? source.id : target.id;
      const to = type === 'blocks' ? target.id : source.id;
      await this.assertNoBlockCycle(actor.tenantId, from, to);
    }

    return this.repos.transaction('issue.link', async (tx) => {
      const link = await this.repos.issueLinks.create(actor.tenantId, tx, {
        source_issue_id: source.id,
        type,
        target_issue_id: target.id,
        created_by: actor.userId,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: source.id,
        action: 'linked',
        changes: [{ field: type, from: '', to: target.key }],
      });
      return link;
    });
  }

  async unlink(actor: Actor, issueId: string, linkId: string): Promise<void> {
    const issue = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!issue) throw gone('This issue has been deleted.');
    await this.access.require(actor, issue.project_id, 'issue.link');
    await this.repos.transaction('issue.unlink', async (tx) => {
      await this.repos.issueLinks.delete(actor.tenantId, tx, linkId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'issue',
        entityId: issueId,
        action: 'unlinked',
      });
    });
  }

  async listLinks(actor: Actor, issueId: string) {
    const issue = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!issue) throw notFound('Issue not found');
    await this.access.require(actor, issue.project_id, 'issue.view');
    const links = await this.repos.issueLinks.listForIssue(actor.tenantId, issueId);
    const others = await this.repos.issues.listByIds(
      actor.tenantId,
      links.map((l) => (l.source_issue_id === issueId ? l.target_issue_id : l.source_issue_id)),
    );
    const byId = new Map(others.map((i) => [i.id, i]));
    return links.map((link) => {
      const outgoing = link.source_issue_id === issueId;
      const other = byId.get(outgoing ? link.target_issue_id : link.source_issue_id);
      return {
        id: link.id,
        // A link is stored once and read from both ends, so the label flips for the target.
        type: outgoing ? link.type : INVERSE_LINK_TYPE[link.type],
        issue: other ?? null,
      };
    });
  }

  // -------------------------------------------------------------------------
  // Watching and bulk actions
  // -------------------------------------------------------------------------

  async setWatching(actor: Actor, issueId: string, watching: boolean): Promise<Issue> {
    const issue = await this.repos.issues.findById(actor.tenantId, issueId);
    if (!issue) throw gone('This issue has been deleted.');
    await this.access.require(actor, issue.project_id, 'issue.view');
    const watchers = new Set(issue.watchers);
    if (watching) watchers.add(actor.userId);
    else watchers.delete(actor.userId);

    return this.repos.transaction('issue.watch', (tx) =>
      this.repos.issues.update(actor.tenantId, tx, issueId, {
        watchers: [...watchers],
        updated_at: issue.updated_at,
      }),
    );
  }

  /** Bulk actions report per-issue outcomes rather than failing the whole batch. */
  async bulk(actor: Actor, input: BulkIssueRequest) {
    const succeeded: string[] = [];
    const failed: { id: string; code: ServiceError['code']; message: string }[] = [];

    for (const id of input.issue_ids) {
      try {
        const issue = await this.repos.issues.findById(actor.tenantId, id);
        if (!issue) throw gone('Issue no longer exists');
        switch (input.action.kind) {
          case 'transition':
            await this.transition(actor, id, {
              updated_at: issue.updated_at,
              to_status_id: input.action.to_status_id,
              resolution: input.action.resolution ?? null,
            });
            break;
          case 'assign':
            await this.update(actor, id, {
              updated_at: issue.updated_at,
              assignee_id: input.action.assignee_id,
            });
            break;
          case 'add_label':
            await this.update(actor, id, {
              updated_at: issue.updated_at,
              labels: [...new Set([...issue.labels, input.action.label])],
            });
            break;
          case 'remove_label':
            await this.update(actor, id, {
              updated_at: issue.updated_at,
              labels: issue.labels.filter((l) => l !== (input.action as { label: string }).label),
            });
            break;
          case 'move_to_sprint':
            await this.update(actor, id, {
              updated_at: issue.updated_at,
              sprint_id: input.action.sprint_id,
            });
            break;
          case 'set_priority':
            await this.update(actor, id, {
              updated_at: issue.updated_at,
              priority: input.action.priority,
            });
            break;
          case 'delete':
            await this.delete(actor, id);
            break;
        }
        succeeded.push(id);
      } catch (error) {
        const serviceError =
          error instanceof ServiceError ? error : new ServiceError('internal', String(error));
        failed.push({ id, code: serviceError.code, message: serviceError.message });
      }
    }
    return { succeeded, failed };
  }

  // -------------------------------------------------------------------------
  // Referential integrity the file cannot enforce
  // -------------------------------------------------------------------------

  private async assertUserExists(tenantId: string, userId: string): Promise<void> {
    const user = await this.repos.users.findById(tenantId, userId);
    if (!user) throw validationFailed('That user does not exist in this organisation');
  }

  private async assertSprintValid(tenantId: string, sprintId: string, projectId: string): Promise<void> {
    const sprint = await this.repos.sprints.findById(tenantId, sprintId);
    if (!sprint || sprint.project_id !== projectId) {
      throw validationFailed('That sprint does not belong to this project', { field: 'sprint_id' });
    }
  }

  private async assertParentValid(
    tenantId: string,
    issueId: string | null,
    parentId: string,
    projectId: string,
  ): Promise<void> {
    if (issueId && parentId === issueId) throw validationFailed('An issue cannot be its own parent');
    const parent = await this.repos.issues.findById(tenantId, parentId);
    if (!parent) throw validationFailed('That parent issue does not exist', { field: 'parent_id' });
    if (parent.project_id !== projectId) {
      throw validationFailed('A subtask must live in the same project as its parent', { field: 'parent_id' });
    }
    if (!issueId) return;

    const path = [issueId];
    let cursor: string | null = parentId;
    const seen = new Set<string>();
    while (cursor) {
      path.push(cursor);
      if (cursor === issueId) {
        throw validationFailed(`That would create a parent cycle: ${path.join(' → ')}`, { path });
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const next: string | null =
        (await this.repos.issues.findById(tenantId, cursor))?.parent_id ?? null;
      cursor = next;
    }
  }

  private async assertEpicValid(
    tenantId: string,
    issueId: string | null,
    epicId: string,
    projectId: string,
  ): Promise<void> {
    if (issueId && epicId === issueId) throw validationFailed('An issue cannot be its own epic');
    const epic = await this.repos.issues.findById(tenantId, epicId);
    if (!epic) throw validationFailed('That epic does not exist', { field: 'epic_id' });
    if (epic.project_id !== projectId) {
      throw validationFailed('An epic must live in the same project', { field: 'epic_id' });
    }

    const path = issueId ? [issueId] : [];
    let cursor: string | null = epicId;
    const seen = new Set<string>();
    while (cursor) {
      path.push(cursor);
      if (issueId && cursor === issueId) {
        throw validationFailed(`That would create an epic cycle: ${path.join(' → ')}`, { path });
      }
      if (seen.has(cursor)) break;
      seen.add(cursor);
      const next: string | null = (await this.repos.issues.findById(tenantId, cursor))?.epic_id ?? null;
      cursor = next;
    }
  }

  /** A blocks B, B blocks C, C blocks A is rejected with the offending path named. */
  private async assertNoBlockCycle(tenantId: string, fromId: string, toId: string): Promise<void> {
    const queue: string[][] = [[toId]];
    const seen = new Set<string>([toId]);
    while (queue.length > 0) {
      const path = queue.shift()!;
      const nodeId = path[path.length - 1]!;
      if (nodeId === fromId) {
        const keys: string[] = [];
        for (const id of [fromId, ...path]) {
          keys.push((await this.repos.issues.findById(tenantId, id))?.key ?? id);
        }
        throw validationFailed(`That link would create a blocking cycle: ${keys.join(' → ')}`, {
          path: keys,
        });
      }
      const links = await this.repos.issueLinks.listForIssue(tenantId, nodeId);
      for (const link of links) {
        const next =
          link.type === 'blocks' && link.source_issue_id === nodeId
            ? link.target_issue_id
            : link.type === 'is_blocked_by' && link.target_issue_id === nodeId
              ? link.source_issue_id
              : null;
        if (!next || seen.has(next)) continue;
        seen.add(next);
        queue.push([...path, next]);
      }
    }
  }
}

export { badRequest };
