import { randomUUID } from 'node:crypto';
import {
  DEFAULT_FEATURES,
  type AuditEntry,
  type Comment,
  type Issue,
  type IssueLink,
  type IssueType,
  type Membership,
  type Notification,
  type Project,
  type ProjectFeatures,
  type Role,
  type SavedFilter,
  type Sprint,
  type Status,
  type Tenant,
  type Transition,
  type User,
  type UserWithSecret,
} from '@ttms/shared';
import type { Row } from '../../workbook/cache.js';
import type { WorkbookStore } from '../../workbook/store.js';
import { auditSheetNameForYear, isAuditSheetName, AUDIT_ROTATION_THRESHOLD } from '../../workbook/schema.js';
import {
  ConflictError,
  IntegrityError,
  NotFoundError,
  type AuditFilter,
  type AuditRepo,
  type CommentRepo,
  type IssueFilter,
  type IssueLinkRepo,
  type IssueRepo,
  type IssueTypeRepo,
  type MembershipRepo,
  type NotificationRepo,
  type Page,
  type ProjectRepo,
  type RepoTx,
  type Repositories,
  type RoleRepo,
  type SavedFilterRepo,
  type SprintRepo,
  type StatusRepo,
  type TenantRepo,
  type TransitionRepo,
  type UserRepo,
} from '../types.js';
import { cloneRow, decodeCursor, encodeCursor, ExcelRepoBase, toWorkbookTx } from './base.js';

/** Workbook-backed repositories. The SQL adapter mirrors these method for method. */

