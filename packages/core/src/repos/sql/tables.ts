/**
 * What each column is, so a Postgres row can be turned back into the same domain object
 * the Excel adapter produces.
 *
 * The two stores disagree about types in four places, and every one of them shows up
 * here rather than in a repository method:
 *
 *   timestamptz  → `pg` hands back a JS Date; the domain wants an ISO string.
 *   date         → likewise a Date, and the domain wants YYYY-MM-DD with no time at all.
 *   numeric      → `pg` hands back a *string*, because numeric is arbitrary precision.
 *   jsonb        → already parsed by `pg`, but a plain `json` column or another driver
 *                  may hand back text, so both are accepted.
 *
 * This file is the SQL twin of workbook/schema.ts and carries the same columns in the
 * same order. If the two ever disagree, ./schema.sql is the authority for this side.
 */

export type SqlColumnKind = 'text' | 'int' | 'numeric' | 'boolean' | 'json' | 'timestamptz' | 'date';

export interface SqlTableDef {
  /** Table name in ./schema.sql. */
  readonly table: string;
  /** Entity name used in error messages, matching the Excel adapter's. */
  readonly entity: string;
  readonly columns: Readonly<Record<string, SqlColumnKind>>;
}

const def = <T extends Record<string, SqlColumnKind>>(
  table: string,
  entity: string,
  columns: T,
): SqlTableDef => ({ table, entity, columns });

export const TABLES = {
  tenants: def('tenants', 'Tenant', {
    id: 'text',
    name: 'text',
    slug: 'text',
    plan: 'text',
    logo_url: 'text',
    default_role_id: 'text',
    created_at: 'timestamptz',
    status: 'text',
  }),
  users: def('users', 'User', {
    id: 'text',
    tenant_id: 'text',
    email: 'text',
    password_hash: 'text',
    display_name: 'text',
    avatar_url: 'text',
    timezone: 'text',
    locale: 'text',
    status: 'text',
    last_login_at: 'timestamptz',
    created_at: 'timestamptz',
  }),
  roles: def('roles', 'Role', {
    id: 'text',
    tenant_id: 'text',
    key: 'text',
    name: 'text',
    description: 'text',
    is_system: 'boolean',
    permissions: 'json',
  }),
  memberships: def('memberships', 'Membership', {
    id: 'text',
    tenant_id: 'text',
    user_id: 'text',
    project_id: 'text',
    role_id: 'text',
    created_at: 'timestamptz',
  }),
  projects: def('projects', 'Project', {
    id: 'text',
    tenant_id: 'text',
    key: 'text',
    name: 'text',
    description: 'text',
    lead_user_id: 'text',
    issue_counter: 'int',
    features: 'json',
    default_assignee: 'text',
    archived: 'boolean',
    created_at: 'timestamptz',
  }),
  issue_types: def('issue_types', 'IssueType', {
    id: 'text',
    tenant_id: 'text',
    project_id: 'text',
    name: 'text',
    icon_key: 'text',
    color_key: 'text',
    is_subtask: 'boolean',
    is_epic: 'boolean',
    order_index: 'int',
  }),
  statuses: def('statuses', 'Status', {
    id: 'text',
    tenant_id: 'text',
    project_id: 'text',
    name: 'text',
    category: 'text',
    order_index: 'int',
    wip_limit: 'int',
  }),
  transitions: def('transitions', 'Transition', {
    id: 'text',
    tenant_id: 'text',
    project_id: 'text',
    from_status_id: 'text',
    to_status_id: 'text',
    name: 'text',
    allowed_role_keys: 'json',
    required_fields: 'json',
    auto_assign_to_actor: 'boolean',
  }),
  sprints: def('sprints', 'Sprint', {
    id: 'text',
    tenant_id: 'text',
    project_id: 'text',
    name: 'text',
    goal: 'text',
    state: 'text',
    start_date: 'timestamptz',
    end_date: 'timestamptz',
    completed_at: 'timestamptz',
    order_index: 'int',
  }),
  issues: def('issues', 'Issue', {
    id: 'text',
    tenant_id: 'text',
    project_id: 'text',
    key: 'text',
    type_id: 'text',
    summary: 'text',
    description: 'text',
    status_id: 'text',
    resolution: 'text',
    priority: 'text',
    assignee_id: 'text',
    reporter_id: 'text',
    sprint_id: 'text',
    parent_id: 'text',
    epic_id: 'text',
    story_points: 'numeric',
    original_estimate_min: 'int',
    labels: 'json',
    components: 'json',
    due_date: 'date',
    rank: 'text',
    created_at: 'timestamptz',
    updated_at: 'timestamptz',
    resolved_at: 'timestamptz',
    watchers: 'json',
    alias_keys: 'json',
  }),
  issue_links: def('issue_links', 'IssueLink', {
    id: 'text',
    tenant_id: 'text',
    source_issue_id: 'text',
    type: 'text',
    target_issue_id: 'text',
    created_by: 'text',
    created_at: 'timestamptz',
  }),
  comments: def('comments', 'Comment', {
    id: 'text',
    tenant_id: 'text',
    issue_id: 'text',
    author_id: 'text',
    body: 'text',
    mentions: 'json',
    created_at: 'timestamptz',
    edited_at: 'timestamptz',
    deleted_at: 'timestamptz',
  }),
  saved_filters: def('saved_filters', 'SavedFilter', {
    id: 'text',
    tenant_id: 'text',
    owner_id: 'text',
    project_id: 'text',
    name: 'text',
    query: 'json',
    columns: 'json',
    shared: 'boolean',
    starred_by: 'json',
    created_at: 'timestamptz',
  }),
  notifications: def('notifications', 'Notification', {
    id: 'text',
    tenant_id: 'text',
    user_id: 'text',
    kind: 'text',
    issue_id: 'text',
    actor_id: 'text',
    payload: 'json',
    read_at: 'timestamptz',
    created_at: 'timestamptz',
  }),
  audit_log: def('audit_log', 'AuditEntry', {
    id: 'text',
    tenant_id: 'text',
    actor_id: 'text',
    entity: 'text',
    entity_id: 'text',
    action: 'text',
    field: 'text',
    old_value: 'text',
    new_value: 'text',
    at: 'timestamptz',
  }),
} satisfies Record<string, SqlTableDef>;

