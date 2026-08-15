import type {
  AuditRepo,
  CommentRepo,
  IssueLinkRepo,
  IssueRepo,
  IssueTypeRepo,
  MembershipRepo,
  NotificationRepo,
  ProjectRepo,
  RepoTx,
  Repositories,
  RoleRepo,
  SavedFilterRepo,
  SprintRepo,
  StatusRepo,
  TenantRepo,
  TransitionRepo,
  UserRepo,
} from '../types.js';

/**
 * The PostgreSQL adapter (phase two).
 *
 * It is interface-complete: every repository method exists with the same signature the
 * Excel adapter satisfies, so the repository test suite compiles against both and the
 * factory can swap them behind REPO_ADAPTER without anything above noticing. The bodies
 * dispatch to SQL through the minimal client interface below — deliberately not the
 * `pg` package, so phase one carries no database dependency.
 *
 * The DDL these statements target is in ./schema.sql, mirrored by the Flyway migrations
 * in /services/api-java.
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
        'Phase two supplies a pg-backed SqlClient; until then run with REPO_ADAPTER=excel.',
    );
    this.name = 'SqlAdapterNotWiredError';
  }
}

/** Builds a repository whose every method throws until a client is supplied. */
function pending<T extends object>(name: string, methods: readonly string[]): T {
  const out: Record<string, unknown> = {};
  for (const method of methods) {
    out[method] = async () => {
      throw new SqlAdapterNotWiredError(`${name}.${method}`);
    };
  }
  return out as T;
}

export class SqlRepositories implements Repositories {
  readonly kind = 'sql' as const;

  readonly tenants: TenantRepo = pending('tenants', ['list', 'findById', 'findBySlug', 'create', 'update']);
  readonly users: UserRepo = pending('users', [
    'list',
    'findById',
    'findByEmail',
    'findAllByEmailAcrossTenants',
    'findWithSecret',
    'create',
    'update',
  ]);
  readonly roles: RoleRepo = pending('roles', ['list', 'findById', 'findByKey', 'create', 'update', 'delete']);
  readonly memberships: MembershipRepo = pending('memberships', [
    'list',
    'listForUser',
    'listForProject',
    'findById',
    'countByRole',
    'create',
    'update',
    'delete',
  ]);
  readonly projects: ProjectRepo = pending('projects', [
    'list',
    'findById',
    'findByKey',
    'create',
    'update',
    'delete',
    'nextIssueNumber',
  ]);
  readonly issueTypes: IssueTypeRepo = pending('issueTypes', ['listForProject', 'findById', 'create', 'update', 'delete']);
  readonly statuses: StatusRepo = pending('statuses', ['listForProject', 'findById', 'create', 'update', 'delete']);
  readonly transitions: TransitionRepo = pending('transitions', ['listForProject', 'create', 'update', 'delete']);
  readonly issues: IssueRepo = pending('issues', [
    'listForProject',
    'listForTenant',
    'listByIds',
    'listSubtasks',
    'listByEpic',
    'listBySprint',
    'findById',
    'findByKey',
    'countForProject',
    'create',
    'update',
    'delete',
  ]);
  readonly issueLinks: IssueLinkRepo = pending('issueLinks', ['listForIssue', 'findById', 'create', 'delete', 'deleteForIssue']);
  readonly sprints: SprintRepo = pending('sprints', ['listForProject', 'findById', 'findActive', 'create', 'update', 'delete']);
  readonly comments: CommentRepo = pending('comments', ['listForIssue', 'countForIssue', 'findById', 'create', 'update']);
  readonly savedFilters: SavedFilterRepo = pending('savedFilters', ['listVisibleTo', 'findById', 'create', 'update', 'delete']);
  readonly notifications: NotificationRepo = pending('notifications', ['listForUser', 'unreadCount', 'create', 'markRead']);
  readonly audit: AuditRepo = pending('audit', ['query', 'listForEntity', 'append']);

  constructor(private readonly client?: SqlClient) {}

  /**
   * In Postgres the write queue disappears: the database provides the serialisation the
   * workbook could not, so this is a real transaction and horizontal scaling becomes
   * possible.
   */
  async transaction<T>(_label: string, job: (tx: RepoTx) => Promise<T> | T): Promise<T> {
    if (!this.client) throw new SqlAdapterNotWiredError('transaction');
    return this.client.transaction(async (client) =>
      job({ now: new Date().toISOString(), handle: client }),
    );
  }
}

/** The statement each repository method will issue, kept next to the interface it serves. */
export const SQL = {
  issues: {
    byKey: 'SELECT * FROM issues WHERE tenant_id = $1 AND (key = $2 OR alias_keys ? $2) LIMIT 1',
    board:
      'SELECT * FROM issues WHERE tenant_id = $1 AND project_id = $2 AND ($3::uuid IS NULL OR sprint_id = $3) ORDER BY rank',
    nextNumber:
      'UPDATE projects SET issue_counter = issue_counter + 1 WHERE tenant_id = $1 AND id = $2 RETURNING issue_counter',
    search:
      "SELECT * FROM issues WHERE tenant_id = $1 AND to_tsvector('english', key || ' ' || summary || ' ' || description) @@ plainto_tsquery('english', $2) LIMIT $3",
  },
  audit: {
    append:
      'INSERT INTO audit_log (tenant_id, actor_id, entity, entity_id, action, field, old_value, new_value, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
  },
} as const;