class ExcelTenantRepo extends ExcelRepoBase implements TenantRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Tenants', 'Tenant');
  }

  async list(): Promise<Tenant[]> {
    return this.table().rows.map((row) => cloneRow(row) as unknown as Tenant);
  }

  async findById(tenantId: string): Promise<Tenant | null> {
    const row = this.table().byId.get(tenantId);
    return row ? (cloneRow(row) as unknown as Tenant) : null;
  }

  async findBySlug(slug: string): Promise<Tenant | null> {
    const row = this.table().rows.find((r) => r.slug === slug);
    return row ? (cloneRow(row) as unknown as Tenant) : null;
  }

  async create(tx: RepoTx, tenant: Omit<Tenant, 'id' | 'created_at'> & { id?: string }): Promise<Tenant> {
    const existing = this.table().rows.find((r) => r.slug === tenant.slug);
    if (existing) throw new IntegrityError(`A tenant with slug "${tenant.slug}" already exists`);
    const row = toWorkbookTx(tx).insert('Tenants', {
      ...tenant,
      id: tenant.id ?? randomUUID(),
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as Tenant;
  }

  async update(tenantId: string, tx: RepoTx, patch: Partial<Tenant>): Promise<Tenant> {
    const row = this.table().byId.get(tenantId);
    if (!row) throw new NotFoundError('Tenant', tenantId);
    const { id: _id, ...safe } = patch;
    return cloneRow(toWorkbookTx(tx).update('Tenants', tenantId, safe)) as unknown as Tenant;
  }
}

function stripSecret(row: Row): User {
  const { password_hash: _hash, ...rest } = cloneRow(row);
  return rest as unknown as User;
}

class ExcelUserRepo extends ExcelRepoBase implements UserRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Users', 'User');
  }

  async list(tenantId: string): Promise<User[]> {
    return this.rowsForTenant(tenantId).map(stripSecret);
  }

  async findById(tenantId: string, id: string): Promise<User | null> {
    const row = this.rowById(tenantId, id);
    return row ? stripSecret(row) : null;
  }

  async findByEmail(tenantId: string, email: string): Promise<User | null> {
    const needle = email.trim().toLowerCase();
    const row = this.rowsForTenant(tenantId).find((r) => String(r.email).toLowerCase() === needle);
    return row ? stripSecret(row) : null;
  }

  /**
   * The same email in two tenants is legal — separate user rows, disambiguated at login.
   * This is the one read that deliberately crosses tenants, and it returns nothing but
   * what the login flow needs.
   */
  async findAllByEmailAcrossTenants(email: string): Promise<UserWithSecret[]> {
    const needle = email.trim().toLowerCase();
    return this.table()
      .rows.filter((r) => String(r.email).toLowerCase() === needle)
      .map((row) => cloneRow(row) as unknown as UserWithSecret);
  }

  async findWithSecret(tenantId: string, id: string): Promise<UserWithSecret | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as UserWithSecret) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    user: Omit<UserWithSecret, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<User> {
    const email = user.email.trim().toLowerCase();
    const duplicate = this.rowsForTenant(tenantId).some((r) => String(r.email).toLowerCase() === email);
    if (duplicate) throw new IntegrityError(`A user with email ${email} already exists in this organisation`);
    const row = this.insertRow(tx, {
      ...user,
      email,
      id: user.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return stripSecret(row);
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<UserWithSecret>): Promise<User> {
    if (patch.email) {
      const email = patch.email.trim().toLowerCase();
      const duplicate = this.rowsForTenant(tenantId).some(
        (r) => r.id !== id && String(r.email).toLowerCase() === email,
      );
      if (duplicate) throw new IntegrityError(`A user with email ${email} already exists in this organisation`);
      patch = { ...patch, email };
    }
    return stripSecret(this.updateRow(tenantId, tx, id, patch));
  }
}

class ExcelRoleRepo extends ExcelRepoBase implements RoleRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Roles', 'Role');
  }

  async list(tenantId: string): Promise<Role[]> {
    return this.rowsForTenant(tenantId).map((row) => cloneRow(row) as unknown as Role);
  }

  async findById(tenantId: string, id: string): Promise<Role | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Role) : null;
  }

  async findByKey(tenantId: string, key: string): Promise<Role | null> {
    const row = this.rowsForTenant(tenantId).find((r) => r.key === key);
    return row ? (cloneRow(row) as unknown as Role) : null;
  }

  async create(tenantId: string, tx: RepoTx, role: Omit<Role, 'id' | 'tenant_id'> & { id?: string }): Promise<Role> {
    if (this.rowsForTenant(tenantId).some((r) => r.key === role.key)) {
      throw new IntegrityError(`A role with key "${role.key}" already exists`);
    }
    const row = this.insertRow(tx, { ...role, id: role.id ?? randomUUID(), tenant_id: tenantId });
    return cloneRow(row) as unknown as Role;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Role>): Promise<Role> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Role;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelMembershipRepo extends ExcelRepoBase implements MembershipRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Memberships', 'Membership');
  }

  async list(tenantId: string): Promise<Membership[]> {
    return this.rowsForTenant(tenantId).map((row) => cloneRow(row) as unknown as Membership);
  }

  async listForUser(tenantId: string, userId: string): Promise<Membership[]> {
    return this.table()
      .where('user_id', userId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Membership);
  }

  async listForProject(tenantId: string, projectId: string): Promise<Membership[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Membership);
  }

  async findById(tenantId: string, id: string): Promise<Membership | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Membership) : null;
  }

  async countByRole(tenantId: string, roleId: string): Promise<number> {
    return this.rowsForTenant(tenantId).filter((row) => row.role_id === roleId).length;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    membership: Omit<Membership, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Membership> {
    const duplicate = this.rowsForTenant(tenantId).find(
      (row) => row.user_id === membership.user_id && (row.project_id ?? null) === (membership.project_id ?? null),
    );
    if (duplicate) {
      // A user has at most one role per scope; re-adding replaces the role.
      const updated = this.updateRow(tenantId, tx, String(duplicate.id), { role_id: membership.role_id });
      return cloneRow(updated) as unknown as Membership;
    }
    const row = this.insertRow(tx, {
      ...membership,
      id: membership.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as Membership;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Membership>): Promise<Membership> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Membership;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

function toProject(row: Row): Project {
  const cloned = cloneRow(row);
  const features = { ...DEFAULT_FEATURES, ...((cloned.features as Partial<ProjectFeatures>) ?? {}) };
  return { ...cloned, features } as unknown as Project;
}

class ExcelProjectRepo extends ExcelRepoBase implements ProjectRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Projects', 'Project');
  }

  async list(tenantId: string, options?: { includeArchived?: boolean }): Promise<Project[]> {
    return this.rowsForTenant(tenantId)
      .filter((row) => (options?.includeArchived ? true : row.archived !== true))
      .map(toProject)
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async findById(tenantId: string, id: string): Promise<Project | null> {
    const row = this.rowById(tenantId, id);
    return row ? toProject(row) : null;
  }

  /** Keys are unique per tenant only, so a lookup by key without a tenant is a bug. */
  async findByKey(tenantId: string, key: string): Promise<Project | null> {
    const needle = key.toUpperCase();
    const row = this.rowsForTenant(tenantId).find((r) => String(r.key).toUpperCase() === needle);
    return row ? toProject(row) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    project: Omit<Project, 'id' | 'tenant_id' | 'created_at' | 'issue_counter'> & { id?: string },
  ): Promise<Project> {
    const key = project.key.toUpperCase();
    if (this.rowsForTenant(tenantId).some((r) => String(r.key).toUpperCase() === key)) {
      throw new IntegrityError(`Project key "${key}" is already used in this organisation`);
    }
    const row = this.insertRow(tx, {
      ...project,
      key,
      id: project.id ?? randomUUID(),
      tenant_id: tenantId,
      issue_counter: 0,
      created_at: tx.now,
    });
    return toProject(row);
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Project>): Promise<Project> {
    if (patch.key) {
      const key = patch.key.toUpperCase();
      if (this.rowsForTenant(tenantId).some((r) => r.id !== id && String(r.key).toUpperCase() === key)) {
        throw new IntegrityError(`Project key "${key}" is already used in this organisation`);
      }
      patch = { ...patch, key };
    }
    return toProject(this.updateRow(tenantId, tx, id, patch));
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }

  /**
   * The counter is incremented inside the same unit of work that inserts the issue, so
   * 50 parallel creates produce 50 distinct sequential numbers. N is never a row count.
   */
  async nextIssueNumber(tenantId: string, tx: RepoTx, projectId: string): Promise<number> {
    const row = this.rowById(tenantId, projectId);
    if (!row) throw new NotFoundError('Project', projectId);
    const next = Number(row.issue_counter ?? 0) + 1;
    this.updateRow(tenantId, tx, projectId, { issue_counter: next });
    return next;
  }
}

class ExcelIssueTypeRepo extends ExcelRepoBase implements IssueTypeRepo {
  constructor(store: WorkbookStore) {
    super(store, 'IssueTypes', 'IssueType');
  }

  async listForProject(tenantId: string, projectId: string): Promise<IssueType[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as IssueType)
      .sort((a, b) => a.order_index - b.order_index);
  }

  async findById(tenantId: string, id: string): Promise<IssueType | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as IssueType) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    type: Omit<IssueType, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<IssueType> {
    const row = this.insertRow(tx, { ...type, id: type.id ?? randomUUID(), tenant_id: tenantId });
    return cloneRow(row) as unknown as IssueType;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<IssueType>): Promise<IssueType> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as IssueType;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelStatusRepo extends ExcelRepoBase implements StatusRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Statuses', 'Status');
  }

  async listForProject(tenantId: string, projectId: string): Promise<Status[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Status)
      .sort((a, b) => a.order_index - b.order_index);
  }

  async findById(tenantId: string, id: string): Promise<Status | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Status) : null;
  }

  async create(tenantId: string, tx: RepoTx, status: Omit<Status, 'id' | 'tenant_id'> & { id?: string }): Promise<Status> {
    const row = this.insertRow(tx, { ...status, id: status.id ?? randomUUID(), tenant_id: tenantId });
    return cloneRow(row) as unknown as Status;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Status>): Promise<Status> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Status;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelTransitionRepo extends ExcelRepoBase implements TransitionRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Transitions', 'Transition');
  }

  async listForProject(tenantId: string, projectId: string): Promise<Transition[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Transition);
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    transition: Omit<Transition, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<Transition> {
    const row = this.insertRow(tx, { ...transition, id: transition.id ?? randomUUID(), tenant_id: tenantId });
    return cloneRow(row) as unknown as Transition;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Transition>): Promise<Transition> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Transition;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

