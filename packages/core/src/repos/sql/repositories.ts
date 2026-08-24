import { AsyncLocalStorage } from 'node:async_hooks';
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
import { logger } from '../../logger.js';
import { decodeCursor, encodeCursor } from '../cursor.js';
import {
  ConflictError,
  IntegrityError,
  NotFoundError,
  TenantIsolationError,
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
import { decodeRow, encodeValue, quote, TABLES, type SqlTableDef } from './tables.js';

/**
 * The PostgreSQL adapter (phase two).
 *
 * It mirrors packages/core/src/repos/excel/repositories.ts method for method, and the
 * conformance suite in packages/core/src/__tests__/conformance.test.ts runs the same
 * assertions over both — which is what §15's "the repository suite passes identically on
 * Excel and Postgres" actually means.
 *
 * Three things about it are deliberate:
 *
 * 1. **It talks to a `SqlClient`, not to `pg`.** The runtime supplies a pg-backed one
 *    (./pg-client.ts); the conformance suite supplies an in-process one. Nothing here
 *    imports a database driver, so phase one still carries no hard dependency on one.
 *
 * 2. **Uniqueness is checked with a SELECT, not left to the constraint.** The workbook
 *    has no constraints, so the Excel adapter checks by reading. Doing the same here
 *    means both adapters raise the *same* IntegrityError with the same message, rather
 *    than one raising IntegrityError and the other a driver error. The constraints in
 *    ./schema.sql are still there as the backstop, and a violation that reaches them is
 *    translated below rather than escaping as a `pg` error.
 *
 * 3. **Reads inside a transaction use that transaction's connection.** The Excel adapter
 *    reads the live cache, so a read inside a unit of work sees the writes made earlier
 *    in the same unit of work. Reads take no `tx` argument, so the active connection is
 *    carried in an AsyncLocalStorage rather than threaded through every signature.
 *
 * The DDL these statements target is ./schema.sql, mirrored by the Flyway migrations in
 * /services/api-java.
 */

export interface SqlClient {
  query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<{ rows: T[] }>;
  /** Runs `job` inside a single BEGIN/COMMIT. */
  transaction<T>(job: (client: SqlClient) => Promise<T>): Promise<T>;
}

export class SqlAdapterNotWiredError extends Error {
  constructor(method: string) {
    super(
      `SqlRepositories.${method} is not wired to a client in this build. ` +
        'Set DATABASE_URL (and install `pg`) to run with REPO_ADAPTER=sql, or run with REPO_ADAPTER=excel.',
    );
    this.name = 'SqlAdapterNotWiredError';
  }
}

/** Postgres error codes worth naming. */
const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const NOT_NULL_VIOLATION = '23502';

/**
 * A driver error is a storage concept. Above the repository layer only the four errors
 * in ../types.ts exist, so anything the database raises is translated here or rethrown.
 */
function translate(error: unknown): never {
  const code = (error as { code?: string } | null)?.code;
  const detail = (error as { detail?: string; message?: string } | null)?.detail;
  const message = detail ?? (error as { message?: string } | null)?.message ?? String(error);
  switch (code) {
    case UNIQUE_VIOLATION:
      throw new IntegrityError(message);
    case FOREIGN_KEY_VIOLATION:
      throw new IntegrityError(message);
    case CHECK_VIOLATION:
      throw new IntegrityError(message);
    case NOT_NULL_VIOLATION:
      throw new IntegrityError(message);
    default:
      throw error;
  }
}

/**
 * Which connection a call should use: the one its transaction opened, the one an
 * enclosing transaction opened, or the pool.
 */
class SqlContext {
  readonly scope = new AsyncLocalStorage<SqlClient>();

  constructor(private readonly base: SqlClient | undefined) {}

  client(method: string, tx?: RepoTx): SqlClient {
    const fromTx = tx?.handle as SqlClient | undefined;
    if (fromTx && typeof fromTx.query === 'function') return fromTx;
    const ambient = this.scope.getStore();
    if (ambient) return ambient;
    if (!this.base) throw new SqlAdapterNotWiredError(method);
    return this.base;
  }

  get wired(): boolean {
    return this.base !== undefined;
  }
}

type Row = Record<string, unknown>;

/** Collects bind parameters while a WHERE clause is being assembled. */
class Params {
  readonly values: unknown[] = [];

  bind(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

abstract class SqlRepoBase {
  constructor(
    protected readonly ctx: SqlContext,
    protected readonly def: SqlTableDef,
  ) {}

  protected get table(): string {
    return quote(this.def.table);
  }

  protected async rows(method: string, text: string, params: readonly unknown[] = [], tx?: RepoTx): Promise<Row[]> {
    try {
      const result = await this.ctx.client(method, tx).query<Row>(text, params);
      return result.rows.map((row) => decodeRow(this.def, row));
    } catch (error) {
      translate(error);
    }
  }

  protected async row(method: string, text: string, params: readonly unknown[] = [], tx?: RepoTx): Promise<Row | null> {
    const rows = await this.rows(method, text, params, tx);
    return rows[0] ?? null;
  }

  protected async count(method: string, where: string, params: readonly unknown[]): Promise<number> {
    try {
      const result = await this.ctx
        .client(method)
        .query<{ n: number | string }>(`SELECT count(*)::int AS n FROM ${this.table} WHERE ${where}`, params);
      return Number(result.rows[0]?.n ?? 0);
    } catch (error) {
      translate(error);
    }
  }

  /**
   * Tenant isolation, as in the Excel base: filter by tenant_id, then assert that every
   * returned row really carries it. A mismatch throws and is logged as a security event.
   */
  protected assertTenant(row: Row, tenantId: string): Row {
    const actual = row.tenant_id as string | undefined;
    if (actual !== tenantId) {
      logger.security(
        { entity: this.def.entity, id: row.id, expected: tenantId, actual },
        'Cross-tenant row escaped a repository filter',
      );
      throw new TenantIsolationError(this.def.entity, String(row.id), tenantId, String(actual));
    }
    return row;
  }

  protected async rowsForTenant(method: string, tenantId: string, suffix = ''): Promise<Row[]> {
    const rows = await this.rows(method, `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 ${suffix}`, [
      tenantId,
    ]);
    return rows.map((row) => this.assertTenant(row, tenantId));
  }

  protected async rowById(method: string, tenantId: string, id: string): Promise<Row | null> {
    const found = await this.row(method, `SELECT * FROM ${this.table} WHERE ${quote('id')} = $1`, [id]);
    if (!found) return null;
    if (found.tenant_id !== tenantId) {
      logger.security(
        { entity: this.def.entity, id, expected: tenantId, actual: found.tenant_id },
        'Cross-tenant lookup by id refused',
      );
      return null;
    }
    return found;
  }

  protected async insertRow(method: string, tx: RepoTx, values: Record<string, unknown>): Promise<Row> {
    const entries = Object.entries(values).filter(
      ([column, value]) => column in this.def.columns && value !== undefined,
    );
    const columns = entries.map(([column]) => quote(column)).join(', ');
    const placeholders = entries.map((_, index) => `$${index + 1}`).join(', ');
    const params = entries.map(([column, value]) => encodeValue(this.def.columns[column]!, value));
    const row = await this.row(
      method,
      `INSERT INTO ${this.table} (${columns}) VALUES (${placeholders}) RETURNING *`,
      params,
      tx,
    );
    if (!row) throw new ConflictError(`Insert into ${this.def.table} returned no row`);
    return row;
  }

  protected async updateRow(
    method: string,
    tenantId: string,
    tx: RepoTx,
    id: string,
    patch: Record<string, unknown>,
  ): Promise<Row> {
    // tenant_id is never patchable, as in the Excel base.
    const entries = Object.entries(patch).filter(
      ([column, value]) => column !== 'tenant_id' && column in this.def.columns && value !== undefined,
    );
    if (entries.length === 0) {
      const current = await this.rowById(method, tenantId, id);
      if (!current) throw new TenantIsolationError(this.def.entity, id, tenantId, 'missing');
      return current;
    }
    const params = new Params();
    const assignments = entries
      .map(([column, value]) => `${quote(column)} = ${params.bind(encodeValue(this.def.columns[column]!, value))}`)
      .join(', ');
    const row = await this.row(
      method,
      `UPDATE ${this.table} SET ${assignments} WHERE ${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('id')} = ${params.bind(id)} RETURNING *`,
      params.values,
      tx,
    );
    if (!row) throw new TenantIsolationError(this.def.entity, id, tenantId, 'missing');
    return row;
  }

  protected async removeRow(method: string, tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.rows(
      method,
      `DELETE FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('id')} = $2`,
      [tenantId, id],
      tx,
    );
  }
}

class SqlTenantRepo extends SqlRepoBase implements TenantRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.tenants);
  }

  async list(): Promise<Tenant[]> {
    return (await this.rows('tenants.list', `SELECT * FROM ${this.table}`)) as unknown as Tenant[];
  }

  async findById(tenantId: string): Promise<Tenant | null> {
    return (await this.row('tenants.findById', `SELECT * FROM ${this.table} WHERE ${quote('id')} = $1`, [
      tenantId,
    ])) as unknown as Tenant | null;
  }

  async findBySlug(slug: string): Promise<Tenant | null> {
    return (await this.row('tenants.findBySlug', `SELECT * FROM ${this.table} WHERE ${quote('slug')} = $1`, [
      slug,
    ])) as unknown as Tenant | null;
  }

  async create(tx: RepoTx, tenant: Omit<Tenant, 'id' | 'created_at'> & { id?: string }): Promise<Tenant> {
    const existing = await this.findBySlug(tenant.slug);
    if (existing) throw new IntegrityError(`A tenant with slug "${tenant.slug}" already exists`);
    const row = await this.insertRow('tenants.create', tx, {
      ...tenant,
      id: tenant.id ?? randomUUID(),
      created_at: tx.now,
    });
    return row as unknown as Tenant;
  }

  async update(tenantId: string, tx: RepoTx, patch: Partial<Tenant>): Promise<Tenant> {
    const existing = await this.findById(tenantId);
    if (!existing) throw new NotFoundError('Tenant', tenantId);
    const { id: _id, ...safe } = patch;
    const entries = Object.entries(safe).filter(([column, value]) => column in this.def.columns && value !== undefined);
    if (entries.length === 0) return existing;
    const params = new Params();
    const assignments = entries
      .map(([column, value]) => `${quote(column)} = ${params.bind(encodeValue(this.def.columns[column]!, value))}`)
      .join(', ');
    const row = await this.row(
      'tenants.update',
      `UPDATE ${this.table} SET ${assignments} WHERE ${quote('id')} = ${params.bind(tenantId)} RETURNING *`,
      params.values,
      tx,
    );
    if (!row) throw new NotFoundError('Tenant', tenantId);
    return row as unknown as Tenant;
  }
}

