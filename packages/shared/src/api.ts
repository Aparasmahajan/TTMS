import { z } from 'zod';
import {
  DefaultAssignee,
  IssueLinkType,
  IssuePriority,
  ProjectFeatures,
  SprintState,
  StatusCategory,
  isoDate,
  isoDateTime,
  projectKeySchema,
  uuid,
} from './domain.js';
import { IssueQuerySchema } from './query.js';
import { PERMISSION_KEYS } from './permissions.js';

/**
 * The HTTP contract. These schemas mirror /contracts/openapi.yaml, which is the source
 * of truth; the Java DTOs in phase two are generated from the same document. Every
 * request and response is validated against these at the boundary, on both sides.
 */

export const ERROR_CODES = [
  'bad_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'gone',
  'conflict',
  'validation_failed',
  'rate_limited',
  'storage_read_only',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const MetaSchema = z
  .object({
    cursor: z.string().nullable().optional(),
    nextCursor: z.string().nullable().optional(),
    total: z.number().int().nonnegative().optional(),
    hasMore: z.boolean().optional(),
  })
  .passthrough();
export type ResponseMeta = z.infer<typeof MetaSchema>;

export function envelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({ data, meta: MetaSchema.optional() });
}

// --- auth -------------------------------------------------------------------

export const LoginRequest = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
  tenantId: uuid.optional(),
});
export type LoginRequest = z.infer<typeof LoginRequest>;

export const TenantChoice = z.object({
  id: uuid,
  name: z.string(),
  slug: z.string(),
});

export const LoginResponse = z.object({
  /** Present when the email exists in more than one tenant and no tenantId was supplied. */
  tenantChoices: z.array(TenantChoice).optional(),
  accessToken: z.string().optional(),
  expiresIn: z.number().int().positive().optional(),
  user: z
    .object({ id: uuid, email: z.string(), display_name: z.string(), tenant_id: uuid })
    .optional(),
});
export type LoginResponse = z.infer<typeof LoginResponse>;

export const AcceptInviteRequest = z.object({
  token: z.string().min(10),
  password: z.string().min(8).max(200),
  display_name: z.string().min(1).max(120).optional(),
});

export const ProjectAccess = z.object({
  projectId: uuid,
  projectKey: z.string(),
  permissions: z.array(z.enum(PERMISSION_KEYS)),
  roleKeys: z.array(z.string()),
});

export const MeResponse = z.object({
  user: z.object({
    id: uuid,
    tenant_id: uuid,
    email: z.string(),
    display_name: z.string(),
    avatar_url: z.string().nullable(),
    timezone: z.string(),
    locale: z.string(),
  }),
  tenant: z.object({ id: uuid, name: z.string(), slug: z.string(), plan: z.string() }),
  tenants: z.array(TenantChoice),
  orgPermissions: z.array(z.enum(PERMISSION_KEYS)),
  orgRoleKeys: z.array(z.string()),
  projects: z.array(ProjectAccess),
});
export type MeResponse = z.infer<typeof MeResponse>;

// --- projects ---------------------------------------------------------------

export const CreateProjectRequest = z.object({
  key: projectKeySchema,
  name: z.string().min(1).max(120),
  description: z.string().max(4000).default(''),
  lead_user_id: uuid.nullable().default(null),
  features: ProjectFeatures.partial().optional(),
  default_assignee: DefaultAssignee.default('unassigned'),
});
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;

export const UpdateProjectRequest = z.object({
  name: z.string().min(1).max(120).optional(),
  key: projectKeySchema.optional(),
  description: z.string().max(4000).optional(),
  lead_user_id: uuid.nullable().optional(),
  features: ProjectFeatures.partial().optional(),
  default_assignee: DefaultAssignee.optional(),
  archived: z.boolean().optional(),
});
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequest>;

export const WorkflowStatusInput = z.object({
  id: uuid.optional(),
  name: z.string().min(1).max(60),
  category: StatusCategory,
  order_index: z.number().int().nonnegative(),
  wip_limit: z.number().int().positive().nullable().default(null),
});

