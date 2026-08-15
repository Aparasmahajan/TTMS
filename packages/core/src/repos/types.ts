import type {
  AuditEntry,
  Comment,
  Issue,
  IssueLink,
  IssueType,
  Membership,
  Notification,
  Project,
  Role,
  SavedFilter,
  Sprint,
  Status,
  Tenant,
  Transition,
  User,
  UserWithSecret,
} from '@ttms/shared';

/**
 * Repository interfaces. Every method takes an explicit tenantId as its first argument,
 * and every implementation filters by it and asserts that each returned row belongs to
 * the requested tenant. There are two implementations: ExcelRepo and SqlRepo.
 *
 * No spreadsheet concept — sheet name, row index, cell address, A1 range — appears in
 * this file or anywhere above it. That discipline is what lets the whole layer be
 * re-implemented in Java later.
 */

/** An opaque handle to the surrounding unit of work. Mutations require one. */
export interface RepoTx {
  readonly now: string;
  readonly handle: unknown;
}

export class TenantIsolationError extends Error {
  constructor(entity: string, id: string, expected: string, actual: string) {
    super(`Tenant isolation violation reading ${entity} ${id}: expected ${expected}, found ${actual}`);
    this.name = 'TenantIsolationError';
  }
}

export class NotFoundError extends Error {
  constructor(readonly entity: string, readonly id: string) {
    super(`${entity} not found: ${id}`);
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends Error {
  constructor(message: string, readonly current?: unknown) {
    super(message);
    this.name = 'ConflictError';
  }
}

export class IntegrityError extends Error {
  constructor(message: string, readonly details?: unknown) {
    super(message);
    this.name = 'IntegrityError';
  }
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}

export interface TenantRepo {
  list(): Promise<Tenant[]>;
  findById(tenantId: string): Promise<Tenant | null>;
  findBySlug(slug: string): Promise<Tenant | null>;
  create(tx: RepoTx, tenant: Omit<Tenant, 'id' | 'created_at'> & { id?: string }): Promise<Tenant>;
  update(tenantId: string, tx: RepoTx, patch: Partial<Tenant>): Promise<Tenant>;
}

export interface UserRepo {
  list(tenantId: string): Promise<User[]>;
  findById(tenantId: string, id: string): Promise<User | null>;
  findByEmail(tenantId: string, email: string): Promise<User | null>;
  /** Login only: the same email may legally exist in several tenants as separate rows. */
  findAllByEmailAcrossTenants(email: string): Promise<UserWithSecret[]>;
  findWithSecret(tenantId: string, id: string): Promise<UserWithSecret | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    user: Omit<UserWithSecret, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<User>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<UserWithSecret>): Promise<User>;
}

export interface RoleRepo {
  list(tenantId: string): Promise<Role[]>;
  findById(tenantId: string, id: string): Promise<Role | null>;
  findByKey(tenantId: string, key: string): Promise<Role | null>;
  create(tenantId: string, tx: RepoTx, role: Omit<Role, 'id' | 'tenant_id'> & { id?: string }): Promise<Role>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Role>): Promise<Role>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface MembershipRepo {
  list(tenantId: string): Promise<Membership[]>;
  listForUser(tenantId: string, userId: string): Promise<Membership[]>;
  listForProject(tenantId: string, projectId: string): Promise<Membership[]>;
  findById(tenantId: string, id: string): Promise<Membership | null>;
  countByRole(tenantId: string, roleId: string): Promise<number>;
  create(
    tenantId: string,
    tx: RepoTx,
    membership: Omit<Membership, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Membership>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Membership>): Promise<Membership>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface ProjectRepo {
  list(tenantId: string, options?: { includeArchived?: boolean }): Promise<Project[]>;
  findById(tenantId: string, id: string): Promise<Project | null>;
  findByKey(tenantId: string, key: string): Promise<Project | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    project: Omit<Project, 'id' | 'tenant_id' | 'created_at' | 'issue_counter'> & { id?: string },
  ): Promise<Project>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Project>): Promise<Project>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
  /**
   * Reserves the next issue number. Must be called inside the same unit of work that
   * inserts the issue, and must never be derived from a row count.
   */
  nextIssueNumber(tenantId: string, tx: RepoTx, projectId: string): Promise<number>;
}