function matchesFilter(row: Row, filter: IssueFilter | undefined): boolean {
  if (!filter) return true;
  if (filter.projectIds && !filter.projectIds.includes(String(row.project_id))) return false;
  if (filter.statusIds && !filter.statusIds.includes(String(row.status_id))) return false;
  if (filter.sprintIds && !filter.sprintIds.includes((row.sprint_id as string | null) ?? null)) return false;
  if (filter.assigneeIds && !filter.assigneeIds.includes((row.assignee_id as string | null) ?? null)) return false;
  if (filter.epicId !== undefined && ((row.epic_id as string | null) ?? null) !== filter.epicId) return false;
  if (filter.parentId !== undefined && ((row.parent_id as string | null) ?? null) !== filter.parentId) return false;
  return true;
}

class ExcelIssueRepo extends ExcelRepoBase implements IssueRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Issues', 'Issue');
  }

  async listForProject(tenantId: string, projectId: string, filter?: IssueFilter): Promise<Issue[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId && matchesFilter(row, filter))
      .map((row) => cloneRow(row) as unknown as Issue);
  }

  async listForTenant(tenantId: string, filter?: IssueFilter): Promise<Issue[]> {
    return this.rowsForTenant(tenantId)
      .filter((row) => matchesFilter(row, filter))
      .map((row) => cloneRow(row) as unknown as Issue);
  }

  async listByIds(tenantId: string, ids: readonly string[]): Promise<Issue[]> {
    const out: Issue[] = [];
    for (const id of ids) {
      const row = this.rowById(tenantId, id);
      if (row) out.push(cloneRow(row) as unknown as Issue);
    }
    return out;
  }

  async listSubtasks(tenantId: string, parentId: string): Promise<Issue[]> {
    return this.table()
      .where('parent_id', parentId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Issue);
  }

  async listByEpic(tenantId: string, epicId: string): Promise<Issue[]> {
    return this.table()
      .where('epic_id', epicId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Issue);
  }

  async listBySprint(tenantId: string, sprintId: string): Promise<Issue[]> {
    return this.table()
      .where('sprint_id', sprintId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Issue);
  }

  async findById(tenantId: string, id: string): Promise<Issue | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Issue) : null;
  }

  async findByKey(tenantId: string, key: string): Promise<Issue | null> {
    const needle = key.toUpperCase();
    const direct = this.table()
      .where('key', needle)
      .find((row) => row.tenant_id === tenantId);
    if (direct) return cloneRow(direct) as unknown as Issue;
    // An issue moved between projects keeps its old key as an alias so links survive.
    const aliased = this.rowsForTenant(tenantId).find((row) =>
      (row.alias_keys as string[] | undefined)?.some((alias) => alias.toUpperCase() === needle),
    );
    return aliased ? (cloneRow(aliased) as unknown as Issue) : null;
  }

  async countForProject(tenantId: string, projectId: string): Promise<number> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId).length;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    issue: Omit<Issue, 'id' | 'tenant_id' | 'created_at' | 'updated_at'> & { id?: string },
  ): Promise<Issue> {
    const row = this.insertRow(tx, {
      ...issue,
      id: issue.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
      updated_at: tx.now,
    });
    return cloneRow(row) as unknown as Issue;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Issue>): Promise<Issue> {
    const updated = this.updateRow(tenantId, tx, id, {
      ...patch,
      updated_at: patch.updated_at ?? tx.now,
    });
    return cloneRow(updated) as unknown as Issue;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelIssueLinkRepo extends ExcelRepoBase implements IssueLinkRepo {
  constructor(store: WorkbookStore) {
    super(store, 'IssueLinks', 'IssueLink');
  }

  async listForIssue(tenantId: string, issueId: string): Promise<IssueLink[]> {
    const table = this.table();
    const rows = [...table.where('source_issue_id', issueId), ...table.where('target_issue_id', issueId)];
    const seen = new Set<string>();
    const out: IssueLink[] = [];
    for (const row of rows) {
      if (row.tenant_id !== tenantId || seen.has(String(row.id))) continue;
      seen.add(String(row.id));
      out.push(cloneRow(row) as unknown as IssueLink);
    }
    return out;
  }

  async findById(tenantId: string, id: string): Promise<IssueLink | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as IssueLink) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    link: Omit<IssueLink, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<IssueLink> {
    const duplicate = this.table()
      .where('source_issue_id', link.source_issue_id)
      .find(
        (row) =>
          row.tenant_id === tenantId &&
          row.target_issue_id === link.target_issue_id &&
          row.type === link.type,
      );
    if (duplicate) return cloneRow(duplicate) as unknown as IssueLink;
    const row = this.insertRow(tx, {
      ...link,
      id: link.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as IssueLink;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }

  async deleteForIssue(tenantId: string, tx: RepoTx, issueId: string): Promise<void> {
    const links = await this.listForIssue(tenantId, issueId);
    for (const link of links) this.removeRow(tenantId, tx, link.id);
  }
}

class ExcelSprintRepo extends ExcelRepoBase implements SprintRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Sprints', 'Sprint');
  }

  async listForProject(tenantId: string, projectId: string): Promise<Sprint[]> {
    return this.table()
      .where('project_id', projectId)
      .filter((row) => row.tenant_id === tenantId)
      .map((row) => cloneRow(row) as unknown as Sprint)
      .sort((a, b) => a.order_index - b.order_index);
  }

  async findById(tenantId: string, id: string): Promise<Sprint | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Sprint) : null;
  }

  async findActive(tenantId: string, projectId: string): Promise<Sprint[]> {
    return (await this.listForProject(tenantId, projectId)).filter((s) => s.state === 'active');
  }

  async create(tenantId: string, tx: RepoTx, sprint: Omit<Sprint, 'id' | 'tenant_id'> & { id?: string }): Promise<Sprint> {
    const row = this.insertRow(tx, { ...sprint, id: sprint.id ?? randomUUID(), tenant_id: tenantId });
    return cloneRow(row) as unknown as Sprint;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Sprint>): Promise<Sprint> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Sprint;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelCommentRepo extends ExcelRepoBase implements CommentRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Comments', 'Comment');
  }

  async listForIssue(
    tenantId: string,
    issueId: string,
    options?: { includeDeleted?: boolean },
  ): Promise<Comment[]> {
    return this.table()
      .where('issue_id', issueId)
      .filter((row) => row.tenant_id === tenantId && (options?.includeDeleted ? true : !row.deleted_at))
      .map((row) => cloneRow(row) as unknown as Comment)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async countForIssue(tenantId: string, issueId: string): Promise<number> {
    return this.table()
      .where('issue_id', issueId)
      .filter((row) => row.tenant_id === tenantId && !row.deleted_at).length;
  }

  async findById(tenantId: string, id: string): Promise<Comment | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as Comment) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    comment: Omit<Comment, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Comment> {
    const row = this.insertRow(tx, {
      ...comment,
      id: comment.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as Comment;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Comment>): Promise<Comment> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as Comment;
  }
}

