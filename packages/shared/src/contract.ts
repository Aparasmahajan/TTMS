import { z } from 'zod';
import {
  AuditEntry,
  Comment,
  Issue,
  IssueLink,
  IssueLinkType,
  IssueType,
  IssueView,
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
} from './domain.js';
import {
  AcceptInviteRequest,
  AddMemberRequest,
  AuditQuery,
  BulkInviteRequest,
  BulkIssueRequest,
  BulkIssueResponse,
  CloneIssueRequest,
  CompleteSprintRequest,
  CreateCommentRequest,
  CreateIssueRequest,
  CreateLinkRequest,
  CreateProjectRequest,
  CreateSprintRequest,
  InviteUserRequest,
  ListIssuesQuery,
  LoginRequest,
  LoginResponse,
  MeResponse,
  MoveIssueRequest,
  NotificationReadRequest,
  PutWorkflowRequest,
  RankIssueRequest,
  SaveFilterRequest,
  TransitionIssueRequest,
  UpdateCommentRequest,
  UpdateIssueRequest,
  UpdateProjectRequest,
  UpdateTenantRequest,
  UpdateSprintRequest,
  UpdateUserRequest,
  UpsertRoleRequest,
} from './api.js';

/**
 * The route table: one declaration of the HTTP surface (§11), read by two things that
 * must not drift apart —
 *
 *   1. `npm run contracts:emit`, which turns it into `contracts/openapi.yaml`;
 *   2. the contract test suite, which validates a *running* implementation against it.
 *
 * That is what makes the phase-two swap provable rather than asserted: point the suite
 * at the Java service, or at a Prism mock of the emitted document, and the same
 * assertions have to hold.
 *
 * The schemas here are the response *data* — the `{ data, meta }` envelope is added
 * once, in `envelopeOf`, because every response carries it.
 */

// ---------------------------------------------------------------------------
// Response shapes that only exist as a bundle for one screen
// ---------------------------------------------------------------------------

/** Anything the workbook may add later must not fail an older client. */
const loose = <T extends z.ZodRawShape>(shape: T) => z.object(shape).passthrough();

export const DeletedResponse = z.object({ deleted: z.boolean() });

/** A membership as the members list shows it: who, and what the role grants them. */
export const ProjectMemberView = loose({
  membership_id: z.string(),
  user: User.nullable(),
  role: Role.nullable(),
});

export const ProjectBundle = loose({
  project: Project,
  statuses: z.array(Status),
  issueTypes: z.array(IssueType),
  members: z.array(ProjectMemberView),
});

export const WorkflowResponse = loose({
  statuses: z.array(Status),
  transitions: z.array(Transition),
});

export const BoardResponse = loose({
  project: Project,
  statuses: z.array(Status),
  issueTypes: z.array(IssueType),
  sprints: z.array(Sprint),
  activeSprintId: z.string().nullable(),
  scopedSprintId: z.string().nullable(),
  issues: z.array(IssueView),
  people: z.array(User),
  allUsers: z.array(User),
  permissions: z.array(z.string()),
});

export const BacklogResponse = loose({
  project: Project,
  issues: z.array(IssueView),
  statuses: z.array(Status),
  issueTypes: z.array(IssueType),
  permissions: z.array(z.string()),
});

/**
 * A link as the issue at *one end* of it sees it: one row read from two directions, so
 * the type is flipped to its inverse for the target and the other issue comes with it.
 */
export const IssueLinkView = loose({
  id: z.string(),
  type: IssueLinkType,
  issue: Issue.nullable(),
});

export const IssueDetailResponse = loose({
  issue: IssueView,
  transitions: z.array(
    loose({
      to_status_id: z.string(),
      name: z.string(),
      category: z.string(),
      requiredFields: z.array(z.string()),
    }),
  ),
  blockedTransitions: z.array(
    loose({ to_status_id: z.string().nullable(), name: z.string(), reason: z.string() }),
  ),
  comments: z.array(Comment),
  links: z.array(IssueLinkView),
  activity: z.array(AuditEntry),
  subtasks: z.array(IssueView),
  statuses: z.array(Status),
  issueTypes: z.array(IssueType),
  sprints: z.array(Sprint),
});

export const SearchResponse = loose({
  issues: z.array(IssueView),
  projects: z.array(Project),
  people: z.array(User),
});

