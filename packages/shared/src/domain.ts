import { z } from 'zod';
import { PERMISSION_KEYS } from './permissions.js';

/**
 * Domain schemas. These describe what crosses the HTTP boundary and what services
 * exchange with repositories — never how any of it is stored. No sheet name, row
 * index, cell address or A1 range appears here or anywhere above the repository layer.
 */

export const uuid = z.string().uuid();
export const isoDateTime = z.string().datetime({ offset: true }).or(z.string().datetime());
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');

export const TenantStatus = z.enum(['active', 'suspended']);
export const UserStatus = z.enum(['invited', 'active', 'deactivated']);
export const StatusCategory = z.enum(['todo', 'in_progress', 'done']);
export const SprintState = z.enum(['future', 'active', 'closed']);
export const IssuePriority = z.enum(['highest', 'high', 'medium', 'low', 'lowest']);
export const IssueLinkType = z.enum([
  'blocks',
  'is_blocked_by',
  'relates_to',
  'duplicates',
  'is_duplicated_by',
]);
export const DefaultAssignee = z.enum(['unassigned', 'lead']);
export const NotificationKind = z.enum([
  'assigned',
  'mentioned',
  'commented',
  'status_changed',
  'invited',
]);

export type StatusCategory = z.infer<typeof StatusCategory>;
export type SprintState = z.infer<typeof SprintState>;
export type IssuePriority = z.infer<typeof IssuePriority>;
export type IssueLinkType = z.infer<typeof IssueLinkType>;

export const PRIORITY_ORDER: Record<IssuePriority, number> = {
  highest: 0,
  high: 1,
  medium: 2,
  low: 3,
  lowest: 4,
};

/** Reciprocal link types, so creating one direction implies the other. */
export const INVERSE_LINK_TYPE: Record<IssueLinkType, IssueLinkType> = {
  blocks: 'is_blocked_by',
  is_blocked_by: 'blocks',
  relates_to: 'relates_to',
  duplicates: 'is_duplicated_by',
  is_duplicated_by: 'duplicates',
};

export const ProjectFeatures = z.object({
  agile: z.boolean().default(false),
  subtasks: z.boolean().default(true),
  timeEstimates: z.boolean().default(false),
  parallelSprints: z.boolean().default(false),
  wipLimits: z.boolean().default(false),
});
export type ProjectFeatures = z.infer<typeof ProjectFeatures>;

export const DEFAULT_FEATURES: ProjectFeatures = {
  agile: false,
  subtasks: true,
  timeEstimates: false,
  parallelSprints: false,
  wipLimits: false,
};

export const Tenant = z.object({
  id: uuid,
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'Lowercase letters, digits and hyphens only'),
  plan: z.string().default('pilot'),
  logo_url: z.string().nullable().default(null),
  default_role_id: uuid.nullable().default(null),
  created_at: isoDateTime,
  status: TenantStatus.default('active'),
});
export type Tenant = z.infer<typeof Tenant>;

export const User = z.object({
  id: uuid,
  tenant_id: uuid,
  email: z.string().email().max(200),
  display_name: z.string().min(1).max(120),
  avatar_url: z.string().nullable().default(null),
  timezone: z.string().default('UTC'),
  locale: z.string().default('en'),
  status: UserStatus.default('invited'),
  last_login_at: isoDateTime.nullable().default(null),
  created_at: isoDateTime,
});
export type User = z.infer<typeof User>;

/** Never leaves the core package. */
export const UserWithSecret = User.extend({ password_hash: z.string() });
export type UserWithSecret = z.infer<typeof UserWithSecret>;

export const Role = z.object({
  id: uuid,
  tenant_id: uuid,
  key: z.string().min(1).max(60),
  name: z.string().min(1).max(80),
  description: z.string().default(''),
  is_system: z.boolean().default(false),
  permissions: z.array(z.enum(PERMISSION_KEYS)).default([]),
});
export type Role = z.infer<typeof Role>;

export const Membership = z.object({
  id: uuid,
  tenant_id: uuid,
  user_id: uuid,
  /** null = org-wide */
  project_id: uuid.nullable().default(null),
  role_id: uuid,
  created_at: isoDateTime,
});
export type Membership = z.infer<typeof Membership>;

export const projectKeySchema = z
  .string()
  .min(2)
  .max(10)
  .regex(/^[A-Z][A-Z0-9]*$/, 'Uppercase letters and digits, starting with a letter');

export const Project = z.object({
  id: uuid,
  tenant_id: uuid,
  key: projectKeySchema,
  name: z.string().min(1).max(120),
  description: z.string().default(''),
  lead_user_id: uuid.nullable().default(null),
  issue_counter: z.number().int().nonnegative().default(0),
  features: ProjectFeatures,
  default_assignee: DefaultAssignee.default('unassigned'),
  archived: z.boolean().default(false),
  created_at: isoDateTime,
});
export type Project = z.infer<typeof Project>;

export const IssueType = z.object({
  id: uuid,
  tenant_id: uuid,
  project_id: uuid,
  name: z.string().min(1).max(60),
  /** Geometric marker key — priority and type are never colour-only. */
  icon_key: z.string().default('square'),
  color_key: z.string().default('neutral'),
  is_subtask: z.boolean().default(false),
  is_epic: z.boolean().default(false),
  order_index: z.number().int().nonnegative().default(0),
});
export type IssueType = z.infer<typeof IssueType>;