class ExcelSavedFilterRepo extends ExcelRepoBase implements SavedFilterRepo {
  constructor(store: WorkbookStore) {
    super(store, 'SavedFilters', 'SavedFilter');
  }

  async listVisibleTo(tenantId: string, userId: string): Promise<SavedFilter[]> {
    return this.rowsForTenant(tenantId)
      .filter((row) => row.owner_id === userId || row.shared === true)
      .map((row) => cloneRow(row) as unknown as SavedFilter)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async findById(tenantId: string, id: string): Promise<SavedFilter | null> {
    const row = this.rowById(tenantId, id);
    return row ? (cloneRow(row) as unknown as SavedFilter) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    filter: Omit<SavedFilter, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<SavedFilter> {
    const row = this.insertRow(tx, {
      ...filter,
      id: filter.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as SavedFilter;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<SavedFilter>): Promise<SavedFilter> {
    return cloneRow(this.updateRow(tenantId, tx, id, patch)) as unknown as SavedFilter;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    this.removeRow(tenantId, tx, id);
  }
}

class ExcelNotificationRepo extends ExcelRepoBase implements NotificationRepo {
  constructor(store: WorkbookStore) {
    super(store, 'Notifications', 'Notification');
  }

  async listForUser(
    tenantId: string,
    userId: string,
    options?: { unreadOnly?: boolean; limit?: number },
  ): Promise<Notification[]> {
    const rows = this.table()
      .where('user_id', userId)
      .filter((row) => row.tenant_id === tenantId && (options?.unreadOnly ? !row.read_at : true))
      .map((row) => cloneRow(row) as unknown as Notification)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return options?.limit ? rows.slice(0, options.limit) : rows;
  }

  async unreadCount(tenantId: string, userId: string): Promise<number> {
    return this.table()
      .where('user_id', userId)
      .filter((row) => row.tenant_id === tenantId && !row.read_at).length;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    notification: Omit<Notification, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Notification> {
    const row = this.insertRow(tx, {
      ...notification,
      id: notification.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return cloneRow(row) as unknown as Notification;
  }

  async markRead(tenantId: string, tx: RepoTx, userId: string, ids: string[] | 'all'): Promise<number> {
    const targets = this.table()
      .where('user_id', userId)
      .filter(
        (row) => row.tenant_id === tenantId && !row.read_at && (ids === 'all' || ids.includes(String(row.id))),
      );
    for (const row of targets) this.updateRow(tenantId, tx, String(row.id), { read_at: tx.now });
    return targets.length;
  }
}

/**
 * The audit log rotates into yearly sheets past the rotation threshold, so no single
 * sheet grows past what the file format handles comfortably.
 */
class ExcelAuditRepo implements AuditRepo {
  constructor(private readonly store: WorkbookStore) {}

  private sheetNames(): string[] {
    return this.store.cache.tableNames().filter(isAuditSheetName).sort();
  }

  private allRows(tenantId: string): Row[] {
    const out: Row[] = [];
    for (const sheet of this.sheetNames()) {
      for (const row of this.store.table(sheet).where('tenant_id', tenantId)) out.push(row);
    }
    return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }

  async query(
    tenantId: string,
    filter: AuditFilter,
    cursor: string | null,
    limit: number,
  ): Promise<Page<AuditEntry>> {
    const filtered = this.allRows(tenantId).filter((row) => {
      if (filter.entity && row.entity !== filter.entity) return false;
      if (filter.entityId && row.entity_id !== filter.entityId) return false;
      if (filter.actorId && row.actor_id !== filter.actorId) return false;
      if (filter.field && row.field !== filter.field) return false;
      if (filter.from && String(row.at) < filter.from) return false;
      if (filter.to && String(row.at) > filter.to) return false;
      return true;
    });
    const offset = decodeCursor(cursor);
    const page = filtered.slice(offset, offset + limit);
    return {
      items: page.map((row) => cloneRow(row) as unknown as AuditEntry),
      nextCursor: offset + limit < filtered.length ? encodeCursor(offset + limit) : null,
      total: filtered.length,
    };
  }

  async listForEntity(tenantId: string, entity: string, entityId: string): Promise<AuditEntry[]> {
    return this.allRows(tenantId)
      .filter((row) => row.entity === entity && row.entity_id === entityId)
      .map((row) => cloneRow(row) as unknown as AuditEntry)
      .sort((a, b) => a.at.localeCompare(b.at));
  }

  async append(
    tenantId: string,
    tx: RepoTx,
    entry: Omit<AuditEntry, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<AuditEntry> {
    const at = entry.at ?? tx.now;
    const sheet = this.targetSheet(at);
    const row = toWorkbookTx(tx).insert(sheet, {
      ...entry,
      at,
      id: entry.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return cloneRow(row) as unknown as AuditEntry;
  }

  private targetSheet(at: string): string {
    const base = this.store.table('AuditLog');
    if (base.size < AUDIT_ROTATION_THRESHOLD) return 'AuditLog';
    const year = new Date(at).getUTCFullYear();
    return auditSheetNameForYear(Number.isFinite(year) ? year : new Date().getUTCFullYear());
  }
}

export class ExcelRepositories implements Repositories {
  readonly kind = 'excel' as const;
  readonly tenants: TenantRepo;
  readonly users: UserRepo;
  readonly roles: RoleRepo;
  readonly memberships: MembershipRepo;
  readonly projects: ProjectRepo;
  readonly issueTypes: IssueTypeRepo;
  readonly statuses: StatusRepo;
  readonly transitions: TransitionRepo;
  readonly issues: IssueRepo;
  readonly issueLinks: IssueLinkRepo;
  readonly sprints: SprintRepo;
  readonly comments: CommentRepo;
  readonly savedFilters: SavedFilterRepo;
  readonly notifications: NotificationRepo;
  readonly audit: AuditRepo;

  constructor(private readonly store: WorkbookStore) {
    this.tenants = new ExcelTenantRepo(store);
    this.users = new ExcelUserRepo(store);
    this.roles = new ExcelRoleRepo(store);
    this.memberships = new ExcelMembershipRepo(store);
    this.projects = new ExcelProjectRepo(store);
    this.issueTypes = new ExcelIssueTypeRepo(store);
    this.statuses = new ExcelStatusRepo(store);
    this.transitions = new ExcelTransitionRepo(store);
    this.issues = new ExcelIssueRepo(store);
    this.issueLinks = new ExcelIssueLinkRepo(store);
    this.sprints = new ExcelSprintRepo(store);
    this.comments = new ExcelCommentRepo(store);
    this.savedFilters = new ExcelSavedFilterRepo(store);
    this.notifications = new ExcelNotificationRepo(store);
    this.audit = new ExcelAuditRepo(store);
  }

  /** Every mutation goes through the single write queue. */
  transaction<T>(label: string, job: (tx: RepoTx) => Promise<T> | T): Promise<T> {
    return this.store.mutate(label, (workbookTx) =>
      job({ now: workbookTx.now, handle: workbookTx }),
    );
  }
}

export { ConflictError, NotFoundError, IntegrityError };