export interface IssueTypeRepo {
  listForProject(tenantId: string, projectId: string): Promise<IssueType[]>;
  findById(tenantId: string, id: string): Promise<IssueType | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    type: Omit<IssueType, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<IssueType>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<IssueType>): Promise<IssueType>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface StatusRepo {
  listForProject(tenantId: string, projectId: string): Promise<Status[]>;
  findById(tenantId: string, id: string): Promise<Status | null>;
  create(tenantId: string, tx: RepoTx, status: Omit<Status, 'id' | 'tenant_id'> & { id?: string }): Promise<Status>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Status>): Promise<Status>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface TransitionRepo {
  listForProject(tenantId: string, projectId: string): Promise<Transition[]>;
  create(
    tenantId: string,
    tx: RepoTx,
    transition: Omit<Transition, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<Transition>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Transition>): Promise<Transition>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface IssueFilter {
  projectIds?: string[];
  statusIds?: string[];
  sprintIds?: (string | null)[];
  assigneeIds?: (string | null)[];
  epicId?: string | null;
  parentId?: string | null;
  includeDone?: boolean;
}

export interface IssueRepo {
  listForProject(tenantId: string, projectId: string, filter?: IssueFilter): Promise<Issue[]>;
  listForTenant(tenantId: string, filter?: IssueFilter): Promise<Issue[]>;
  listByIds(tenantId: string, ids: readonly string[]): Promise<Issue[]>;
  listSubtasks(tenantId: string, parentId: string): Promise<Issue[]>;
  listByEpic(tenantId: string, epicId: string): Promise<Issue[]>;
  listBySprint(tenantId: string, sprintId: string): Promise<Issue[]>;
  findById(tenantId: string, id: string): Promise<Issue | null>;
  /** Resolves current keys and alias keys left behind by a move. */
  findByKey(tenantId: string, key: string): Promise<Issue | null>;
  countForProject(tenantId: string, projectId: string): Promise<number>;
  create(
    tenantId: string,
    tx: RepoTx,
    issue: Omit<Issue, 'id' | 'tenant_id' | 'created_at' | 'updated_at'> & { id?: string },
  ): Promise<Issue>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Issue>): Promise<Issue>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface IssueLinkRepo {
  listForIssue(tenantId: string, issueId: string): Promise<IssueLink[]>;
  findById(tenantId: string, id: string): Promise<IssueLink | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    link: Omit<IssueLink, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<IssueLink>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
  deleteForIssue(tenantId: string, tx: RepoTx, issueId: string): Promise<void>;
}

export interface SprintRepo {
  listForProject(tenantId: string, projectId: string): Promise<Sprint[]>;
  findById(tenantId: string, id: string): Promise<Sprint | null>;
  findActive(tenantId: string, projectId: string): Promise<Sprint[]>;
  create(
    tenantId: string,
    tx: RepoTx,
    sprint: Omit<Sprint, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<Sprint>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Sprint>): Promise<Sprint>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface CommentRepo {
  listForIssue(tenantId: string, issueId: string, options?: { includeDeleted?: boolean }): Promise<Comment[]>;
  countForIssue(tenantId: string, issueId: string): Promise<number>;
  findById(tenantId: string, id: string): Promise<Comment | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    comment: Omit<Comment, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Comment>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Comment>): Promise<Comment>;
}

export interface SavedFilterRepo {
  listVisibleTo(tenantId: string, userId: string): Promise<SavedFilter[]>;
  findById(tenantId: string, id: string): Promise<SavedFilter | null>;
  create(
    tenantId: string,
    tx: RepoTx,
    filter: Omit<SavedFilter, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<SavedFilter>;
  update(tenantId: string, tx: RepoTx, id: string, patch: Partial<SavedFilter>): Promise<SavedFilter>;
  delete(tenantId: string, tx: RepoTx, id: string): Promise<void>;
}

export interface NotificationRepo {
  listForUser(tenantId: string, userId: string, options?: { unreadOnly?: boolean; limit?: number }): Promise<Notification[]>;
  unreadCount(tenantId: string, userId: string): Promise<number>;
  create(
    tenantId: string,
    tx: RepoTx,
    notification: Omit<Notification, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Notification>;
  markRead(tenantId: string, tx: RepoTx, userId: string, ids: string[] | 'all'): Promise<number>;
}

export interface AuditFilter {
  entity?: string;
  entityId?: string;
  actorId?: string;
  field?: string;
  from?: string;
  to?: string;
}

export interface AuditRepo {
  query(tenantId: string, filter: AuditFilter, cursor: string | null, limit: number): Promise<Page<AuditEntry>>;
  listForEntity(tenantId: string, entity: string, entityId: string): Promise<AuditEntry[]>;
  append(tenantId: string, tx: RepoTx, entry: Omit<AuditEntry, 'id' | 'tenant_id'> & { id?: string }): Promise<AuditEntry>;
}

export interface Repositories {
  readonly kind: 'excel' | 'sql';
  tenants: TenantRepo;
  users: UserRepo;
  roles: RoleRepo;
  memberships: MembershipRepo;
  projects: ProjectRepo;
  issueTypes: IssueTypeRepo;
  statuses: StatusRepo;
  transitions: TransitionRepo;
  issues: IssueRepo;
  issueLinks: IssueLinkRepo;
  sprints: SprintRepo;
  comments: CommentRepo;
  savedFilters: SavedFilterRepo;
  notifications: NotificationRepo;
  audit: AuditRepo;
  /** Runs `job` as one serialised unit of work; the change is durable when it resolves. */
  transaction<T>(label: string, job: (tx: RepoTx) => Promise<T> | T): Promise<T>;
}