export const ReportsResponse = loose({
  sprints: z.array(Sprint),
  selectedSprintId: z.string().nullable(),
  burndown: loose({
    sprintName: z.string(),
    points: z.array(loose({ date: z.string(), remaining: z.number(), ideal: z.number() })),
  }).nullable(),
  velocity: z.array(
    loose({
      sprintId: z.string(),
      sprintName: z.string(),
      committed: z.number(),
      completed: z.number(),
    }),
  ),
  cumulativeFlow: z.array(loose({ date: z.string(), counts: z.record(z.number()) })),
  /** The window the server actually used, which is not always the one that was asked for. */
  cumulativeFlowDays: z.number().int().positive(),
  epics: z.array(loose({ id: z.string(), key: z.string(), summary: z.string(), done: z.boolean() })),
  selectedEpicId: z.string().nullable(),
  epicBurndown: loose({
    epicId: z.string(),
    epicKey: z.string(),
    epicSummary: z.string(),
    /** `issues` when nothing under the epic is estimated, so a points chart would be flat at zero. */
    unit: z.enum(['points', 'issues']),
    points: z.array(loose({ date: z.string(), total: z.number(), remaining: z.number() })),
  }).nullable(),
});

export const NotificationView = Notification.extend({
  issue_key: z.string().nullable(),
  actor_name: z.string().nullable(),
});

export const AuditEntryView = AuditEntry.extend({ actor_name: z.string() });

/** A user as the administration screen lists them: the row, plus what they can reach. */
export const AdminUserView = User.extend({
  org_role: Role.nullable(),
  project_count: z.number().int().nonnegative(),
});

export const SwitchTenantResponse = loose({
  tenant: loose({ id: z.string(), name: z.string(), slug: z.string() }),
  user: loose({ id: z.string(), email: z.string(), display_name: z.string(), tenant_id: z.string() }),
  expiresIn: z.number(),
});

export const RefreshResponse = loose({ expiresIn: z.number() });

/**
 * The whole organisation in one document (§8.11). Not enveloped: it is downloaded as a
 * file, and a backup wrapped in `{ data }` is a backup of the wrapper.
 */
export const TenantExport = loose({
  exported_at: z.string(),
  tenant: Tenant.nullable(),
  projects: z.array(Project),
  users: z.array(User),
  roles: z.array(Role),
  memberships: z.array(z.unknown()),
  issues: z.array(Issue),
  sprints: z.array(Sprint),
  comments: z.array(Comment),
  links: z.array(IssueLink),
});

// ---------------------------------------------------------------------------
// The table
// ---------------------------------------------------------------------------

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

export interface RouteDefinition {
  method: HttpMethod;
  /** OpenAPI-style path with {braces}, which is also how it is documented. */
  path: string;
  operationId: string;
  summary: string;
  tag: string;
  /** False only for the handful of calls that run before there is a session. */
  auth: boolean;
  query?: z.ZodTypeAny;
  request?: z.ZodTypeAny;
  /** The `data` member of the response envelope — or the whole body when `enveloped` is false. */
  response: z.ZodTypeAny;
  /**
   * False for the one kind of answer that is not `{ data, meta }`: a download. The export
   * is saved to a file and a file wrapped in an envelope is the wrong file.
   */
  enveloped?: boolean;
  successStatus?: number;
  /** Beyond the always-possible 401/500. */
  errors?: number[];
}

