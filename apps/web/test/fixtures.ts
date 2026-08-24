import type { IssueView, User } from '@ttms/shared';

/** A complete IssueView, so a test only states the fields it is actually about. */
export function anIssue(over: Partial<IssueView> = {}): IssueView {
  return {
    id: 'issue-1',
    tenant_id: 'tenant-1',
    project_id: 'project-1',
    key: 'OPS-1',
    type_id: 'type-1',
    summary: 'Storage hardening',
    description: '',
    status_id: 'status-1',
    resolution: null,
    priority: 'medium',
    assignee_id: null,
    reporter_id: 'user-1',
    sprint_id: null,
    parent_id: null,
    epic_id: null,
    story_points: null,
    original_estimate_min: null,
    labels: [],
    components: [],
    due_date: null,
    rank: 'm',
    created_at: '2026-08-01T09:00:00.000Z',
    updated_at: '2026-08-10T09:00:00.000Z',
    resolved_at: null,
    watchers: [],
    alias_keys: [],
    type_name: 'Task',
    type_icon_key: 'square',
    type_is_epic: false,
    type_is_subtask: false,
    status_name: 'Open',
    status_category: 'todo',
    project_key: 'OPS',
    assignee_name: null,
    reporter_name: 'Ada Lovelace',
    epic_key: null,
    parent_key: null,
    subtask_count: 0,
    subtask_done_count: 0,
    comment_count: 0,
    ...over,
  } as IssueView;
}

export function aUser(over: Partial<User> = {}): User {
  return {
    id: 'user-1',
    tenant_id: 'tenant-1',
    email: 'ada@example.com',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    timezone: 'UTC',
    locale: 'en',
    status: 'active',
    last_login_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    ...over,
  } as User;
}
