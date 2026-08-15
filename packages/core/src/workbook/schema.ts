/**
 * The workbook schema: one sheet per entity, header row first, one row per record.
 *
 * This file and its siblings in this directory are the ONLY place that knows what a
 * sheet, a header or a cell is. Nothing above the repository layer may import from here.
 */

export type ColumnKind = 'text' | 'number' | 'boolean' | 'json' | 'datetime' | 'date';

export interface ColumnDef {
  name: string;
  kind: ColumnKind;
  /** Value used when the cell is blank. */
  default?: unknown;
}

export interface SheetDef {
  name: string;
  columns: ColumnDef[];
  /** Every sheet except Tenants and _Meta carries tenant_id. */
  tenantScoped: boolean;
}

const t = (name: string, def: unknown = ''): ColumnDef => ({ name, kind: 'text', default: def });
const n = (name: string, def: unknown = null): ColumnDef => ({ name, kind: 'number', default: def });
const b = (name: string, def = false): ColumnDef => ({ name, kind: 'boolean', default: def });
const j = (name: string, def: unknown = []): ColumnDef => ({ name, kind: 'json', default: def });
const dt = (name: string, def: unknown = null): ColumnDef => ({ name, kind: 'datetime', default: def });
const d = (name: string, def: unknown = null): ColumnDef => ({ name, kind: 'date', default: def });

export const SHEETS = {
  Tenants: {
    name: 'Tenants',
    tenantScoped: false,
    columns: [
      t('id'),
      t('name'),
      t('slug'),
      t('plan', 'pilot'),
      t('logo_url', null),
      t('default_role_id', null),
      dt('created_at'),
      t('status', 'active'),
    ],
  },
  Users: {
    name: 'Users',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('email'),
      t('password_hash'),
      t('display_name'),
      t('avatar_url', null),
      t('timezone', 'UTC'),
      t('locale', 'en'),
      t('status', 'invited'),
      dt('last_login_at'),
      dt('created_at'),
    ],
  },
  Roles: {
    name: 'Roles',
    tenantScoped: true,
    columns: [t('id'), t('tenant_id'), t('key'), t('name'), t('description'), b('is_system'), j('permissions')],
  },
  Memberships: {
    name: 'Memberships',
    tenantScoped: true,
    columns: [t('id'), t('tenant_id'), t('user_id'), t('project_id', null), t('role_id'), dt('created_at')],
  },
  Projects: {
    name: 'Projects',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('key'),
      t('name'),
      t('description'),
      t('lead_user_id', null),
      n('issue_counter', 0),
      { name: 'features', kind: 'json', default: {} },
      t('default_assignee', 'unassigned'),
      b('archived'),
      dt('created_at'),
    ],
  },
  IssueTypes: {
    name: 'IssueTypes',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('project_id'),
      t('name'),
      t('icon_key', 'square'),
      t('color_key', 'neutral'),
      b('is_subtask'),
      b('is_epic'),
      n('order_index', 0),
    ],
  },
  Statuses: {
    name: 'Statuses',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('project_id'),
      t('name'),
      t('category', 'todo'),
      n('order_index', 0),
      n('wip_limit', null),
    ],
  },
  Transitions: {
    name: 'Transitions',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('project_id'),
      t('from_status_id'),
      t('to_status_id'),
      t('name'),
      j('allowed_role_keys'),
      j('required_fields'),
      b('auto_assign_to_actor'),
    ],
  },
  Issues: {
    name: 'Issues',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('project_id'),
      t('key'),
      t('type_id'),
      t('summary'),
      t('description'),
      t('status_id'),
      t('resolution', null),
      t('priority', 'medium'),
      t('assignee_id', null),
      t('reporter_id'),
      t('sprint_id', null),
      t('parent_id', null),
      t('epic_id', null),
      n('story_points', null),
      n('original_estimate_min', null),
      j('labels'),
      j('components'),
      d('due_date'),
      t('rank'),
      dt('created_at'),
      dt('updated_at'),
      dt('resolved_at'),
      j('watchers'),
      j('alias_keys'),
    ],
  },
  IssueLinks: {
    name: 'IssueLinks',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('source_issue_id'),
      t('type'),
      t('target_issue_id'),
      t('created_by'),
      dt('created_at'),
    ],
  },
  Sprints: {
    name: 'Sprints',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('project_id'),
      t('name'),
      t('goal'),
      t('state', 'future'),
      dt('start_date'),
      dt('end_date'),
      dt('completed_at'),
      n('order_index', 0),
    ],
  },
  Comments: {
    name: 'Comments',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('issue_id'),
      t('author_id'),
      t('body'),
      j('mentions'),
      dt('created_at'),
      dt('edited_at'),
      dt('deleted_at'),
    ],
  },
  SavedFilters: {
    name: 'SavedFilters',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('owner_id'),
      t('project_id', null),
      t('name'),
      { name: 'query', kind: 'json', default: {} },
      j('columns'),
      b('shared'),
      j('starred_by'),
      dt('created_at'),
    ],
  },
  Notifications: {
    name: 'Notifications',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('user_id'),
      t('kind'),
      t('issue_id', null),
      t('actor_id', null),
      { name: 'payload', kind: 'json', default: {} },
      dt('read_at'),
      dt('created_at'),
    ],
  },
  AuditLog: {
    name: 'AuditLog',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('actor_id', null),
      t('entity'),
      t('entity_id'),
      t('action'),
      t('field'),
      t('old_value'),
      t('new_value'),
      dt('at'),
    ],
  },
  Overflow: {
    name: 'Overflow',
    tenantScoped: true,
    columns: [
      t('id'),
      t('tenant_id'),
      t('entity'),
      t('entity_id'),
      t('field'),
      n('chunk_index', 0),
      t('chunk'),
    ],
  },
  _Meta: {
    name: '_Meta',
    tenantScoped: false,
    columns: [t('key'), t('value')],
  },
} satisfies Record<string, SheetDef>;

export type SheetName = keyof typeof SHEETS;

export const SHEET_NAMES = Object.keys(SHEETS) as SheetName[];

/**
 * The audit log rotates into yearly sheets once it grows past the rotation threshold:
 * AuditLog_2026, AuditLog_2027… all sharing the AuditLog column set.
 */
export const AUDIT_ROTATION_THRESHOLD = 100_000;

export function auditSheetNameForYear(year: number): string {
  return `AuditLog_${year}`;
}

export function isAuditSheetName(name: string): boolean {
  return name === 'AuditLog' || /^AuditLog_\d{4}$/.test(name);
}

export function columnsFor(sheet: string): ColumnDef[] {
  if (isAuditSheetName(sheet)) return SHEETS.AuditLog.columns;
  const def = (SHEETS as Record<string, SheetDef>)[sheet];
  if (!def) throw new Error(`Unknown sheet: ${sheet}`);
  return def.columns;
}

export const SCHEMA_VERSION = 3;
