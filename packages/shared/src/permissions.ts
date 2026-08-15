/**
 * Permission keys are the single vocabulary of authorisation. Server enforcement is
 * non-negotiable; the client imports the same helpers only to disable or explain controls.
 */

export const PERMISSION_KEYS = [
  'project.view',
  'project.create',
  'project.edit',
  'project.archive',
  'project.delete',
  'project.members.manage',
  'workflow.edit',
  'issuetype.manage',
  'issue.view',
  'issue.create',
  'issue.edit.own',
  'issue.edit.any',
  'issue.delete',
  'issue.transition',
  'issue.assign',
  'issue.rank',
  'issue.link',
  'issue.clone',
  'issue.move',
  'comment.create',
  'comment.edit.own',
  'comment.edit.any',
  'comment.delete.own',
  'comment.delete.any',
  'sprint.manage',
  'sprint.start',
  'sprint.complete',
  'filter.save',
  'filter.share',
  'admin.users.manage',
  'admin.roles.manage',
  'admin.tenant.edit',
  'admin.audit.view',
  'admin.export',
] as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(PERMISSION_KEYS);

export function isPermissionKey(value: string): value is PermissionKey {
  return PERMISSION_SET.has(value);
}

/** Human-readable labels, used by the "why is this disabled" tooltip and the role matrix. */
export const PERMISSION_LABELS: Record<PermissionKey, string> = {
  'project.view': 'View project',
  'project.create': 'Create projects',
  'project.edit': 'Edit project settings',
  'project.archive': 'Archive project',
  'project.delete': 'Delete project',
  'project.members.manage': 'Manage project members',
  'workflow.edit': 'Edit workflow',
  'issuetype.manage': 'Manage issue types',
  'issue.view': 'View issues',
  'issue.create': 'Create issues',
  'issue.edit.own': 'Edit own issues',
  'issue.edit.any': 'Edit any issue',
  'issue.delete': 'Delete issues',
  'issue.transition': 'Transition issues',
  'issue.assign': 'Assign issues',
  'issue.rank': 'Rank issues',
  'issue.link': 'Link issues',
  'issue.clone': 'Clone issues',
  'issue.move': 'Move issues between projects',
  'comment.create': 'Comment',
  'comment.edit.own': 'Edit own comments',
  'comment.edit.any': 'Edit any comment',
  'comment.delete.own': 'Delete own comments',
  'comment.delete.any': 'Delete any comment',
  'sprint.manage': 'Manage sprints',
  'sprint.start': 'Start sprints',
  'sprint.complete': 'Complete sprints',
  'filter.save': 'Save filters',
  'filter.share': 'Share filters',
  'admin.users.manage': 'Manage users',
  'admin.roles.manage': 'Manage roles',
  'admin.tenant.edit': 'Edit organisation profile',
  'admin.audit.view': 'View audit log',
  'admin.export': 'Export data',
};

/** Grouping drives the layout of the role permission grid. */
export const PERMISSION_GROUPS: { label: string; keys: PermissionKey[] }[] = [
  {
    label: 'Projects',
    keys: [
      'project.view',
      'project.create',
      'project.edit',
      'project.archive',
      'project.delete',
      'project.members.manage',
    ],
  },
  { label: 'Configuration', keys: ['workflow.edit', 'issuetype.manage'] },
  {
    label: 'Issues',
    keys: [
      'issue.view',
      'issue.create',
      'issue.edit.own',
      'issue.edit.any',
      'issue.delete',
      'issue.transition',
      'issue.assign',
      'issue.rank',
      'issue.link',
      'issue.clone',
      'issue.move',
    ],
  },
  {
    label: 'Comments',
    keys: [
      'comment.create',
      'comment.edit.own',
      'comment.edit.any',
      'comment.delete.own',
      'comment.delete.any',
    ],
  },
  { label: 'Sprints', keys: ['sprint.manage', 'sprint.start', 'sprint.complete'] },
  { label: 'Filters', keys: ['filter.save', 'filter.share'] },
  {
    label: 'Administration',
    keys: [
      'admin.users.manage',
      'admin.roles.manage',
      'admin.tenant.edit',
      'admin.audit.view',
      'admin.export',
    ],
  },
];