function stripSecret(row: Row): User {
  const { password_hash: _hash, ...rest } = row;
  return rest as unknown as User;
}

class SqlUserRepo extends SqlRepoBase implements UserRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.users);
  }

  async list(tenantId: string): Promise<User[]> {
    return (await this.rowsForTenant('users.list', tenantId)).map(stripSecret);
  }

  async findById(tenantId: string, id: string): Promise<User | null> {
    const row = await this.rowById('users.findById', tenantId, id);
    return row ? stripSecret(row) : null;
  }

  async findByEmail(tenantId: string, email: string): Promise<User | null> {
    const row = await this.row(
      'users.findByEmail',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND lower(${quote('email')}) = $2`,
      [tenantId, email.trim().toLowerCase()],
    );
    return row ? stripSecret(this.assertTenant(row, tenantId)) : null;
  }

  /**
   * The same email in two tenants is legal — separate user rows, disambiguated at login.
   * This is the one read that deliberately crosses tenants, and it returns nothing but
   * what the login flow needs.
   */
  async findAllByEmailAcrossTenants(email: string): Promise<UserWithSecret[]> {
    return (await this.rows(
      'users.findAllByEmailAcrossTenants',
      `SELECT * FROM ${this.table} WHERE lower(${quote('email')}) = $1`,
      [email.trim().toLowerCase()],
    )) as unknown as UserWithSecret[];
  }

  async findWithSecret(tenantId: string, id: string): Promise<UserWithSecret | null> {
    return (await this.rowById('users.findWithSecret', tenantId, id)) as unknown as UserWithSecret | null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    user: Omit<UserWithSecret, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<User> {
    const email = user.email.trim().toLowerCase();
    if (await this.findByEmail(tenantId, email)) {
      throw new IntegrityError(`A user with email ${email} already exists in this organisation`);
    }
    const row = await this.insertRow('users.create', tx, {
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
      const duplicate = await this.findByEmail(tenantId, email);
      if (duplicate && duplicate.id !== id) {
        throw new IntegrityError(`A user with email ${email} already exists in this organisation`);
      }
      patch = { ...patch, email };
    }
    return stripSecret(await this.updateRow('users.update', tenantId, tx, id, patch));
  }
}

class SqlRoleRepo extends SqlRepoBase implements RoleRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.roles);
  }

  async list(tenantId: string): Promise<Role[]> {
    return (await this.rowsForTenant('roles.list', tenantId)) as unknown as Role[];
  }

  async findById(tenantId: string, id: string): Promise<Role | null> {
    return (await this.rowById('roles.findById', tenantId, id)) as unknown as Role | null;
  }

  async findByKey(tenantId: string, key: string): Promise<Role | null> {
    const row = await this.row(
      'roles.findByKey',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('key')} = $2`,
      [tenantId, key],
    );
    return row ? (this.assertTenant(row, tenantId) as unknown as Role) : null;
  }

  async create(tenantId: string, tx: RepoTx, role: Omit<Role, 'id' | 'tenant_id'> & { id?: string }): Promise<Role> {
    if (await this.findByKey(tenantId, role.key)) {
      throw new IntegrityError(`A role with key "${role.key}" already exists`);
    }
    const row = await this.insertRow('roles.create', tx, {
      ...role,
      id: role.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as Role;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Role>): Promise<Role> {
    return (await this.updateRow('roles.update', tenantId, tx, id, patch)) as unknown as Role;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('roles.delete', tenantId, tx, id);
  }
}

class SqlMembershipRepo extends SqlRepoBase implements MembershipRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.memberships);
  }

  async list(tenantId: string): Promise<Membership[]> {
    return (await this.rowsForTenant('memberships.list', tenantId)) as unknown as Membership[];
  }

  async listForUser(tenantId: string, userId: string): Promise<Membership[]> {
    const rows = await this.rows(
      'memberships.listForUser',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('user_id')} = $2`,
      [tenantId, userId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Membership[];
  }

  async listForProject(tenantId: string, projectId: string): Promise<Membership[]> {
    const rows = await this.rows(
      'memberships.listForProject',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2`,
      [tenantId, projectId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Membership[];
  }

  async findById(tenantId: string, id: string): Promise<Membership | null> {
    return (await this.rowById('memberships.findById', tenantId, id)) as unknown as Membership | null;
  }

  async countByRole(tenantId: string, roleId: string): Promise<number> {
    return this.count('memberships.countByRole', `${quote('tenant_id')} = $1 AND ${quote('role_id')} = $2`, [
      tenantId,
      roleId,
    ]);
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    membership: Omit<Membership, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Membership> {
    const projectId = membership.project_id ?? null;
    const scope = projectId === null ? `${quote('project_id')} IS NULL` : `${quote('project_id')} = $3`;
    const params: unknown[] = [tenantId, membership.user_id];
    if (projectId !== null) params.push(projectId);
    const duplicate = await this.row(
      'memberships.create',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('user_id')} = $2 AND ${scope}`,
      params,
    );
    if (duplicate) {
      // A user has at most one role per scope; re-adding replaces the role.
      const updated = await this.updateRow('memberships.create', tenantId, tx, String(duplicate.id), {
        role_id: membership.role_id,
      });
      return updated as unknown as Membership;
    }
    const row = await this.insertRow('memberships.create', tx, {
      ...membership,
      project_id: projectId,
      id: membership.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return row as unknown as Membership;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Membership>): Promise<Membership> {
    return (await this.updateRow('memberships.update', tenantId, tx, id, patch)) as unknown as Membership;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('memberships.delete', tenantId, tx, id);
  }
}

function toProject(row: Row): Project {
  const features = { ...DEFAULT_FEATURES, ...((row.features as Partial<ProjectFeatures> | null) ?? {}) };
  return { ...row, features } as unknown as Project;
}

class SqlProjectRepo extends SqlRepoBase implements ProjectRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.projects);
  }

  async list(tenantId: string, options?: { includeArchived?: boolean }): Promise<Project[]> {
    const suffix = options?.includeArchived ? '' : `AND ${quote('archived')} IS NOT TRUE`;
    // Sorted in JS, not by the database: the Excel adapter uses localeCompare, and a
    // Postgres collation would order punctuation and case differently.
    return (await this.rowsForTenant('projects.list', tenantId, suffix))
      .map(toProject)
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async findById(tenantId: string, id: string): Promise<Project | null> {
    const row = await this.rowById('projects.findById', tenantId, id);
    return row ? toProject(row) : null;
  }

  /** Keys are unique per tenant only, so a lookup by key without a tenant is a bug. */
  async findByKey(tenantId: string, key: string): Promise<Project | null> {
    const row = await this.row(
      'projects.findByKey',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND upper(${quote('key')}) = $2`,
      [tenantId, key.toUpperCase()],
    );
    return row ? toProject(this.assertTenant(row, tenantId)) : null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    project: Omit<Project, 'id' | 'tenant_id' | 'created_at' | 'issue_counter'> & { id?: string },
  ): Promise<Project> {
    const key = project.key.toUpperCase();
    if (await this.findByKey(tenantId, key)) {
      throw new IntegrityError(`Project key "${key}" is already used in this organisation`);
    }
    const row = await this.insertRow('projects.create', tx, {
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
      const duplicate = await this.findByKey(tenantId, key);
      if (duplicate && duplicate.id !== id) {
        throw new IntegrityError(`Project key "${key}" is already used in this organisation`);
      }
      patch = { ...patch, key };
    }
    return toProject(await this.updateRow('projects.update', tenantId, tx, id, patch));
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('projects.delete', tenantId, tx, id);
  }

  /**
   * The counter is incremented inside the same unit of work that inserts the issue, so
   * 50 parallel creates produce 50 distinct sequential numbers. N is never a row count.
   *
   * Where the workbook gets that from a single write queue, Postgres gets it from the
   * row lock this UPDATE takes: concurrent transactions queue on the project row and
   * each reads the value the previous one committed.
   */
  async nextIssueNumber(tenantId: string, tx: RepoTx, projectId: string): Promise<number> {
    const row = await this.row(
      'projects.nextIssueNumber',
      `UPDATE ${this.table} SET ${quote('issue_counter')} = ${quote('issue_counter')} + 1
         WHERE ${quote('tenant_id')} = $1 AND ${quote('id')} = $2
         RETURNING ${quote('issue_counter')}`,
      [tenantId, projectId],
      tx,
    );
    if (!row) throw new NotFoundError('Project', projectId);
    return Number(row.issue_counter);
  }
}

class SqlIssueTypeRepo extends SqlRepoBase implements IssueTypeRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.issue_types);
  }

  async listForProject(tenantId: string, projectId: string): Promise<IssueType[]> {
    const rows = await this.rows(
      'issueTypes.listForProject',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2 ORDER BY ${quote('order_index')} ASC`,
      [tenantId, projectId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as IssueType[];
  }

  async findById(tenantId: string, id: string): Promise<IssueType | null> {
    return (await this.rowById('issueTypes.findById', tenantId, id)) as unknown as IssueType | null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    type: Omit<IssueType, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<IssueType> {
    const row = await this.insertRow('issueTypes.create', tx, {
      ...type,
      id: type.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as IssueType;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<IssueType>): Promise<IssueType> {
    return (await this.updateRow('issueTypes.update', tenantId, tx, id, patch)) as unknown as IssueType;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('issueTypes.delete', tenantId, tx, id);
  }
}

class SqlStatusRepo extends SqlRepoBase implements StatusRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.statuses);
  }

  async listForProject(tenantId: string, projectId: string): Promise<Status[]> {
    const rows = await this.rows(
      'statuses.listForProject',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2 ORDER BY ${quote('order_index')} ASC`,
      [tenantId, projectId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Status[];
  }

  async findById(tenantId: string, id: string): Promise<Status | null> {
    return (await this.rowById('statuses.findById', tenantId, id)) as unknown as Status | null;
  }

  async create(tenantId: string, tx: RepoTx, status: Omit<Status, 'id' | 'tenant_id'> & { id?: string }): Promise<Status> {
    const row = await this.insertRow('statuses.create', tx, {
      ...status,
      id: status.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as Status;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Status>): Promise<Status> {
    return (await this.updateRow('statuses.update', tenantId, tx, id, patch)) as unknown as Status;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('statuses.delete', tenantId, tx, id);
  }
}

class SqlTransitionRepo extends SqlRepoBase implements TransitionRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.transitions);
  }

  async listForProject(tenantId: string, projectId: string): Promise<Transition[]> {
    const rows = await this.rows(
      'transitions.listForProject',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2`,
      [tenantId, projectId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Transition[];
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    transition: Omit<Transition, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<Transition> {
    const row = await this.insertRow('transitions.create', tx, {
      ...transition,
      id: transition.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as Transition;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Transition>): Promise<Transition> {
    return (await this.updateRow('transitions.update', tenantId, tx, id, patch)) as unknown as Transition;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('transitions.delete', tenantId, tx, id);
  }
}

/**
 * The Excel adapter filters issues in memory; here the same filter becomes a WHERE
 * clause. An empty id list means "nothing matches" in both, which is why the empty case
 * is `false` rather than a dropped condition.
 */
function filterClause(filter: IssueFilter | undefined, params: Params): string {
  if (!filter) return '';
  const parts: string[] = [];

  const oneOf = (column: string, values: readonly (string | null)[] | undefined): void => {
    if (!values) return;
    const present = values.filter((value): value is string => value !== null);
    const branches: string[] = [];
    if (present.length > 0) {
      branches.push(`${quote(column)} IN (${present.map((value) => params.bind(value)).join(', ')})`);
    }
    if (values.some((value) => value === null)) branches.push(`${quote(column)} IS NULL`);
    parts.push(branches.length > 0 ? `(${branches.join(' OR ')})` : 'false');
  };

  const equals = (column: string, value: string | null | undefined): void => {
    if (value === undefined) return;
    parts.push(value === null ? `${quote(column)} IS NULL` : `${quote(column)} = ${params.bind(value)}`);
  };

  oneOf('project_id', filter.projectIds);
  oneOf('status_id', filter.statusIds);
  oneOf('sprint_id', filter.sprintIds);
  oneOf('assignee_id', filter.assigneeIds);
  equals('epic_id', filter.epicId);
  equals('parent_id', filter.parentId);
  return parts.length > 0 ? ` AND ${parts.join(' AND ')}` : '';
}

/**
 * The workbook returns rows in insertion order; nothing above the repositories depends
 * on that for issues, but a stable order makes the two adapters comparable and pages
 * repeatable. created_at plus id is insertion order with a tiebreak.
 */
const ISSUE_ORDER = `ORDER BY ${quote('created_at')} ASC, ${quote('id')} ASC`;

class SqlIssueRepo extends SqlRepoBase implements IssueRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.issues);
  }

  private async query(method: string, where: string, params: Params): Promise<Issue[]> {
    const rows = await this.rows(method, `SELECT * FROM ${this.table} WHERE ${where} ${ISSUE_ORDER}`, params.values);
    return rows as unknown as Issue[];
  }

  async listForProject(tenantId: string, projectId: string, filter?: IssueFilter): Promise<Issue[]> {
    const params = new Params();
    const where = `${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('project_id')} = ${params.bind(projectId)}`;
    return this.query('issues.listForProject', where + filterClause(filter, params), params);
  }

  async listForTenant(tenantId: string, filter?: IssueFilter): Promise<Issue[]> {
    const params = new Params();
    const where = `${quote('tenant_id')} = ${params.bind(tenantId)}`;
    return this.query('issues.listForTenant', where + filterClause(filter, params), params);
  }

  /** Returned in the order asked for, as the Excel adapter does — callers rely on it. */
  async listByIds(tenantId: string, ids: readonly string[]): Promise<Issue[]> {
    if (ids.length === 0) return [];
    const params = new Params();
    const placeholders = ids.map((id) => params.bind(id)).join(', ');
    const rows = await this.rows(
      'issues.listByIds',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('id')} IN (${placeholders})`,
      params.values,
    );
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    const out: Issue[] = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (row) out.push(row as unknown as Issue);
    }
    return out;
  }

  async listSubtasks(tenantId: string, parentId: string): Promise<Issue[]> {
    const params = new Params();
    return this.query(
      'issues.listSubtasks',
      `${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('parent_id')} = ${params.bind(parentId)}`,
      params,
    );
  }

  async listByEpic(tenantId: string, epicId: string): Promise<Issue[]> {
    const params = new Params();
    return this.query(
      'issues.listByEpic',
      `${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('epic_id')} = ${params.bind(epicId)}`,
      params,
    );
  }

  async listBySprint(tenantId: string, sprintId: string): Promise<Issue[]> {
    const params = new Params();
    return this.query(
      'issues.listBySprint',
      `${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('sprint_id')} = ${params.bind(sprintId)}`,
      params,
    );
  }

  async findById(tenantId: string, id: string): Promise<Issue | null> {
    return (await this.rowById('issues.findById', tenantId, id)) as unknown as Issue | null;
  }

  async findByKey(tenantId: string, key: string): Promise<Issue | null> {
    const needle = key.toUpperCase();
    const direct = await this.row(
      'issues.findByKey',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('key')} = $2 LIMIT 1`,
      [tenantId, needle],
    );
    if (direct) return this.assertTenant(direct, tenantId) as unknown as Issue;
    // An issue moved between projects keeps its old key as an alias so links survive.
    // Keys are always uppercase, so containment on the uppercased needle is the same
    // test the Excel adapter makes case-insensitively.
    const aliased = await this.row(
      'issues.findByKey',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('alias_keys')} @> $2::jsonb LIMIT 1`,
      [tenantId, JSON.stringify([needle])],
    );
    return aliased ? (this.assertTenant(aliased, tenantId) as unknown as Issue) : null;
  }

  async countForProject(tenantId: string, projectId: string): Promise<number> {
    return this.count('issues.countForProject', `${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2`, [
      tenantId,
      projectId,
    ]);
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    issue: Omit<Issue, 'id' | 'tenant_id' | 'created_at' | 'updated_at'> & { id?: string },
  ): Promise<Issue> {
    const row = await this.insertRow('issues.create', tx, {
      ...issue,
      id: issue.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
      updated_at: tx.now,
    });
    return row as unknown as Issue;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Issue>): Promise<Issue> {
    const updated = await this.updateRow('issues.update', tenantId, tx, id, {
      ...patch,
      updated_at: patch.updated_at ?? tx.now,
    });
    return updated as unknown as Issue;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('issues.delete', tenantId, tx, id);
  }
}