export const Status = z.object({
  id: uuid,
  tenant_id: uuid,
  project_id: uuid,
  name: z.string().min(1).max(60),
  category: StatusCategory,
  order_index: z.number().int().nonnegative().default(0),
  wip_limit: z.number().int().positive().nullable().default(null),
});
export type Status = z.infer<typeof Status>;

export const ANY_STATUS = '*';

export const Transition = z.object({
  id: uuid,
  tenant_id: uuid,
  project_id: uuid,
  /** '*' means "from anywhere" — a global cancel or reopen. */
  from_status_id: z.string(),
  to_status_id: uuid,
  name: z.string().min(1).max(60),
  allowed_role_keys: z.array(z.string()).default([]),
  required_fields: z.array(z.string()).default([]),
  auto_assign_to_actor: z.boolean().default(false),
});
export type Transition = z.infer<typeof Transition>;

export const Issue = z.object({
  id: uuid,
  tenant_id: uuid,
  project_id: uuid,
  key: z.string().min(3).max(24),
  type_id: uuid,
  summary: z.string().min(1).max(255),
  description: z.string().default(''),
  status_id: uuid,
  resolution: z.string().nullable().default(null),
  priority: IssuePriority.default('medium'),
  assignee_id: uuid.nullable().default(null),
  reporter_id: uuid,
  sprint_id: uuid.nullable().default(null),
  parent_id: uuid.nullable().default(null),
  epic_id: uuid.nullable().default(null),
  story_points: z.number().nonnegative().nullable().default(null),
  original_estimate_min: z.number().int().nonnegative().nullable().default(null),
  labels: z.array(z.string()).default([]),
  components: z.array(z.string()).default([]),
  due_date: isoDate.nullable().default(null),
  rank: z.string().default(''),
  created_at: isoDateTime,
  updated_at: isoDateTime,
  resolved_at: isoDateTime.nullable().default(null),
  watchers: z.array(uuid).default([]),
  /** Keys this issue has had before being moved between projects, so old links resolve. */
  alias_keys: z.array(z.string()).default([]),
});
export type Issue = z.infer<typeof Issue>;

export const IssueLink = z.object({
  id: uuid,
  tenant_id: uuid,
  source_issue_id: uuid,
  type: IssueLinkType,
  target_issue_id: uuid,
  created_by: uuid,
  created_at: isoDateTime,
});
export type IssueLink = z.infer<typeof IssueLink>;

export const Sprint = z.object({
  id: uuid,
  tenant_id: uuid,
  project_id: uuid,
  name: z.string().min(1).max(120),
  goal: z.string().default(''),
  state: SprintState.default('future'),
  start_date: isoDateTime.nullable().default(null),
  end_date: isoDateTime.nullable().default(null),
  completed_at: isoDateTime.nullable().default(null),
  order_index: z.number().int().nonnegative().default(0),
});
export type Sprint = z.infer<typeof Sprint>;

export const Comment = z.object({
  id: uuid,
  tenant_id: uuid,
  issue_id: uuid,
  author_id: uuid,
  body: z.string().default(''),
  mentions: z.array(uuid).default([]),
  created_at: isoDateTime,
  edited_at: isoDateTime.nullable().default(null),
  deleted_at: isoDateTime.nullable().default(null),
});
export type Comment = z.infer<typeof Comment>;

export const SavedFilter = z.object({
  id: uuid,
  tenant_id: uuid,
  owner_id: uuid,
  project_id: uuid.nullable().default(null),
  name: z.string().min(1).max(120),
  query: z.unknown(),
  columns: z.array(z.string()).default([]),
  shared: z.boolean().default(false),
  starred_by: z.array(uuid).default([]),
  created_at: isoDateTime,
});
export type SavedFilter = z.infer<typeof SavedFilter>;

export const Notification = z.object({
  id: uuid,
  tenant_id: uuid,
  user_id: uuid,
  kind: NotificationKind,
  issue_id: uuid.nullable().default(null),
  actor_id: uuid.nullable().default(null),
  payload: z.record(z.unknown()).default({}),
  read_at: isoDateTime.nullable().default(null),
  created_at: isoDateTime,
});
export type Notification = z.infer<typeof Notification>;

export const AuditEntry = z.object({
  id: uuid,
  tenant_id: uuid,
  actor_id: uuid.nullable().default(null),
  entity: z.string(),
  entity_id: z.string(),
  action: z.string(),
  field: z.string().default(''),
  old_value: z.string().default(''),
  new_value: z.string().default(''),
  at: isoDateTime,
});
export type AuditEntry = z.infer<typeof AuditEntry>;

/** Denormalised issue as the UI consumes it — still free of any storage concept. */
export const IssueView = Issue.extend({
  type_name: z.string(),
  type_icon_key: z.string(),
  type_is_epic: z.boolean(),
  type_is_subtask: z.boolean(),
  status_name: z.string(),
  status_category: StatusCategory,
  project_key: z.string(),
  assignee_name: z.string().nullable(),
  reporter_name: z.string().nullable(),
  epic_key: z.string().nullable(),
  parent_key: z.string().nullable(),
  subtask_count: z.number().int().nonnegative().default(0),
  subtask_done_count: z.number().int().nonnegative().default(0),
  comment_count: z.number().int().nonnegative().default(0),
});
export type IssueView = z.infer<typeof IssueView>;
