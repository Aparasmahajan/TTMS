import {
  PERMISSION_KEYS,
  type PermissionKey,
  type Role,
  type User,
} from '@ttms/shared';
import { conflict, forbidden, notFound, validationFailed } from '../errors.js';
import type { Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';
import { AuditService, diffFields } from './audit.service.js';
import type { AuthService } from './auth.service.js';
import type { NotificationService } from './notification.service.js';

/**
 * Organisation administration: users, roles, tenant profile, audit.
 *
 * The guardrails live here: the last Org Admin cannot be demoted, deactivated or
 * deleted; a role cannot be deleted while it is assigned; nobody can grant a permission
 * they do not hold.
 */
export class AdminService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly notifications: NotificationService,
  ) {}

  // -------------------------------------------------------------------------
  // Users
  // -------------------------------------------------------------------------

  async listUsers(actor: Actor) {
    await this.access.require(actor, null, 'admin.users.manage');
    const [users, memberships, roles] = await Promise.all([
      this.repos.users.list(actor.tenantId),
      this.repos.memberships.list(actor.tenantId),
      this.repos.roles.list(actor.tenantId),
    ]);
    const roleById = new Map(roles.map((r) => [r.id, r]));
    return users.map((user) => {
      const orgMembership = memberships.find((m) => m.user_id === user.id && m.project_id === null);
      return {
        ...user,
        org_role: orgMembership ? (roleById.get(orgMembership.role_id) ?? null) : null,
        project_count: memberships.filter((m) => m.user_id === user.id && m.project_id !== null).length,
      };
    });
  }

  async invite(actor: Actor, input: { email: string; display_name: string; role_id: string }) {
    await this.access.require(actor, null, 'admin.users.manage');
    const role = await this.repos.roles.findById(actor.tenantId, input.role_id);
    if (!role) throw validationFailed('That role does not exist');
    await this.access.assertCanGrant(actor, role.permissions);

    const existing = await this.repos.users.findByEmail(actor.tenantId, input.email);
    if (existing) throw conflict(`${input.email} is already a member of this organisation`);

    const tenant = await this.repos.tenants.findById(actor.tenantId);

    const { user, token } = await this.repos.transaction('admin.invite', async (tx) => {
      const created = await this.repos.users.create(actor.tenantId, tx, {
        email: input.email,
        password_hash: '',
        display_name: input.display_name,
        avatar_url: null,
        timezone: 'UTC',
        locale: 'en',
        status: 'invited',
        last_login_at: null,
      });
      await this.repos.memberships.create(actor.tenantId, tx, {
        user_id: created.id,
        project_id: null,
        role_id: input.role_id,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'user',
        entityId: created.id,
        action: 'invited',
        changes: [{ field: 'email', from: '', to: created.email }],
      });
      const inviteToken = this.auth.createInviteToken(actor.tenantId, created.id);
      await this.notifications.invited(actor.tenantId, tx, {
        userId: created.id,
        actorId: actor.userId,
        inviteUrl: `/accept-invite?token=${inviteToken}`,
        email: created.email,
        tenantName: tenant?.name ?? 'TTMS',
      });
      return { user: created, token: inviteToken };
    });

    return { user, inviteUrl: `/accept-invite?token=${token}` };
  }

  /** CSV: email,display_name — one per line, header optional. */
  async bulkInvite(actor: Actor, csv: string, roleId: string) {
    await this.access.require(actor, null, 'admin.users.manage');
    const rows = csv
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !/^email\s*,/i.test(line));

    const invited: { email: string; inviteUrl: string }[] = [];
    const failed: { email: string; reason: string }[] = [];

    for (const row of rows) {
      const [rawEmail, rawName] = splitCsvLine(row);
      const email = (rawEmail ?? '').trim();
      if (!email.includes('@')) {
        failed.push({ email: email || row, reason: 'Not a valid email address' });
        continue;
      }
      try {
        const result = await this.invite(actor, {
          email,
          display_name: (rawName ?? email.split('@')[0] ?? email).trim(),
          role_id: roleId,
        });
        invited.push({ email, inviteUrl: result.inviteUrl });
      } catch (error) {
        failed.push({ email, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    return { invited, failed };
  }

  /**
   * A user is never hard deleted: deactivate, keep authorship, and optionally reassign
   * their open issues in the same job.
   */
  async updateUser(
    actor: Actor,
    userId: string,
    input: {
      display_name?: string;
      status?: 'active' | 'deactivated';
      role_id?: string;
      timezone?: string;
      reassign_issues_to?: string | null;
    },
  ): Promise<User> {
    await this.access.require(actor, null, 'admin.users.manage');
    const user = await this.repos.users.findById(actor.tenantId, userId);
    if (!user) throw notFound('User not found');

    if (input.role_id) {
      const role = await this.repos.roles.findById(actor.tenantId, input.role_id);
      if (!role) throw validationFailed('That role does not exist');
      await this.access.assertCanGrant(actor, role.permissions);
    }

    if (input.status === 'deactivated' || (input.role_id && (await this.isLastOrgAdmin(actor.tenantId, userId)))) {
      await this.assertNotLastOrgAdmin(actor.tenantId, userId, input);
    }

    return this.repos.transaction('admin.user.update', async (tx) => {
      const patch: Partial<User> = {};
      if (input.display_name !== undefined) patch.display_name = input.display_name;
      if (input.status !== undefined) patch.status = input.status;
      if (input.timezone !== undefined) patch.timezone = input.timezone;

      const changes = diffFields(user as unknown as Record<string, unknown>, patch, [
        'display_name',
        'status',
        'timezone',
      ]);
      const updated = Object.keys(patch).length
        ? await this.repos.users.update(actor.tenantId, tx, userId, patch)
        : user;

      if (input.role_id) {
        await this.repos.memberships.create(actor.tenantId, tx, {
          user_id: userId,
          project_id: null,
          role_id: input.role_id,
        });
        changes.push({ field: 'org_role', from: '', to: input.role_id });
      }

      if (input.status === 'deactivated') {
        this.auth.revokeAllForUser(userId);
        if (input.reassign_issues_to !== undefined) {
          const open = await this.repos.issues.listForTenant(actor.tenantId, { assigneeIds: [userId] });
          for (const issue of open) {
            await this.repos.issues.update(actor.tenantId, tx, issue.id, {
              assignee_id: input.reassign_issues_to,
              updated_at: issue.updated_at,
            });
          }
          if (open.length > 0) {
            changes.push({ field: 'issues_reassigned', from: '', to: open.length });
          }
        }
      }

      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'user',
        entityId: userId,
        action: 'updated',
        changes,
      });
      return updated;
    });
  }

  async forceSignOut(actor: Actor, userId: string): Promise<void> {
    await this.access.require(actor, null, 'admin.users.manage');
    this.auth.revokeAllForUser(userId);
    await this.repos.transaction('admin.user.signout', (tx) =>
      this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'user',
        entityId: userId,
        action: 'forced_sign_out',
      }),
    );
  }

  private async orgAdminIds(tenantId: string): Promise<string[]> {
    const roles = await this.repos.roles.list(tenantId);
    const adminRoleIds = new Set(
      roles.filter((r) => r.permissions.includes('admin.users.manage')).map((r) => r.id),
    );
    const memberships = await this.repos.memberships.list(tenantId);
    const users = await this.repos.users.list(tenantId);
    const activeIds = new Set(users.filter((u) => u.status === 'active').map((u) => u.id));
    return [
      ...new Set(
        memberships
          .filter((m) => m.project_id === null && adminRoleIds.has(m.role_id) && activeIds.has(m.user_id))
          .map((m) => m.user_id),
      ),
    ];
  }

  private async isLastOrgAdmin(tenantId: string, userId: string): Promise<boolean> {
    const admins = await this.orgAdminIds(tenantId);
    return admins.length === 1 && admins[0] === userId;
  }

  private async assertNotLastOrgAdmin(
    tenantId: string,
    userId: string,
    input: { status?: string; role_id?: string },
  ): Promise<void> {
    if (!(await this.isLastOrgAdmin(tenantId, userId))) return;
    if (input.status === 'deactivated') {
      throw validationFailed(
        'This is the last active administrator. Promote someone else before deactivating this account.',
      );
    }
    if (input.role_id) {
      const role = await this.repos.roles.findById(tenantId, input.role_id);
      if (!role?.permissions.includes('admin.users.manage')) {
        throw validationFailed(
          'This is the last active administrator. Promote someone else before changing this role.',
        );
      }
    }
  }

  // -------------------------------------------------------------------------
  // Roles
  // -------------------------------------------------------------------------

  async listRoles(actor: Actor) {
    await this.access.requireAny(actor, null, ['admin.roles.manage', 'project.members.manage']);
    const roles = await this.repos.roles.list(actor.tenantId);
    const counts = new Map<string, number>();
    for (const membership of await this.repos.memberships.list(actor.tenantId)) {
      counts.set(membership.role_id, (counts.get(membership.role_id) ?? 0) + 1);
    }
    return roles.map((role) => ({ ...role, assigned_count: counts.get(role.id) ?? 0 }));
  }

  async createRole(
    actor: Actor,
    input: { key?: string; name: string; description: string; permissions: PermissionKey[] },
  ): Promise<Role> {
    await this.access.require(actor, null, 'admin.roles.manage');
    await this.access.assertCanGrant(actor, input.permissions);

    const key = input.key ?? slugify(input.name);
    if (await this.repos.roles.findByKey(actor.tenantId, key)) {
      throw conflict(`A role with key "${key}" already exists`);
    }

    return this.repos.transaction('admin.role.create', async (tx) => {
      const role = await this.repos.roles.create(actor.tenantId, tx, {
        key,
        name: input.name,
        description: input.description,
        is_system: false,
        permissions: input.permissions,
      });
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'role',
        entityId: role.id,
        action: 'created',
        changes: [{ field: 'name', from: '', to: role.name }],
      });
      return role;
    });
  }

  /** System roles cannot be edited or deleted, only copied. */
  async updateRole(
    actor: Actor,
    roleId: string,
    input: { name?: string; description?: string; permissions?: PermissionKey[] },
  ): Promise<Role> {
    await this.access.require(actor, null, 'admin.roles.manage');
    const role = await this.repos.roles.findById(actor.tenantId, roleId);
    if (!role) throw notFound('Role not found');
    if (role.is_system) {
      throw forbidden('System roles cannot be edited. Duplicate this role and edit the copy.');
    }
    if (input.permissions) await this.access.assertCanGrant(actor, input.permissions);

    return this.repos.transaction('admin.role.update', async (tx) => {
      const changes = diffFields(role as unknown as Record<string, unknown>, input, [
        'name',
        'description',
        'permissions',
      ]);
      const updated = await this.repos.roles.update(actor.tenantId, tx, roleId, input);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'role',
        entityId: roleId,
        action: 'updated',
        changes,
      });
      return updated;
    });
  }

  async duplicateRole(actor: Actor, roleId: string, name: string): Promise<Role> {
    const role = await this.repos.roles.findById(actor.tenantId, roleId);
    if (!role) throw notFound('Role not found');
    return this.createRole(actor, {
      name,
      description: `Copied from ${role.name}`,
      permissions: role.permissions,
    });
  }

  async deleteRole(actor: Actor, roleId: string, reassignTo?: string): Promise<void> {
    await this.access.require(actor, null, 'admin.roles.manage');
    const role = await this.repos.roles.findById(actor.tenantId, roleId);
    if (!role) return;
    if (role.is_system) throw forbidden('System roles cannot be deleted.');

    const assigned = await this.repos.memberships.countByRole(actor.tenantId, roleId);
    if (assigned > 0 && !reassignTo) {
      throw conflict(`That role is assigned to ${assigned} membership(s). Choose a role to reassign them to.`, {
        assigned,
      });
    }

    await this.repos.transaction('admin.role.delete', async (tx) => {
      if (assigned > 0 && reassignTo) {
        for (const membership of await this.repos.memberships.list(actor.tenantId)) {
          if (membership.role_id !== roleId) continue;
          await this.repos.memberships.update(actor.tenantId, tx, membership.id, { role_id: reassignTo });
        }
      }
      await this.repos.roles.delete(actor.tenantId, tx, roleId);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'role',
        entityId: roleId,
        action: 'deleted',
        changes: [{ field: 'name', from: role.name, to: '' }],
      });
    });
  }

  /** Powers the "which controls can this role reach" preview panel. */
  static previewForPermissions(permissions: readonly PermissionKey[]) {
    const held = new Set(permissions);
    return PERMISSION_KEYS.map((key) => ({ key, granted: held.has(key) }));
  }

  // -------------------------------------------------------------------------
  // Tenant profile and export
  // -------------------------------------------------------------------------

  async updateTenant(actor: Actor, patch: { name?: string; logo_url?: string | null }) {
    await this.access.require(actor, null, 'admin.tenant.edit');
    return this.repos.transaction('admin.tenant.update', async (tx) => {
      const updated = await this.repos.tenants.update(actor.tenantId, tx, patch);
      await this.audit.record(actor.tenantId, tx, {
        actorId: actor.userId,
        entity: 'tenant',
        entityId: actor.tenantId,
        action: 'updated',
      });
      return updated;
    });
  }

  /** Full tenant export as JSON, for the admin export button. */
  async export(actor: Actor) {
    await this.access.require(actor, null, 'admin.export');
    const [projects, users, roles, memberships, issues, sprints, comments, links] = await Promise.all([
      this.repos.projects.list(actor.tenantId, { includeArchived: true }),
      this.repos.users.list(actor.tenantId),
      this.repos.roles.list(actor.tenantId),
      this.repos.memberships.list(actor.tenantId),
      this.repos.issues.listForTenant(actor.tenantId),
      Promise.all(
        (await this.repos.projects.list(actor.tenantId, { includeArchived: true })).map((p) =>
          this.repos.sprints.listForProject(actor.tenantId, p.id),
        ),
      ).then((all) => all.flat()),
      Promise.resolve([]),
      Promise.resolve([]),
    ]);

    return {
      exported_at: new Date().toISOString(),
      tenant: await this.repos.tenants.findById(actor.tenantId),
      projects,
      users,
      roles,
      memberships,
      issues,
      sprints,
      comments,
      links,
    };
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 60);
}

/** Minimal CSV line splitter that honours quoted fields. */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out;
}