export const ROUTES: RouteDefinition[] = [
  // --- auth ---------------------------------------------------------------
  {
    method: 'post', path: '/auth/login', operationId: 'login', tag: 'auth', auth: false,
    summary: 'Sign in. Answers a tenant chooser when the email exists in more than one organisation.',
    request: LoginRequest, response: LoginResponse, errors: [401, 403],
  },
  {
    method: 'post', path: '/auth/refresh', operationId: 'refreshSession', tag: 'auth', auth: false,
    summary: 'Rotate the refresh token and issue a new access token.',
    response: RefreshResponse, errors: [401],
  },
  {
    method: 'post', path: '/auth/logout', operationId: 'logout', tag: 'auth', auth: false,
    summary: 'Drop the session and clear its cookies. Answers the same either way.',
    response: loose({ ok: z.boolean() }),
  },
  {
    method: 'post', path: '/auth/accept-invite', operationId: 'acceptInvite', tag: 'auth', auth: false,
    summary: 'Set a password against a signed invitation token, and sign in with it.',
    request: AcceptInviteRequest, response: LoginResponse, errors: [422],
  },
  {
    method: 'post', path: '/auth/switch-tenant', operationId: 'switchTenant', tag: 'auth', auth: true,
    summary: 'Move the session to another organisation the same account belongs to, without a second sign-in.',
    request: z.object({ tenant_id: z.string().uuid() }), response: SwitchTenantResponse, errors: [403, 422],
  },
  {
    method: 'get', path: '/me', operationId: 'getMe', tag: 'session', auth: true,
    summary: 'The signed-in user, their organisations, and their effective permissions per project.',
    response: MeResponse,
  },

  // --- projects -----------------------------------------------------------
  {
    method: 'get', path: '/projects', operationId: 'listProjects', tag: 'projects', auth: true,
    summary: 'Every project the caller can view.',
    query: z.object({ includeArchived: z.string().optional() }),
    response: z.array(Project),
  },
  {
    method: 'post', path: '/projects', operationId: 'createProject', tag: 'projects', auth: true,
    summary: 'Create a project, seeded with the default workflow.',
    request: CreateProjectRequest, response: Project, successStatus: 201, errors: [403, 422],
  },
  {
    method: 'get', path: '/projects/{id}', operationId: 'getProject', tag: 'projects', auth: true,
    summary: 'A project with its statuses, issue types and members.',
    response: ProjectBundle, errors: [403, 404],
  },
  {
    method: 'patch', path: '/projects/{id}', operationId: 'updateProject', tag: 'projects', auth: true,
    summary: 'Update a project. A key rename rewrites every issue key in one queued job.',
    request: UpdateProjectRequest, response: Project, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/projects/{id}', operationId: 'deleteProject', tag: 'projects', auth: true,
    summary: 'Delete a project and everything in it.',
    response: DeletedResponse, errors: [403, 404],
  },
  {
    method: 'get', path: '/projects/{id}/workflow', operationId: 'getWorkflow', tag: 'projects', auth: true,
    summary: 'The statuses and transitions that drive the board and the status control.',
    response: WorkflowResponse, errors: [403, 404],
  },
  {
    method: 'put', path: '/projects/{id}/workflow', operationId: 'putWorkflow', tag: 'projects', auth: true,
    summary: 'Replace the workflow. A status still in use cannot be removed without a remap.',
    request: PutWorkflowRequest, response: WorkflowResponse, errors: [403, 404, 422],
  },
  {
    method: 'get', path: '/projects/{id}/members', operationId: 'listMembers', tag: 'projects', auth: true,
    summary: 'Project members, each with the user and the role the membership grants.',
    response: z.array(ProjectMemberView), errors: [403, 404],
  },
  {
    method: 'post', path: '/projects/{id}/members', operationId: 'addMember', tag: 'projects', auth: true,
    summary: 'Add a member, or change the role of one already there.',
    request: AddMemberRequest, response: Membership, successStatus: 201, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/projects/{id}/members', operationId: 'removeMember', tag: 'projects', auth: true,
    summary: 'Remove a membership by its id. The last project lead cannot be removed.',
    query: z.object({ membershipId: z.string().uuid() }),
    response: loose({ removed: z.boolean() }), errors: [403, 404, 422],
  },

  // --- issues -------------------------------------------------------------
  {
    method: 'get', path: '/issues', operationId: 'listIssues', tag: 'issues', auth: true,
    summary: 'Issues matching a query, cursor-paginated.',
    query: ListIssuesQuery, response: z.array(IssueView),
  },
  {
    method: 'post', path: '/issues', operationId: 'createIssue', tag: 'issues', auth: true,
    summary: 'Create an issue. The key comes from the project counter, never from a row count.',
    request: CreateIssueRequest, response: Issue, successStatus: 201, errors: [403, 422],
  },
  {
    method: 'get', path: '/issues/{idOrKey}', operationId: 'getIssue', tag: 'issues', auth: true,
    summary: 'Everything the detail screen needs in one round trip.',
    response: IssueDetailResponse, errors: [403, 404],
  },
  {
    method: 'patch', path: '/issues/{idOrKey}', operationId: 'updateIssue', tag: 'issues', auth: true,
    summary:
      'Update an issue. Carries the known updated_at: a mismatch answers 409 with the current row, and a row deleted underneath the caller answers 410.',
    request: UpdateIssueRequest, response: IssueView, errors: [403, 404, 409, 410, 422],
  },
  {
    method: 'delete', path: '/issues/{idOrKey}', operationId: 'deleteIssue', tag: 'issues', auth: true,
    summary: 'Delete an issue. Sub-tasks go with it; epic children are detached.',
    response: DeletedResponse, errors: [403, 404],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/transition', operationId: 'transitionIssue', tag: 'issues', auth: true,
    summary: 'Move an issue through the workflow, with the transition\'s required fields.',
    request: TransitionIssueRequest, response: IssueView, errors: [403, 404, 409, 410, 422],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/rank', operationId: 'rankIssue', tag: 'issues', auth: true,
    summary: 'Move a card between or within columns. One row is written, not a renumbered column.',
    request: RankIssueRequest, response: IssueView, errors: [403, 404, 409],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/move', operationId: 'moveIssue', tag: 'issues', auth: true,
    summary: 'Move an issue to another project. The old key is kept as an alias.',
    request: MoveIssueRequest, response: IssueView, errors: [403, 404, 422],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/clone', operationId: 'cloneIssue', tag: 'issues', auth: true,
    summary: 'Clone an issue, optionally with its sub-tasks and links.',
    request: CloneIssueRequest, response: IssueView, successStatus: 201, errors: [403, 404],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/watch', operationId: 'watchIssue', tag: 'issues', auth: true,
    summary: 'Start or stop watching an issue.',
    request: z.object({ watching: z.boolean() }), response: IssueView, errors: [403, 404],
  },
  {
    method: 'get', path: '/issues/{idOrKey}/comments', operationId: 'listComments', tag: 'issues', auth: true,
    summary: 'The comment thread, oldest first.',
    response: z.array(Comment), errors: [403, 404],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/comments', operationId: 'createComment', tag: 'issues', auth: true,
    summary: 'Add a comment. @mentions notify the people named.',
    request: CreateCommentRequest, response: Comment, successStatus: 201, errors: [403, 404, 422],
  },
  {
    method: 'get', path: '/issues/{idOrKey}/links', operationId: 'listLinks', tag: 'issues', auth: true,
    summary: 'The issues linked to this one, each with the link type read from this end.',
    response: z.array(IssueLinkView), errors: [403, 404],
  },
  {
    method: 'post', path: '/issues/{idOrKey}/links', operationId: 'createLink', tag: 'issues', auth: true,
    summary: 'Link two issues. The inverse link is written at the same time.',
    request: CreateLinkRequest, response: IssueLink, successStatus: 201, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/issues/{idOrKey}/links', operationId: 'deleteLink', tag: 'issues', auth: true,
    summary: 'Remove a link and its inverse.',
    query: z.object({ linkId: z.string().uuid() }),
    response: DeletedResponse, errors: [403, 404],
  },
  {
    method: 'post', path: '/issues/bulk', operationId: 'bulkIssues', tag: 'issues', auth: true,
    summary: 'Apply one action to many issues, reporting per-issue failures rather than failing the batch.',
    request: BulkIssueRequest, response: BulkIssueResponse, errors: [403, 422],
  },

  // --- comments -----------------------------------------------------------
  {
    method: 'patch', path: '/comments/{id}', operationId: 'updateComment', tag: 'comments', auth: true,
    summary: 'Edit a comment. The thread keeps the original timestamp and shows it as edited.',
    request: UpdateCommentRequest, response: Comment, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/comments/{id}', operationId: 'deleteComment', tag: 'comments', auth: true,
    summary: 'Soft-delete a comment; the thread keeps its shape.',
    response: DeletedResponse, errors: [403, 404],
  },

  // --- boards, backlog, reports -------------------------------------------
  {
    method: 'get', path: '/boards/{projectId}', operationId: 'getBoard', tag: 'boards', auth: true,
    summary: 'The board: columns from the project statuses, scoped to a sprint when agile is on.',
    query: z.object({ sprintId: z.string().optional() }),
    response: BoardResponse, errors: [403, 404],
  },
  {
    method: 'get', path: '/backlog/{projectId}', operationId: 'getBacklog', tag: 'boards', auth: true,
    summary: 'The backlog and its sprint sections.',
    response: BacklogResponse, errors: [403, 404],
  },
  {
    method: 'get', path: '/reports/{projectId}', operationId: 'getReports', tag: 'reports', auth: true,
    summary: 'Sprint burndown, epic burndown, velocity and cumulative-flow series. Agile projects only.',
    query: z.object({
      sprintId: z.string().optional(),
      /** Which epic the epic burndown is scoped to. Defaults to the first unfinished one. */
      epicId: z.string().optional(),
      /** Cumulative-flow window: 7, 14, 30 (the default), 60 or 90. */
      days: z.enum(['7', '14', '30', '60', '90']).optional(),
    }),
    response: ReportsResponse, errors: [403, 404, 422],
  },

  // --- sprints ------------------------------------------------------------
  {
    method: 'get', path: '/sprints', operationId: 'listSprints', tag: 'sprints', auth: true,
    summary: 'Sprints for a project.',
    query: z.object({ projectId: z.string().uuid() }),
    response: z.array(Sprint), errors: [403],
  },
  {
    method: 'post', path: '/sprints', operationId: 'createSprint', tag: 'sprints', auth: true,
    summary: 'Create a sprint. It starts planned; issues are added to it from the backlog.',
    request: CreateSprintRequest, response: Sprint, successStatus: 201, errors: [403, 422],
  },
  {
    method: 'patch', path: '/sprints/{id}', operationId: 'updateSprint', tag: 'sprints', auth: true,
    summary: 'Rename a sprint, or change its dates or goal.',
    request: UpdateSprintRequest, response: Sprint, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/sprints/{id}', operationId: 'deleteSprint', tag: 'sprints', auth: true,
    summary: 'Delete a sprint. Its issues return to the backlog.',
    response: DeletedResponse, errors: [403, 404, 422],
  },
  {
    method: 'post', path: '/sprints/{id}/start', operationId: 'startSprint', tag: 'sprints', auth: true,
    summary: 'Start a sprint. Refused when another is active unless parallel sprints are enabled.',
    request: z.object({}).passthrough(), response: Sprint, errors: [403, 404, 422],
  },
  {
    method: 'post', path: '/sprints/{id}/complete', operationId: 'completeSprint', tag: 'sprints', auth: true,
    summary: 'Complete a sprint, saying where incomplete issues go, and report how many moved.',
    request: CompleteSprintRequest,
    response: loose({ sprint: Sprint, movedIssueCount: z.number().int().nonnegative() }),
    errors: [403, 404, 422],
  },

  // --- filters, search, notifications --------------------------------------
  {
    method: 'get', path: '/filters', operationId: 'listFilters', tag: 'filters', auth: true,
    summary: 'Saved filters the caller owns or that were shared with them.',
    response: z.array(SavedFilter),
  },
  {
    method: 'post', path: '/filters', operationId: 'createFilter', tag: 'filters', auth: true,
    summary: 'Save a query as a named filter, private to the owner unless it is shared.',
    request: SaveFilterRequest, response: SavedFilter, successStatus: 201, errors: [403, 422],
  },
  {
    method: 'patch', path: '/filters/{id}', operationId: 'updateFilter', tag: 'filters', auth: true,
    summary: 'Rename, re-share or star a saved filter.',
    request: SaveFilterRequest.partial(), response: SavedFilter, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/filters/{id}', operationId: 'deleteFilter', tag: 'filters', auth: true,
    summary: 'Delete a saved filter.',
    response: DeletedResponse, errors: [403, 404],
  },
  {
    method: 'get', path: '/search', operationId: 'search', tag: 'search', auth: true,
    summary: 'Type-ahead over issue key, summary and description, plus projects and people.',
    query: z.object({ q: z.string(), limit: z.string().optional() }),
    response: SearchResponse,
  },
  {
    method: 'get', path: '/notifications', operationId: 'listNotifications', tag: 'notifications', auth: true,
    summary: 'In-app notifications, newest first, with an unread count in the envelope meta.',
    response: z.array(NotificationView),
  },
  {
    method: 'post', path: '/notifications/read', operationId: 'markNotificationsRead', tag: 'notifications', auth: true,
    summary: 'Mark one notification read, or all of them. Answers how many changed.',
    request: NotificationReadRequest, response: loose({ marked: z.number() }), errors: [422],
  },

  // --- administration -------------------------------------------------------
  {
    method: 'get', path: '/admin/users', operationId: 'listUsers', tag: 'admin', auth: true,
    summary: 'Every user in the organisation, with status, org role, project count and last sign-in.',
    response: z.array(AdminUserView), errors: [403],
  },
  {
    method: 'post', path: '/admin/users', operationId: 'inviteUser', tag: 'admin', auth: true,
    summary: 'Invite a user, or a batch of them from a CSV paste. One endpoint, two shapes.',
    request: z.union([InviteUserRequest, BulkInviteRequest]),
    // The single invite answers with the invited account and its signed link; the CSV
    // paste answers per row, because one bad address must not fail the other forty.
    response: z.union([
      loose({ user: User, inviteUrl: z.string() }),
      loose({
        invited: z.array(loose({ email: z.string(), inviteUrl: z.string() })),
        failed: z.array(loose({ email: z.string(), reason: z.string() })),
      }),
    ]),
    successStatus: 201, errors: [403, 422],
  },
  {
    method: 'patch', path: '/admin/users/{id}', operationId: 'updateUser', tag: 'admin', auth: true,
    summary: 'Change a role, deactivate, reactivate or force sign-out. The last active Org Admin is protected.',
    request: UpdateUserRequest, response: User, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/admin/users/{id}', operationId: 'signOutUser', tag: 'admin', auth: true,
    summary:
      'Force sign-out: every session for this account is revoked. Nobody is ever hard-deleted — deactivation is a status change through PATCH, and authorship is kept either way.',
    response: loose({ signedOut: z.boolean() }), errors: [403, 404, 422],
  },
  {
    method: 'get', path: '/admin/roles', operationId: 'listRoles', tag: 'admin', auth: true,
    summary: 'Roles and their permission sets.',
    response: z.array(Role), errors: [403],
  },
  {
    method: 'post', path: '/admin/roles', operationId: 'createRole', tag: 'admin', auth: true,
    summary: 'Create a role. Nobody can grant a permission they do not hold.',
    request: UpsertRoleRequest, response: Role, successStatus: 201, errors: [403, 422],
  },
  {
    method: 'patch', path: '/admin/roles/{id}', operationId: 'updateRole', tag: 'admin', auth: true,
    summary: 'Edit a role. System roles cannot be edited, only copied.',
    request: UpsertRoleRequest.partial(), response: Role, errors: [403, 404, 422],
  },
  {
    method: 'delete', path: '/admin/roles/{id}', operationId: 'deleteRole', tag: 'admin', auth: true,
    summary: 'Delete a role. One somebody still holds answers 409 and offers reassignment first.',
    response: DeletedResponse, errors: [403, 404, 409, 422],
  },
  {
    method: 'patch', path: '/admin/tenant', operationId: 'updateTenant', tag: 'admin', auth: true,
    summary: 'Rename the organisation or change its logo. The slug and the plan are not editable.',
    request: UpdateTenantRequest, response: Tenant, errors: [403, 422],
  },
  {
    method: 'get', path: '/admin/audit', operationId: 'listAudit', tag: 'admin', auth: true,
    summary:
      'The audit log, filterable by entity, actor, field and date range, cursor-paginated. With format=csv the same rows come back as text/csv rather than as the envelope.',
    query: AuditQuery.extend({ format: z.enum(['csv']).optional() }),
    response: z.array(AuditEntryView), errors: [403],
  },
  {
    method: 'get', path: '/admin/export', operationId: 'exportTenant', tag: 'admin', auth: true,
    summary: 'Everything in the organisation as one JSON document, for backup or migration.',
    response: TenantExport, enveloped: false, errors: [403],
  },
];

/** Wraps a data schema in the envelope every response carries. */
export function envelopeOf(data: z.ZodTypeAny) {
  return z.object({
    data,
    meta: z
      .object({})
      .passthrough()
      .optional(),
  });
}

export function findRoute(method: HttpMethod, path: string): RouteDefinition | undefined {
  return ROUTES.find((route) => route.method === method && route.path === path);
}
