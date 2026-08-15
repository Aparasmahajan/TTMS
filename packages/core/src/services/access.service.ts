import {
  hasPermission,
  permissionDeniedReason,
  resolveEffectiveAccess,
  type EffectiveAccess,
  type PermissionKey,
  type ResolvedGrant,
} from '@ttms/shared';
import { forbidden, notFound } from '../errors.js';
import type { Repositories } from '../repos/types.js';

/**
 * Effective access resolution.
 *
 * A user's permissions for a project are the union of their org-wide membership role and
 * their project-specific membership role, if any. Enforcement lives here and in the
 * services that call it; the client uses the identical helper only to disable controls.
 */

export interface Actor {
  tenantId: string;
  userId: string;
  email: string;
  displayName: string;
}

export class AccessService {
  constructor(private readonly repos: Repositories) {}

  private async grants(tenantId: string, userId: string): Promise<ResolvedGrant[]> {
    const memberships = await this.repos.memberships.listForUser(tenantId, userId);
    const roles = await this.repos.roles.list(tenantId);
    const roleById = new Map(roles.map((role) => [role.id, role]));

    const grants: ResolvedGrant[] = [];
    for (const membership of memberships) {
      const role = roleById.get(membership.role_id);
      // A role deleted while a membership still references it grants nothing rather
      // than crashing the session.
      if (!role) continue;
      grants.push({
        projectId: membership.project_id ?? null,
        permissions: role.permissions,
        roleKey: role.key,
      });
    }
    return grants;
  }

  /** Permissions for one project (null = org-wide only). */
  async accessFor(tenantId: string, userId: string, projectId: string | null): Promise<EffectiveAccess> {
    return resolveEffectiveAccess(await this.grants(tenantId, userId), projectId);
  }

  /** Everything /me needs: org-wide access plus one entry per readable project. */
  async accessSummary(tenantId: string, userId: string): Promise<{
    org: EffectiveAccess;
    projects: { projectId: string; projectKey: string; access: EffectiveAccess }[];
  }> {
    const grants = await this.grants(tenantId, userId);
    const org = resolveEffectiveAccess(grants, null);
    const projects = await this.repos.projects.list(tenantId, { includeArchived: true });

    const out: { projectId: string; projectKey: string; access: EffectiveAccess }[] = [];
    for (const project of projects) {
      const access = resolveEffectiveAccess(grants, project.id);
      if (!access.permissions.has('project.view')) continue;
      out.push({ projectId: project.id, projectKey: project.key, access });
    }
    return { org, projects: out };
  }

  /** Throws unless the actor holds `permission` in `projectId`. */
  async require(
    actor: Actor,
    projectId: string | null,
    permission: PermissionKey,
  ): Promise<EffectiveAccess> {
    const access = await this.accessFor(actor.tenantId, actor.userId, projectId);
    if (!hasPermission(access, permission)) {
      let projectKey: string | undefined;
      if (projectId) {
        const project = await this.repos.projects.findById(actor.tenantId, projectId);
        projectKey = project?.key;
      }
      throw forbidden(permissionDeniedReason(permission, projectKey), { permission, projectId });
    }
    return access;
  }

  /** Throws unless the actor holds at least one of `permissions`. */
  async requireAny(
    actor: Actor,
    projectId: string | null,
    permissions: readonly PermissionKey[],
  ): Promise<EffectiveAccess> {
    const access = await this.accessFor(actor.tenantId, actor.userId, projectId);
    if (!permissions.some((permission) => hasPermission(access, permission))) {
      throw forbidden(
        `Requires one of: ${permissions.join(', ')}`,
        { permissions, projectId },
      );
    }
    return access;
  }

  /** An archived project is readable by direct link but never writable. */
  async requireWritableProject(actor: Actor, projectId: string, permission: PermissionKey) {
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    if (!project) throw notFound(`Project ${projectId} not found`);
    const access = await this.require(actor, projectId, permission);
    if (project.archived) {
      throw forbidden(`${project.key} is archived and is read-only. Restore it to make changes.`);
    }
    return { project, access };
  }

  /**
   * Editing an issue needs issue.edit.any, or issue.edit.own when the actor reported it.
   */
  async requireIssueEdit(actor: Actor, projectId: string, reporterId: string): Promise<EffectiveAccess> {
    const access = await this.accessFor(actor.tenantId, actor.userId, projectId);
    if (hasPermission(access, 'issue.edit.any')) return access;
    if (hasPermission(access, 'issue.edit.own') && reporterId === actor.userId) return access;
    const project = await this.repos.projects.findById(actor.tenantId, projectId);
    throw forbidden(permissionDeniedReason('issue.edit.any', project?.key), {
      permission: 'issue.edit.any',
      projectId,
    });
  }

  /** Nobody can grant a permission they do not hold. */
  async assertCanGrant(actor: Actor, permissions: readonly string[]): Promise<void> {
    const access = await this.accessFor(actor.tenantId, actor.userId, null);
    const missing = permissions.filter((key) => !access.permissions.has(key as PermissionKey));
    if (missing.length > 0) {
      throw forbidden(
        `You cannot grant permissions you do not hold: ${missing.join(', ')}`,
        { missing },
      );
    }
  }
}