class SqlIssueLinkRepo extends SqlRepoBase implements IssueLinkRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.issue_links);
  }

  /**
   * Outgoing links first, then incoming, deduplicated — the same order the Excel adapter
   * produces, because the detail screen groups by direction in the order it receives.
   */
  async listForIssue(tenantId: string, issueId: string): Promise<IssueLink[]> {
    const rows = await this.rows(
      'issueLinks.listForIssue',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND (${quote('source_issue_id')} = $2 OR ${quote('target_issue_id')} = $2)
         ORDER BY (${quote('source_issue_id')} = $2) DESC, ${quote('created_at')} ASC, ${quote('id')} ASC`,
      [tenantId, issueId],
    );
    const seen = new Set<string>();
    const out: IssueLink[] = [];
    for (const row of rows) {
      if (seen.has(String(row.id))) continue;
      seen.add(String(row.id));
      out.push(this.assertTenant(row, tenantId) as unknown as IssueLink);
    }
    return out;
  }

  async findById(tenantId: string, id: string): Promise<IssueLink | null> {
    return (await this.rowById('issueLinks.findById', tenantId, id)) as unknown as IssueLink | null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    link: Omit<IssueLink, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<IssueLink> {
    const duplicate = await this.row(
      'issueLinks.create',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND ${quote('source_issue_id')} = $2
           AND ${quote('target_issue_id')} = $3 AND ${quote('type')} = $4`,
      [tenantId, link.source_issue_id, link.target_issue_id, link.type],
    );
    if (duplicate) return duplicate as unknown as IssueLink;
    const row = await this.insertRow('issueLinks.create', tx, {
      ...link,
      id: link.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return row as unknown as IssueLink;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('issueLinks.delete', tenantId, tx, id);
  }

  async deleteForIssue(tenantId: string, tx: RepoTx, issueId: string): Promise<void> {
    await this.rows(
      'issueLinks.deleteForIssue',
      `DELETE FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND (${quote('source_issue_id')} = $2 OR ${quote('target_issue_id')} = $2)`,
      [tenantId, issueId],
      tx,
    );
  }
}

class SqlSprintRepo extends SqlRepoBase implements SprintRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.sprints);
  }

  async listForProject(tenantId: string, projectId: string): Promise<Sprint[]> {
    const rows = await this.rows(
      'sprints.listForProject',
      `SELECT * FROM ${this.table} WHERE ${quote('tenant_id')} = $1 AND ${quote('project_id')} = $2 ORDER BY ${quote('order_index')} ASC`,
      [tenantId, projectId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Sprint[];
  }

  async findById(tenantId: string, id: string): Promise<Sprint | null> {
    return (await this.rowById('sprints.findById', tenantId, id)) as unknown as Sprint | null;
  }

  async findActive(tenantId: string, projectId: string): Promise<Sprint[]> {
    return (await this.listForProject(tenantId, projectId)).filter((sprint) => sprint.state === 'active');
  }

  async create(tenantId: string, tx: RepoTx, sprint: Omit<Sprint, 'id' | 'tenant_id'> & { id?: string }): Promise<Sprint> {
    const row = await this.insertRow('sprints.create', tx, {
      ...sprint,
      id: sprint.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as Sprint;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Sprint>): Promise<Sprint> {
    return (await this.updateRow('sprints.update', tenantId, tx, id, patch)) as unknown as Sprint;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('sprints.delete', tenantId, tx, id);
  }
}

class SqlCommentRepo extends SqlRepoBase implements CommentRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.comments);
  }

  async listForIssue(tenantId: string, issueId: string, options?: { includeDeleted?: boolean }): Promise<Comment[]> {
    const suffix = options?.includeDeleted ? '' : `AND ${quote('deleted_at')} IS NULL`;
    const rows = await this.rows(
      'comments.listForIssue',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND ${quote('issue_id')} = $2 ${suffix}
         ORDER BY ${quote('created_at')} ASC, ${quote('id')} ASC`,
      [tenantId, issueId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Comment[];
  }

  async countForIssue(tenantId: string, issueId: string): Promise<number> {
    return this.count(
      'comments.countForIssue',
      `${quote('tenant_id')} = $1 AND ${quote('issue_id')} = $2 AND ${quote('deleted_at')} IS NULL`,
      [tenantId, issueId],
    );
  }

  async findById(tenantId: string, id: string): Promise<Comment | null> {
    return (await this.rowById('comments.findById', tenantId, id)) as unknown as Comment | null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    comment: Omit<Comment, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Comment> {
    const row = await this.insertRow('comments.create', tx, {
      ...comment,
      id: comment.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return row as unknown as Comment;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<Comment>): Promise<Comment> {
    return (await this.updateRow('comments.update', tenantId, tx, id, patch)) as unknown as Comment;
  }
}

class SqlSavedFilterRepo extends SqlRepoBase implements SavedFilterRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.saved_filters);
  }

  async listVisibleTo(tenantId: string, userId: string): Promise<SavedFilter[]> {
    const rows = await this.rows(
      'savedFilters.listVisibleTo',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND (${quote('owner_id')} = $2 OR ${quote('shared')} IS TRUE)`,
      [tenantId, userId],
    );
    return (rows.map((row) => this.assertTenant(row, tenantId)) as unknown as SavedFilter[]).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  async findById(tenantId: string, id: string): Promise<SavedFilter | null> {
    return (await this.rowById('savedFilters.findById', tenantId, id)) as unknown as SavedFilter | null;
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    filter: Omit<SavedFilter, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<SavedFilter> {
    const row = await this.insertRow('savedFilters.create', tx, {
      ...filter,
      id: filter.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return row as unknown as SavedFilter;
  }

  async update(tenantId: string, tx: RepoTx, id: string, patch: Partial<SavedFilter>): Promise<SavedFilter> {
    return (await this.updateRow('savedFilters.update', tenantId, tx, id, patch)) as unknown as SavedFilter;
  }

  async delete(tenantId: string, tx: RepoTx, id: string): Promise<void> {
    await this.removeRow('savedFilters.delete', tenantId, tx, id);
  }
}

class SqlNotificationRepo extends SqlRepoBase implements NotificationRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.notifications);
  }

  async listForUser(
    tenantId: string,
    userId: string,
    options?: { unreadOnly?: boolean; limit?: number },
  ): Promise<Notification[]> {
    const unread = options?.unreadOnly ? `AND ${quote('read_at')} IS NULL` : '';
    const rows = await this.rows(
      'notifications.listForUser',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND ${quote('user_id')} = $2 ${unread}
         ORDER BY ${quote('created_at')} DESC, ${quote('id')} DESC`,
      [tenantId, userId],
    );
    const all = rows.map((row) => this.assertTenant(row, tenantId)) as unknown as Notification[];
    return options?.limit ? all.slice(0, options.limit) : all;
  }

  async unreadCount(tenantId: string, userId: string): Promise<number> {
    return this.count(
      'notifications.unreadCount',
      `${quote('tenant_id')} = $1 AND ${quote('user_id')} = $2 AND ${quote('read_at')} IS NULL`,
      [tenantId, userId],
    );
  }

  async create(
    tenantId: string,
    tx: RepoTx,
    notification: Omit<Notification, 'id' | 'tenant_id' | 'created_at'> & { id?: string },
  ): Promise<Notification> {
    const row = await this.insertRow('notifications.create', tx, {
      ...notification,
      id: notification.id ?? randomUUID(),
      tenant_id: tenantId,
      created_at: tx.now,
    });
    return row as unknown as Notification;
  }

  async markRead(tenantId: string, tx: RepoTx, userId: string, ids: string[] | 'all'): Promise<number> {
    if (ids !== 'all' && ids.length === 0) return 0;
    const params = new Params();
    const set = `${quote('read_at')} = ${params.bind(tx.now)}`;
    let where = `${quote('tenant_id')} = ${params.bind(tenantId)} AND ${quote('user_id')} = ${params.bind(userId)} AND ${quote('read_at')} IS NULL`;
    if (ids !== 'all') {
      where += ` AND ${quote('id')} IN (${ids.map((id) => params.bind(id)).join(', ')})`;
    }
    const updated = await this.rows(
      'notifications.markRead',
      `UPDATE ${this.table} SET ${set} WHERE ${where} RETURNING ${quote('id')}`,
      params.values,
      tx,
    );
    return updated.length;
  }
}

/**
 * No yearly rotation here: the workbook splits the audit log across AuditLog_YYYY sheets
 * because one sheet cannot hold it, and Postgres partitions instead — which is a physical
 * decision the DDL owns, not this file.
 */
class SqlAuditRepo extends SqlRepoBase implements AuditRepo {
  constructor(ctx: SqlContext) {
    super(ctx, TABLES.audit_log);
  }

  private conditions(filter: AuditFilter, params: Params, tenantId: string): string {
    const parts = [`${quote('tenant_id')} = ${params.bind(tenantId)}`];
    if (filter.entity) parts.push(`${quote('entity')} = ${params.bind(filter.entity)}`);
    if (filter.entityId) parts.push(`${quote('entity_id')} = ${params.bind(filter.entityId)}`);
    if (filter.actorId) parts.push(`${quote('actor_id')} = ${params.bind(filter.actorId)}`);
    if (filter.field) parts.push(`${quote('field')} = ${params.bind(filter.field)}`);
    if (filter.from) parts.push(`${quote('at')} >= ${params.bind(filter.from)}`);
    if (filter.to) parts.push(`${quote('at')} <= ${params.bind(filter.to)}`);
    return parts.join(' AND ');
  }

  async query(tenantId: string, filter: AuditFilter, cursor: string | null, limit: number): Promise<Page<AuditEntry>> {
    const countParams = new Params();
    const countWhere = this.conditions(filter, countParams, tenantId);
    const total = await this.count('audit.query', countWhere, countParams.values);

    const offset = decodeCursor(cursor);
    const params = new Params();
    const where = this.conditions(filter, params, tenantId);
    const rows = await this.rows(
      'audit.query',
      `SELECT * FROM ${this.table} WHERE ${where}
         ORDER BY ${quote('at')} DESC, ${quote('id')} DESC
         LIMIT ${params.bind(limit)} OFFSET ${params.bind(offset)}`,
      params.values,
    );
    return {
      items: rows.map((row) => this.assertTenant(row, tenantId)) as unknown as AuditEntry[],
      nextCursor: offset + limit < total ? encodeCursor(offset + limit) : null,
      total,
    };
  }

  async listForEntity(tenantId: string, entity: string, entityId: string): Promise<AuditEntry[]> {
    const rows = await this.rows(
      'audit.listForEntity',
      `SELECT * FROM ${this.table}
         WHERE ${quote('tenant_id')} = $1 AND ${quote('entity')} = $2 AND ${quote('entity_id')} = $3
         ORDER BY ${quote('at')} ASC, ${quote('id')} ASC`,
      [tenantId, entity, entityId],
    );
    return rows.map((row) => this.assertTenant(row, tenantId)) as unknown as AuditEntry[];
  }

  async append(
    tenantId: string,
    tx: RepoTx,
    entry: Omit<AuditEntry, 'id' | 'tenant_id'> & { id?: string },
  ): Promise<AuditEntry> {
    const row = await this.insertRow('audit.append', tx, {
      ...entry,
      at: entry.at ?? tx.now,
      id: entry.id ?? randomUUID(),
      tenant_id: tenantId,
    });
    return row as unknown as AuditEntry;
  }
}

export class SqlRepositories implements Repositories {
  readonly kind = 'sql' as const;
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

  private readonly ctx: SqlContext;

  constructor(private readonly client?: SqlClient) {
    this.ctx = new SqlContext(client);
    this.tenants = new SqlTenantRepo(this.ctx);
    this.users = new SqlUserRepo(this.ctx);
    this.roles = new SqlRoleRepo(this.ctx);
    this.memberships = new SqlMembershipRepo(this.ctx);
    this.projects = new SqlProjectRepo(this.ctx);
    this.issueTypes = new SqlIssueTypeRepo(this.ctx);
    this.statuses = new SqlStatusRepo(this.ctx);
    this.transitions = new SqlTransitionRepo(this.ctx);
    this.issues = new SqlIssueRepo(this.ctx);
    this.issueLinks = new SqlIssueLinkRepo(this.ctx);
    this.sprints = new SqlSprintRepo(this.ctx);
    this.comments = new SqlCommentRepo(this.ctx);
    this.savedFilters = new SqlSavedFilterRepo(this.ctx);
    this.notifications = new SqlNotificationRepo(this.ctx);
    this.audit = new SqlAuditRepo(this.ctx);
  }

  /**
   * In Postgres the write queue disappears: the database provides the serialisation the
   * workbook could not, so this is a real transaction and horizontal scaling becomes
   * possible.
   *
   * `now` is stamped once per unit of work, as the workbook queue does, so every row a
   * single job writes carries the same timestamp on both adapters.
   */
  async transaction<T>(_label: string, job: (tx: RepoTx) => Promise<T> | T): Promise<T> {
    if (!this.client) throw new SqlAdapterNotWiredError('transaction');
    const now = new Date().toISOString();
    try {
      return await this.client.transaction((client) =>
        this.ctx.scope.run(client, async () => job({ now, handle: client })),
      );
    } catch (error) {
      translate(error);
    }
  }
}

export { ConflictError, NotFoundError, IntegrityError };