export type TableName = keyof typeof TABLES;

/** `rank`, `key`, `columns` and `name` are all keywords somewhere; quote everything. */
export function quote(identifier: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(identifier)) {
    throw new Error(`Refusing to quote a suspicious identifier: ${identifier}`);
  }
  return `"${identifier}"`;
}

function toIso(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function toDateOnly(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    // A `date` column has no time zone. Reading it back through local time would move
    // 2026-03-01 to 2026-02-28 anywhere west of UTC, so read the UTC parts directly.
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, '0');
    const d = String(value.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function toJson(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** One raw driver row → the plain object every layer above the repositories expects. */
export function decodeRow(table: SqlTableDef, raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [column, kind] of Object.entries(table.columns)) {
    const value = raw[column];
    if (value === undefined) continue;
    switch (kind) {
      case 'timestamptz':
        out[column] = toIso(value);
        break;
      case 'date':
        out[column] = toDateOnly(value);
        break;
      case 'numeric':
      case 'int':
        out[column] = value === null ? null : Number(value);
        break;
      case 'boolean':
        out[column] = value === null ? null : Boolean(value);
        break;
      case 'json':
        out[column] = toJson(value);
        break;
      default:
        out[column] = value === null ? null : value;
    }
  }
  return out;
}

/** One domain value → something the driver can bind. */
export function encodeValue(kind: SqlColumnKind, value: unknown): unknown {
  if (value === undefined) return null;
  if (kind === 'json') return value === null ? null : JSON.stringify(value);
  if (value === '' && (kind === 'timestamptz' || kind === 'date')) return null;
  return value;
}
