import { sortByRank, type Sprint } from '@ttms/shared';
import { conflict, notFound, validationFailed } from '../errors.js';
import type { Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';
import { AuditService, diffFields } from './audit.service.js';

export class SprintService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async list(actor: Actor, projectId: string): Promise<Sprint[]> {
    await this.access.require(actor, projectId, 'project.view');
    return this.repos.sprints.listForProject(actor.tenantId, projectId);
  }

  private async requireAgile(actor: Actor, projectId: string) {
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!project) throw notFound('Project not found');
    if (!project.features.agile) {
      throw validationFailed('Sprints are switched off for this project. Enable agile features first.');
    }
    return project;
  }

  async create(
    actor: Actor,
    input: { project_id: string; name: string; goal: string; start_date: string | null; end_date: string | null },
  ): Promise<Sprint> {
    await this.access.requireWritableProject(actor, input.project_id, 'sprint.manage');
    await this.requireAgile(actor, input.project_id);
    const existing = await this.repos.sprints.listForProject(actor.tenantId, input.project_id);

    return this.repos.transaction('sprint.create', async (tx) => {
      const sprint = await this.repos.sprints.create(actor.tenantId, tx, {
        project_id: input.project_id,
        name: input.name,
        goal: input.goal,
        state: 'future',
        start_date: input.start_date,
        end_date: input.end_date,
        completed_at: null,
        order_index: existing.length,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'sprint',
        entityId: sprint.id,
        action: 'created',
        changes: [{ field: 'name', from: '', to: sprint.name }],
      });
      return sprint;
    });
  }

  async update(actor: Actor, sprintId: string, patch: Partial<Sprint>): Promise<Sprint> {
    const sprint = await this.repos.sprints.findById(actor.tenantId, sprintId);
    if (!sprint) throw notFound('Sprint not found');
    await this.access.requireWritableProject(actor, sprint.project_id, 'sprint.manage');

    return this.repos.transaction('sprint.update', async (tx) => {
      const changes = diffFields(sprint as unknown as Record<string, unknown>, patch, [
        'name',
        'goal',
        'start_date',
        'end_date',
        'state',
      ]);
      const updated = await this.repos.sprints.update(actor.tenantId, tx, sprintId, patch);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'sprint',
        entityId: sprintId,
        action: 'updated',
        changes,
      });
      return updated;
    });
  }

  /**
   * Starting a sprint is exclusive unless the project enables parallel sprints — and the
   * check happens inside the write queue, so two users starting at once cannot both win.
   */
  async start(actor: Actor, sprintId: string): Promise<Sprint> {
    const sprint = await this.repos.sprints.findById(actor.tenantId, sprintId);
    if (!sprint) throw notFound('Sprint not found');
    const { project } = await this.access.requireWritableProject(actor, sprint.project_id, 'sprint.start');

    return this.repos.transaction('sprint.start', async (tx) => {
      const current = await this.repos.sprints.findById(actor.tenantId, sprintId);
      if (!current) throw notFound('Sprint not found');
      if (current.state === 'active') return current;
      if (current.state === 'closed') throw validationFailed('A closed sprint cannot be restarted');

      if (!project.features.parallelSprints) {
        const active = await this.repos.sprints.findActive(actor.tenantId, sprint.project_id);
        if (active.length > 0) {
          throw conflict(
            `"${active[0]!.name}" is already active. Complete it first, or enable parallel sprints in project settings.`,
            { activeSprintId: active[0]!.id },
          );
        }
      }

      const updated = await this.repos.sprints.update(actor.tenantId, tx, sprintId, {
        state: 'active',
        start_date: current.start_date ?? tx.now,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'sprint',
        entityId: sprintId,
        action: 'started',
        changes: [{ field: 'state', from: current.state, to: 'active' }],
      });
      return updated;
    });
  }

  /**
   * Completing a sprint always asks where the incomplete issues go: a specific sprint,
   * or the backlog. Nothing is silently dropped.
   */
  async complete(actor: Actor, sprintId: string, moveIncompleteTo: string | null): Promise<{
    sprint: Sprint;
    movedIssueCount: number;
  }> {
    const sprint = await this.repos.sprints.findById(actor.tenantId, sprintId);
    if (!sprint) throw notFound('Sprint not found');
    await this.access.requireWritableProject(actor, sprint.project_id, 'sprint.complete');

    if (moveIncompleteTo) {
      const target = await this.repos.sprints.findById(actor.tenantId, moveIncompleteTo);
      if (!target || target.project_id !== sprint.project_id) {
        throw validationFailed('That destination sprint does not belong to this project');
      }
      if (target.state === 'closed') throw validationFailed('Incomplete issues cannot move into a closed sprint');
    }

    const statuses = await this.repos.statuses.listForProject(actor.tenantId, sprint.project_id);
    const doneIds = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.id));

    return this.repos.transaction('sprint.complete', async (tx) => {
      const issues = await this.repos.issues.listBySprint(actor.tenantId, sprintId);
      const incomplete = issues.filter((issue) => !doneIds.has(issue.status_id));

      for (const issue of incomplete) {
        await this.repos.issues.update(actor.tenantId, tx, issue.id, {
          sprint_id: moveIncompleteTo,
          updated_at: issue.updated_at,
        });
      }

      const updated = await this.repos.sprints.update(actor.tenantId, tx, sprintId, {
        state: 'closed',
        completed_at: tx.now,
        end_date: sprint.end_date ?? tx.now,
      });

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'sprint',
        entityId: sprintId,
        action: 'completed',
        changes: [
          { field: 'state', from: sprint.state, to: 'closed' },
          { field: 'incomplete_issues_moved', from: '', to: incomplete.length },
        ],
      });

      return { sprint: updated, movedIssueCount: incomplete.length };
    });
  }

  async delete(actor: Actor, sprintId: string): Promise<void> {
    const sprint = await this.repos.sprints.findById(actor.tenantId, sprintId);
    if (!sprint) return;
    await this.access.requireWritableProject(actor, sprint.project_id, 'sprint.manage');
    if (sprint.state === 'active') throw validationFailed('Complete the sprint before deleting it');

    await this.repos.transaction('sprint.delete', async (tx) => {
      for (const issue of await this.repos.issues.listBySprint(actor.tenantId, sprintId)) {
        await this.repos.issues.update(actor.tenantId, tx, issue.id, {
          sprint_id: null,
          updated_at: issue.updated_at,
        });
      }
      await this.repos.sprints.delete(actor.tenantId, tx, sprintId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'sprint',
        entityId: sprintId,
        action: 'deleted',
      });
    });
  }

  /** The backlog screen: every open sprint section, then the backlog itself. */
  async backlog(actor: Actor, projectId: string) {
    await this.access.require(actor, projectId, 'issue.view');
    const [sprints, issues, statuses] = await Promise.all([
      this.repos.sprints.listForProject(actor.tenantId, projectId),
      this.repos.issues.listForProject(actor.tenantId, projectId),
      this.repos.statuses.listForProject(actor.tenantId, projectId),
    ]);
    const doneIds = new Set(statuses.filter((s) => s.category === 'done').map((s) => s.id));
    const open = sprints.filter((s) => s.state !== 'closed');

    const sections = open.map((sprint) => {
      const sprintIssues = sortByRank(issues.filter((i) => i.sprint_id === sprint.id));
      return {
        sprint,
        issueIds: sprintIssues.map((i) => i.id),
        points: sumPoints(sprintIssues, doneIds),
      };
    });

    const backlogIssues = sortByRank(issues.filter((i) => !i.sprint_id && !doneIds.has(i.status_id)));
    return {
      sections,
      backlogIssueIds: backlogIssues.map((i) => i.id),
      backlogPoints: sumPoints(backlogIssues, doneIds),
    };
  }
}

function sumPoints(
  issues: readonly { story_points: number | null; status_id: string }[],
  doneIds: ReadonlySet<string>,
): { total: number; done: number } {
  let total = 0;
  let done = 0;
  for (const issue of issues) {
    const points = issue.story_points ?? 0;
    total += points;
    if (doneIds.has(issue.status_id)) done += points;
  }
  return { total, done };
}
