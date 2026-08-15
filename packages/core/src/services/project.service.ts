import {
  ANY_STATUS,
  DEFAULT_FEATURES,
  DEFAULT_STATUS_TEMPLATE,
  type CreateProjectRequest,
  type Project,
  type PutWorkflowRequest,
  type Status,
  type Transition,
  type UpdateProjectRequest,
} from '@ttms/shared';
import { conflict, notFound, validationFailed } from '../errors.js';
import type { RepoTx, Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';
import { AuditService, diffFields } from './audit.service.js';

const PROJECT_AUDITED = [
  'name',
  'key',
  'description',
  'lead_user_id',
  'features',
  'default_assignee',
  'archived',
] as const;

export class ProjectService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async listVisible(actor: Actor, includeArchived = false): Promise<Project[]> {
    const summary = await this.access.accessSummary(actor.tenantId, actor.userId);
    const visible = new Set(summary.projects.map((p) => p.projectId));
    const projects = await this.repos.projects.list(actor.tenantId, { includeArchived: true });
    return projects.filter((p) => visible.has(p.id) && (includeArchived || !p.archived));
  }

  async get(actor: Actor, projectId: string): Promise<Project> {
    await this.access.require(actor, projectId, 'project.view');
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!project) throw notFound('Project not found');
    return project;
  }

  async getByKey(actor: Actor, key: string): Promise<Project> {
    const project = await this.repos.projects.findByKey(actor.tenantId, key);
    if (!project) throw notFound(`Project ${key} not found`);
    await this.access.require(actor, project.id, 'project.view');
    return project;
  }

  /**
   * A new project gets the default workflow, the default issue types, and its lead as a
   * project-scoped Project Lead so the creator can actually configure it.
   */
  async create(actor: Actor, input: CreateProjectRequest): Promise<Project> {
    await this.access.require(actor, null, 'project.create');

    const existing = await this.repos.projects.findByKey(actor.tenantId, input.key);
    if (existing) throw conflict(`Project key ${input.key} is already used in this organisation`);

    return this.repos.transaction('project.create', async (tx) => {
      const project = await this.repos.projects.create(actor.tenantId, tx, {
        key: input.key,
        name: input.name,
        description: input.description,
        lead_user_id: input.lead_user_id ?? actor.userId,
        features: { ...DEFAULT_FEATURES, ...(input.features ?? {}) },
        default_assignee: input.default_assignee,
        archived: false,
      });

      await this.seedWorkflow(actor.tenantId, tx, project.id);
      await this.seedIssueTypes(actor.tenantId, tx, project.id);

      const leadRole = await this.repos.roles.findByKey(actor.tenantId, 'project_lead');
      if (leadRole && project.lead_user_id) {
        await this.repos.memberships.create(actor.tenantId, tx, {
          user_id: project.lead_user_id,
          project_id: project.id,
          role_id: leadRole.id,
        });
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: project.id,
        action: 'created',
        changes: [{ field: 'key', from: '', to: project.key }],
      });
      return project;
    });
  }

  async seedWorkflow(tenantId: string, tx: RepoTx, projectId: string): Promise<Status[]> {
    const statuses: Status[] = [];
    for (const [index, template] of DEFAULT_STATUS_TEMPLATE.entries()) {
      statuses.push(
        await this.repos.statuses.create(tenantId, tx, {
          project_id: projectId,
          name: template.name,
          category: template.category,
          order_index: index,
          wip_limit: null,
        }),
      );
    }
    // Forward and backward between neighbours, plus a global reopen from anywhere.
    for (let i = 0; i < statuses.length; i++) {
      for (let j = 0; j < statuses.length; j++) {
        if (i === j) continue;
        const from = statuses[i]!;
        const to = statuses[j]!;
        await this.repos.transitions.create(tenantId, tx, {
          project_id: projectId,
          from_status_id: from.id,
          to_status_id: to.id,
          name: to.name,
          allowed_role_keys: [],
          required_fields: [],
          auto_assign_to_actor: false,
        });
      }
    }
    return statuses;
  }

  async seedIssueTypes(tenantId: string, tx: RepoTx, projectId: string) {
    const templates = [
      { name: 'Task', icon_key: 'square', color_key: 'steel', is_subtask: false, is_epic: false },
      { name: 'Defect', icon_key: 'triangle', color_key: 'alert', is_subtask: false, is_epic: false },
      { name: 'Story', icon_key: 'circle', color_key: 'positive', is_subtask: false, is_epic: false },
      { name: 'Epic', icon_key: 'diamond', color_key: 'accent', is_subtask: false, is_epic: true },
      { name: 'Sub-task', icon_key: 'bar', color_key: 'neutral', is_subtask: true, is_epic: false },
    ];
    const created = [];
    for (const [index, template] of templates.entries()) {
      created.push(
        await this.repos.issueTypes.create(tenantId, tx, {
          project_id: projectId,
          ...template,
          order_index: index,
        }),
      );
    }
    return created;
  }

  /**
   * Renaming the key rewrites every issue key in the project inside one queued job, so a
   * reader never sees half the issues renamed.
   */
  async update(actor: Actor, projectId: string, input: UpdateProjectRequest): Promise<Project> {
    const current = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!current) throw notFound('Project not found');

    if (input.archived !== undefined && input.archived !== current.archived) {
      await this.access.require(actor, projectId, 'project.archive');
    }
    await this.access.require(actor, projectId, 'project.edit');

    if (input.lead_user_id === null && current.lead_user_id) {
      throw validationFailed('A project must have a lead. Choose a replacement before removing this one.');
    }
    if (input.lead_user_id) {
      const lead = await this.repos.users.findById(actor.tenantId, input.lead_user_id);
      if (!lead) throw validationFailed('That user does not exist in this organisation');
    }

    // A partial feature flag object merges onto the current one; it never replaces it,
    // so turning agile off cannot silently reset the other switches.
    const { features, ...rest } = input;
    const patch: Partial<Project> = { ...rest };
    if (features) patch.features = { ...current.features, ...features };

    return this.repos.transaction('project.update', async (tx) => {
      const changes = diffFields(current as unknown as Record<string, unknown>, patch, PROJECT_AUDITED);
      const updated = await this.repos.projects.update(actor.tenantId, tx, projectId, patch);

      if (input.key && input.key.toUpperCase() !== current.key) {
        const issues = await this.repos.issues.listForProject(actor.tenantId, projectId);
        for (const issue of issues) {
          const suffix = issue.key.slice(current.key.length + 1);
          await this.repos.issues.update(actor.tenantId, tx, issue.id, {
            key: `${updated.key}-${suffix}`,
            alias_keys: [...issue.alias_keys, issue.key],
            updated_at: issue.updated_at,
          });
        }
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'updated',
        changes,
      });
      return updated;
    });
  }

  async delete(actor: Actor, projectId: string): Promise<void> {
    await this.access.require(actor, projectId, 'project.delete');
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!project) return;

    await this.repos.transaction('project.delete', async (tx) => {
      for (const issue of await this.repos.issues.listForProject(actor.tenantId, projectId)) {
        await this.repos.issueLinks.deleteForIssue(actor.tenantId, tx, issue.id);
        await this.repos.issues.delete(actor.tenantId, tx, issue.id);
      }
      for (const sprint of await this.repos.sprints.listForProject(actor.tenantId, projectId)) {
        await this.repos.sprints.delete(actor.tenantId, tx, sprint.id);
      }
      for (const transition of await this.repos.transitions.listForProject(actor.tenantId, projectId)) {
        await this.repos.transitions.delete(actor.tenantId, tx, transition.id);
      }
      for (const status of await this.repos.statuses.listForProject(actor.tenantId, projectId)) {
        await this.repos.statuses.delete(actor.tenantId, tx, status.id);
      }
      for (const type of await this.repos.issueTypes.listForProject(actor.tenantId, projectId)) {
        await this.repos.issueTypes.delete(actor.tenantId, tx, type.id);
      }
      for (const membership of await this.repos.memberships.listForProject(actor.tenantId, projectId)) {
        await this.repos.memberships.delete(actor.tenantId, tx, membership.id);
      }
      await this.repos.projects.delete(actor.tenantId, tx, projectId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'deleted',
        changes: [{ field: 'key', from: project.key, to: '' }],
      });
    });
  }

  // -------------------------------------------------------------------------
  // Workflow
  // -------------------------------------------------------------------------

  async getWorkflow(actor: Actor, projectId: string) {
    await this.access.require(actor, projectId, 'project.view');
    const [statuses, transitions] = await Promise.all([
      this.repos.statuses.listForProject(actor.tenantId, projectId),
      this.repos.transitions.listForProject(actor.tenantId, projectId),
    ]);
    return { statuses, transitions };
  }

  /**
   * Replaces the workflow wholesale. A status that still holds issues cannot vanish:
   * the caller must supply a remap first.
   */
  async putWorkflow(actor: Actor, projectId: string, input: PutWorkflowRequest) {
    await this.access.requireWritableProject(actor, projectId, 'workflow.edit');
    const existing = await this.repos.statuses.listForProject(actor.tenantId, projectId);
    const keptIds = new Set(input.statuses.map((s) => s.id).filter(Boolean) as string[]);
    const removed = existing.filter((s) => !keptIds.has(s.id));

    if (input.statuses.length === 0) throw validationFailed('A project needs at least one status');

    for (const status of removed) {
      const holders = await this.repos.issues.listForProject(actor.tenantId, projectId, {
        statusIds: [status.id],
      });
      if (holders.length === 0) continue;
      const remapTo = input.statusRemap?.[status.id];
      if (!remapTo || !keptIds.has(remapTo)) {
        throw conflict(
          `"${status.name}" still holds ${holders.length} issue(s). Choose a status to move them to first.`,
          { statusId: status.id, issueCount: holders.length },
        );
      }
    }

    return this.repos.transaction('project.workflow', async (tx) => {
      const idMap = new Map<string, string>();
      const finalStatuses: Status[] = [];

      for (const input_ of input.statuses) {
        if (input_.id && existing.some((s) => s.id === input_.id)) {
          finalStatuses.push(
            await this.repos.statuses.update(actor.tenantId, tx, input_.id, {
              name: input_.name,
              category: input_.category,
              order_index: input_.order_index,
              wip_limit: input_.wip_limit,
            }),
          );
          idMap.set(input_.id, input_.id);
        } else {
          const created = await this.repos.statuses.create(actor.tenantId, tx, {
            project_id: projectId,
            name: input_.name,
            category: input_.category,
            order_index: input_.order_index,
            wip_limit: input_.wip_limit,
          });
          finalStatuses.push(created);
          if (input_.id) idMap.set(input_.id, created.id);
        }
      }

      for (const status of removed) {
        const remapTo = input.statusRemap?.[status.id];
        if (remapTo) {
          for (const issue of await this.repos.issues.listForProject(actor.tenantId, projectId, {
            statusIds: [status.id],
          })) {
            await this.repos.issues.update(actor.tenantId, tx, issue.id, {
              status_id: idMap.get(remapTo) ?? remapTo,
            });
          }
        }
        await this.repos.statuses.delete(actor.tenantId, tx, status.id);
      }

      for (const transition of await this.repos.transitions.listForProject(actor.tenantId, projectId)) {
        await this.repos.transitions.delete(actor.tenantId, tx, transition.id);
      }

      const validIds = new Set(finalStatuses.map((s) => s.id));
      const transitions: Transition[] = [];
      for (const input_ of input.transitions) {
        const from =
          input_.from_status_id === ANY_STATUS
            ? ANY_STATUS
            : (idMap.get(input_.from_status_id) ?? input_.from_status_id);
        const to = idMap.get(input_.to_status_id) ?? input_.to_status_id;
        if (from !== ANY_STATUS && !validIds.has(from)) continue;
        if (!validIds.has(to)) continue;
        transitions.push(
          await this.repos.transitions.create(actor.tenantId, tx, {
            project_id: projectId,
            from_status_id: from,
            to_status_id: to,
            name: input_.name,
            allowed_role_keys: input_.allowed_role_keys,
            required_fields: input_.required_fields,
            auto_assign_to_actor: input_.auto_assign_to_actor,
          }),
        );
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'workflow_updated',
        changes: [
          { field: 'statuses', from: existing.length, to: finalStatuses.length },
          { field: 'transitions', from: '', to: transitions.length },
        ],
      });

      return { statuses: finalStatuses, transitions };
    });
  }

  // -------------------------------------------------------------------------
  // Issue types
  // -------------------------------------------------------------------------

  async listIssueTypes(actor: Actor, projectId: string) {
    await this.access.require(actor, projectId, 'project.view');
    return this.repos.issueTypes.listForProject(actor.tenantId, projectId);
  }

  async deleteIssueType(actor: Actor, projectId: string, typeId: string, remapTo?: string): Promise<void> {
    await this.access.requireWritableProject(actor, projectId, 'issuetype.manage');
    const inUse = (await this.repos.issues.listForProject(actor.tenantId, projectId)).filter(
      (i) => i.type_id === typeId,
    );
    if (inUse.length > 0 && !remapTo) {
      throw conflict(`That type is used by ${inUse.length} issue(s). Choose a replacement type first.`, {
        issueCount: inUse.length,
      });
    }
    await this.repos.transaction('project.issuetype.delete', async (tx) => {
      for (const issue of inUse) {
        await this.repos.issues.update(actor.tenantId, tx, issue.id, { type_id: remapTo! });
      }
      await this.repos.issueTypes.delete(actor.tenantId, tx, typeId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'issue_type_deleted',
      });
    });
  }

  // -------------------------------------------------------------------------
  // Members
  // -------------------------------------------------------------------------

  async listMembers(actor: Actor, projectId: string) {
    await this.access.require(actor, projectId, 'project.view');
    const memberships = await this.repos.memberships.listForProject(actor.tenantId, projectId);
    const users = await this.repos.users.list(actor.tenantId);
    const roles = await this.repos.roles.list(actor.tenantId);
    const userById = new Map(users.map((u) => [u.id, u]));
    const roleById = new Map(roles.map((r) => [r.id, r]));
    return memberships
      .map((m) => ({
        membership_id: m.id,
        user: userById.get(m.user_id) ?? null,
        role: roleById.get(m.role_id) ?? null,
      }))
      .filter((m) => m.user !== null);
  }

  async addMember(actor: Actor, projectId: string, userId: string, roleId: string) {
    await this.access.requireWritableProject(actor, projectId, 'project.members.manage');
    const role = await this.repos.roles.findById(actor.tenantId, roleId);
    if (!role) throw validationFailed('That role does not exist');
    await this.access.assertCanGrant(actor, role.permissions);

    const user = await this.repos.users.findById(actor.tenantId, userId);
    if (!user) throw validationFailed('That user does not exist in this organisation');

    return this.repos.transaction('project.member.add', async (tx) => {
      const membership = await this.repos.memberships.create(actor.tenantId, tx, {
        user_id: userId,
        project_id: projectId,
        role_id: roleId,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'member_added',
        changes: [{ field: 'member', from: '', to: `${user.display_name} as ${role.name}` }],
      });
      return membership;
    });
  }

  async removeMember(actor: Actor, projectId: string, membershipId: string): Promise<void> {
    await this.access.requireWritableProject(actor, projectId, 'project.members.manage');
    const membership = await this.repos.memberships.findById(actor.tenantId, membershipId);
    if (!membership || membership.project_id !== projectId) return;

    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (project?.lead_user_id === membership.user_id) {
      throw validationFailed('That user leads this project. Assign a new lead before removing them.');
    }

    await this.repos.transaction('project.member.remove', async (tx) => {
      await this.repos.memberships.delete(actor.tenantId, tx, membershipId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'project',
        entityId: projectId,
        action: 'member_removed',
      });
    });
  }
}

export { AuditService };