export const WorkflowTransitionInput = z.object({
  id: uuid.optional(),
  from_status_id: z.string(),
  to_status_id: z.string(),
  name: z.string().min(1).max(60),
  allowed_role_keys: z.array(z.string()).default([]),
  required_fields: z.array(z.string()).default([]),
  auto_assign_to_actor: z.boolean().default(false),
});

export const PutWorkflowRequest = z.object({
  statuses: z.array(WorkflowStatusInput).min(1),
  transitions: z.array(WorkflowTransitionInput),
  /** Required when a removed status still holds issues. */
  statusRemap: z.record(uuid).optional(),
});
export type PutWorkflowRequest = z.infer<typeof PutWorkflowRequest>;

export const AddMemberRequest = z.object({
  user_id: uuid,
  role_id: uuid,
});

// --- issues -----------------------------------------------------------------

export const CreateIssueRequest = z.object({
  project_id: uuid,
  type_id: uuid,
  summary: z.string().min(1).max(255),
  description: z.string().max(32_000).default(''),
  assignee_id: uuid.nullable().default(null),
  priority: IssuePriority.default('medium'),
  labels: z.array(z.string().max(60)).max(50).default([]),
  components: z.array(z.string().max(60)).max(50).default([]),
  sprint_id: uuid.nullable().default(null),
  epic_id: uuid.nullable().default(null),
  parent_id: uuid.nullable().default(null),
  story_points: z.number().nonnegative().max(1000).nullable().default(null),
  original_estimate_min: z.number().int().nonnegative().nullable().default(null),
  due_date: isoDate.nullable().default(null),
  status_id: uuid.optional(),
});
export type CreateIssueRequest = z.infer<typeof CreateIssueRequest>;

/**
 * Every update carries the row's known updated_at. If it differs from stored, the
 * server answers 409 with the current row — it never silently overwrites.
 */
export const UpdateIssueRequest = z.object({
  updated_at: isoDateTime,
  summary: z.string().min(1).max(255).optional(),
  description: z.string().max(32_000).optional(),
  assignee_id: uuid.nullable().optional(),
  reporter_id: uuid.optional(),
  priority: IssuePriority.optional(),
  labels: z.array(z.string().max(60)).max(50).optional(),
  components: z.array(z.string().max(60)).max(50).optional(),
  sprint_id: uuid.nullable().optional(),
  epic_id: uuid.nullable().optional(),
  parent_id: uuid.nullable().optional(),
  type_id: uuid.optional(),
  story_points: z.number().nonnegative().max(1000).nullable().optional(),
  original_estimate_min: z.number().int().nonnegative().nullable().optional(),
  due_date: isoDate.nullable().optional(),
  resolution: z.string().max(60).nullable().optional(),
  watchers: z.array(uuid).optional(),
});
export type UpdateIssueRequest = z.infer<typeof UpdateIssueRequest>;

export const TransitionIssueRequest = z.object({
  updated_at: isoDateTime,
  to_status_id: uuid,
  resolution: z.string().max(60).nullable().optional(),
  fields: z.record(z.unknown()).optional(),
});
export type TransitionIssueRequest = z.infer<typeof TransitionIssueRequest>;

export const RankIssueRequest = z.object({
  /** Place after this issue (null = top of the target list). */
  after_issue_id: uuid.nullable().default(null),
  /** Place before this issue (null = bottom of the target list). */
  before_issue_id: uuid.nullable().default(null),
  /** Optional simultaneous column/sprint change, as a drag between columns implies. */
  status_id: uuid.optional(),
  sprint_id: uuid.nullable().optional(),
});
export type RankIssueRequest = z.infer<typeof RankIssueRequest>;

export const MoveIssueRequest = z.object({
  target_project_id: uuid,
  status_map: z.record(uuid).optional(),
  type_id: uuid.optional(),
});

export const CloneIssueRequest = z.object({
  summary: z.string().min(1).max(255).optional(),
  include_subtasks: z.boolean().default(false),
  include_links: z.boolean().default(false),
});