export const SYSTEM_ROLE_KEYS = ['org_admin', 'project_lead', 'member', 'contributor', 'viewer'] as const;
export type SystemRoleKey = (typeof SYSTEM_ROLE_KEYS)[number];

const MEMBER_PERMISSIONS: PermissionKey[] = [
  'project.view',
  'issue.view',
  'issue.create',
  'issue.edit.own',
  'issue.edit.any',
  'issue.transition',
  'issue.assign',
  'issue.rank',
  'issue.link',
  'issue.clone',
  'comment.create',
  'comment.edit.own',
  'comment.delete.own',
  'filter.save',
  'filter.share',
];

const PROJECT_LEAD_PERMISSIONS: PermissionKey[] = [
  ...MEMBER_PERMISSIONS,
  'project.edit',
  'project.archive',
  'project.members.manage',
  'workflow.edit',
  'issuetype.manage',
  'issue.delete',
  'issue.move',
  'comment.edit.any',
  'comment.delete.any',
  'sprint.manage',
  'sprint.start',
  'sprint.complete',
];

export const SYSTEM_ROLES: {
  key: SystemRoleKey;
  name: string;
  description: string;
  permissions: PermissionKey[];
}[] = [
  {
    key: 'org_admin',
    name: 'Org Admin',
    description: 'Everything within the organisation: users, roles, projects, workflows, audit log, export.',
    permissions: [...PERMISSION_KEYS],
  },
  {
    key: 'project_lead',
    name: 'Project Lead',
    description:
      'Full control of assigned projects: settings, workflow, issue types, members, sprints, all issue actions.',
    permissions: PROJECT_LEAD_PERMISSIONS,
  },
  {
    key: 'member',
    name: 'Member',
    description:
      'Create, edit, transition, assign, rank, link and comment on issues in projects they belong to.',
    permissions: MEMBER_PERMISSIONS,
  },
  {
    key: 'contributor',
    name: 'Contributor',
    description:
      'Create issues and comment; edit only issues they reported; read everything else in the project.',
    permissions: [
      'project.view',
      'issue.view',
      'issue.create',
      'issue.edit.own',
      'comment.create',
      'comment.edit.own',
      'comment.delete.own',
      'filter.save',
    ],
  },
  {
    key: 'viewer',
    name: 'Viewer',
    description: 'Read-only. Every mutating control is rendered but disabled and explains itself.',
    permissions: ['project.view', 'issue.view'],
  },
];

/**
 * A user's effective permissions in a project are the union of their org-wide role and
 * their project-specific role. `projectId: null` asks for org-wide permissions only.
 */
export interface ResolvedGrant {
  /** null = org-wide membership */
  projectId: string | null;
  permissions: readonly string[];
  roleKey: string;
}

export interface EffectiveAccess {
  permissions: Set<PermissionKey>;
  roleKeys: Set<string>;
}

export function resolveEffectiveAccess(
  grants: readonly ResolvedGrant[],
  projectId: string | null,
): EffectiveAccess {
  const permissions = new Set<PermissionKey>();
  const roleKeys = new Set<string>();
  for (const grant of grants) {
    const applies = grant.projectId === null || (projectId !== null && grant.projectId === projectId);
    if (!applies) continue;
    roleKeys.add(grant.roleKey);
    for (const key of grant.permissions) {
      if (isPermissionKey(key)) permissions.add(key);
    }
  }
  return { permissions, roleKeys };
}

export function hasPermission(access: EffectiveAccess, key: PermissionKey): boolean {
  return access.permissions.has(key);
}

/** The message a disabled control shows. Never let a control fail silently. */
export function permissionDeniedReason(key: PermissionKey, projectKey?: string): string {
  const scope = projectKey ? `in ${projectKey}` : 'in this organisation';
  return `Requires ${key} ${scope}`;
}

/** Nobody can grant a permission they do not themselves hold. */
export function unGrantablePermissions(
  granterPermissions: ReadonlySet<PermissionKey>,
  requested: readonly string[],
): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const key of requested) {
    if (isPermissionKey(key) && !granterPermissions.has(key)) out.push(key);
  }
  return out;
}