export const BulkIssueRequest = z.object({
  issue_ids: z.array(uuid).min(1).max(500),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('transition'), to_status_id: uuid, resolution: z.string().nullable().optional() }),
    z.object({ kind: z.literal('assign'), assignee_id: uuid.nullable() }),
    z.object({ kind: z.literal('add_label'), label: z.string().min(1).max(60) }),
    z.object({ kind: z.literal('remove_label'), label: z.string().min(1).max(60) }),
    z.object({ kind: z.literal('move_to_sprint'), sprint_id: uuid.nullable() }),
    z.object({ kind: z.literal('set_priority'), priority: IssuePriority }),
    z.object({ kind: z.literal('delete') }),
  ]),
});
export type BulkIssueRequest = z.infer<typeof BulkIssueRequest>;

export const BulkIssueResponse = z.object({
  succeeded: z.array(uuid),
  failed: z.array(z.object({ id: uuid, code: z.enum(ERROR_CODES), message: z.string() })),
});

export const CreateCommentRequest = z.object({
  body: z.string().min(1).max(32_000),
  mentions: z.array(uuid).default([]),
});

export const UpdateCommentRequest = z.object({
  body: z.string().min(1).max(32_000),
  mentions: z.array(uuid).optional(),
});

export const CreateLinkRequest = z.object({
  type: IssueLinkType,
  target_issue_key: z.string().min(3).max(24),
});

export const ListIssuesQuery = z.object({
  query: z.string().optional(),
  projectId: uuid.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const IssueSearchRequest = z.object({
  query: IssueQuerySchema,
  cursor: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// --- sprints ----------------------------------------------------------------

export const CreateSprintRequest = z.object({
  project_id: uuid,
  name: z.string().min(1).max(120),
  goal: z.string().max(1000).default(''),
  start_date: isoDateTime.nullable().default(null),
  end_date: isoDateTime.nullable().default(null),
});

export const UpdateSprintRequest = z.object({
  name: z.string().min(1).max(120).optional(),
  goal: z.string().max(1000).optional(),
  start_date: isoDateTime.nullable().optional(),
  end_date: isoDateTime.nullable().optional(),
  state: SprintState.optional(),
});

export const CompleteSprintRequest = z.object({
  /** Where incomplete issues go: a sprint id, or null for the backlog. */
  move_incomplete_to: uuid.nullable().default(null),
});

// --- filters, admin ---------------------------------------------------------

export const SaveFilterRequest = z.object({
  name: z.string().min(1).max(120),
  project_id: uuid.nullable().default(null),
  query: IssueQuerySchema,
  columns: z.array(z.string()).default([]),
  shared: z.boolean().default(false),
});

export const InviteUserRequest = z.object({
  email: z.string().email(),
  display_name: z.string().min(1).max(120),
  role_id: uuid,
});

export const BulkInviteRequest = z.object({
  csv: z.string().min(1).max(200_000),
  role_id: uuid,
});

export const UpdateUserRequest = z.object({
  display_name: z.string().min(1).max(120).optional(),
  status: z.enum(['active', 'deactivated']).optional(),
  role_id: uuid.optional(),
  timezone: z.string().optional(),
  reassign_issues_to: uuid.nullable().optional(),
});

export const UpdateTenantRequest = z.object({
  name: z.string().min(1).max(120).optional(),
  logo_url: z.string().nullable().optional(),
});
export type UpdateTenantRequest = z.infer<typeof UpdateTenantRequest>;

export const UpsertRoleRequest = z.object({
  key: z.string().min(1).max(60).optional(),
  name: z.string().min(1).max(80),
  description: z.string().max(500).default(''),
  permissions: z.array(z.enum(PERMISSION_KEYS)),
});

export const AuditQuery = z.object({
  entity: z.string().optional(),
  entityId: z.string().optional(),
  actorId: uuid.optional(),
  field: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const NotificationReadRequest = z.object({
  ids: z.array(uuid).optional(),
  all: z.boolean().default(false),
});
