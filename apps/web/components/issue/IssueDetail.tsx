'use client';

import { forwardRef, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AuditEntry,
  Comment,
  IssueLinkType,
  IssuePriority,
  IssueType,
  IssueView,
  Sprint,
  Status,
  User,
} from '@ttms/shared';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { draftKey, usePersistentDraft } from '@/lib/client/drafts';
import { isTypingTarget, useMe, usePermissions } from '@/lib/client/hooks';
import { Markdown } from '@/lib/client/markdown';
import { toast, useTransientStore } from '@/lib/client/stores';
import { rememberIssue } from '@/components/shell/TopBar';
import { AssigneePicker } from '@/components/issue/AssigneePicker';
import { ConflictBanner } from '@/components/issue/ConflictBanner';
import { browseHref, parseResultSet, useResultSetKeys } from '@/lib/client/result-set';
import {
  Avatar,
  ErrorState,
  GuardedButton,
  Icon,
  Modal,
  ProgressBar,
  SkeletonRows,
  TypeMarker,
  formatDate,
  formatRelative,
} from '@/components/primitives';

interface IssueDetailData {
  issue: IssueView;
  transitions: { to_status_id: string; name: string; category: string; requiredFields: string[] }[];
  blockedTransitions: { to_status_id: string | null; name: string; reason: string }[];
  comments: Comment[];
  links: { id: string; type: IssueLinkType; issue: IssueView | null }[];
  activity: AuditEntry[];
  subtasks: IssueView[];
  statuses: Status[];
  issueTypes: IssueType[];
  sprints: Sprint[];
}

const LINK_LABELS: Record<IssueLinkType, string> = {
  blocks: 'blocks',
  is_blocked_by: 'is blocked by',
  relates_to: 'relates to',
  duplicates: 'duplicates',
  is_duplicated_by: 'is duplicated by',
};

/**
 * The issue screen. Rendered both as a full route and as a modal over the board; the
 * only difference is the chrome around it.
 *
 * Every field is inline-editable and saves on blur with an optimistic update. Each save
 * carries the row's known updated_at, so a concurrent edit produces a non-destructive
 * conflict banner rather than a silent overwrite.
 */
export function IssueDetail({ issueKey, compact = false }: { issueKey: string; compact?: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { data: me } = useMe();
  const openCreate = useTransientStore((state) => state.openCreateModal);

  // Where this issue was opened from, so previous/next walks the same ordering (§8.5).
  const resultSet = useMemo(() => parseResultSet(searchParams), [searchParams]);
  const { keys: resultKeys, isLoading: resultLoading } = useResultSetKeys(resultSet);
  const position = resultKeys.findIndex((key) => key.toUpperCase() === issueKey.toUpperCase());
  const previousKey = position > 0 ? (resultKeys[position - 1] ?? null) : null;
  const nextKey = position >= 0 && position < resultKeys.length - 1 ? (resultKeys[position + 1] ?? null) : null;

  const queryKey = ['issue', issueKey];
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiGet<IssueDetailData>(`/issues/${encodeURIComponent(issueKey)}`, signal),
  });

  const issue = data?.issue;
  const permissions = usePermissions(issue?.project_id ?? null);
  const memberOptions = useMemberOptions(issue?.project_id);
  const [conflict, setConflict] = useState<{ current: IssueView; fields: string[] } | null>(null);
  const [activityFilter, setActivityFilter] = useState<'all' | 'comments' | 'history'>('all');
  const [linking, setLinking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const summaryRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  /** Keyed by the issue, so two tabs on two issues do not share one half-written comment. */
  const commentDraft = usePersistentDraft(draftKey(issueKey, 'comment'), '');

  useEffect(() => {
    if (issue) rememberIssue({ key: issue.key, summary: issue.summary });
  }, [issue]);

  const save = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      apiPatch<IssueView>(`/issues/${encodeURIComponent(issueKey)}`, {
        updated_at: issue?.updated_at,
        ...patch,
      }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<IssueDetailData>(queryKey);
      queryClient.setQueryData<IssueDetailData>(queryKey, (current) =>
        current ? { ...current, issue: { ...current.issue, ...patch } as IssueView } : current,
      );
      return { previous };
    },
    onError: (caught, _patch, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      if (caught instanceof ApiError && caught.code === 'conflict') {
        const payload = caught.conflict;
        if (payload?.current) {
          setConflict({ current: payload.current as unknown as IssueView, fields: payload.fields ?? [] });
          return;
        }
      }
      if (caught instanceof ApiError && caught.code === 'gone') {
        toast('This issue was deleted while you were working on it.', 'error');
        router.push('/issues');
        return;
      }
      toast(caught instanceof ApiError ? caught.message : 'That change was not saved.', 'error');
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['board'] });
    },
  });

  const transition = useMutation({
    mutationFn: (input: { to_status_id: string; resolution?: string | null }) =>
      apiPost<IssueView>(`/issues/${encodeURIComponent(issueKey)}/transition`, {
        updated_at: issue?.updated_at,
        ...input,
      }),
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Transition failed', 'error'),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['board'] });
    },
  });

  const comment = useMutation({
    mutationFn: (body: string) => apiPost<Comment>(`/issues/${encodeURIComponent(issueKey)}/comments`, { body }),
    onSuccess: () => {
      // Only a posted comment clears the draft: a refused one is still unsaved work.
      commentDraft.reset();
      void queryClient.invalidateQueries({ queryKey });
    },
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Comment not posted', 'error'),
  });

  // e edit summary · m comment · a assignee picker · i assign to me
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey) return;
      // Shortcuts belong to whatever is on top. A dialog over this screen — the create
      // modal, the assignee picker — owns the keyboard while it is open, so a copy of this
      // screen outside the topmost dialog stays quiet rather than acting on a keystroke
      // aimed at something else.
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog && rootRef.current && !dialog.contains(rootRef.current)) return;
      if (event.key === 'e') {
        event.preventDefault();
        summaryRef.current?.focus();
      } else if (event.key === 'm') {
        event.preventDefault();
        commentRef.current?.focus();
      } else if (event.key === 'a' && issue) {
        event.preventDefault();
        if (permissions.can('issue.assign')) setAssigning(true);
        else toast(permissions.reason('issue.assign') ?? 'Not permitted', 'error');
      } else if (event.key === 'i' && issue && me && permissions.can('issue.assign')) {
        event.preventDefault();
        save.mutate({ assignee_id: me.user.id });
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [issue, me, permissions, save]);

  const activity = useMemo(() => {
    if (!data) return [];
    const commentEvents = data.comments.map((entry) => ({
      kind: 'comment' as const,
      at: entry.created_at,
      comment: entry,
    }));
    const historyEvents = data.activity
      .filter((entry) => entry.action !== 'commented')
      .map((entry) => ({ kind: 'history' as const, at: entry.at, entry }));
    const merged = [...commentEvents, ...historyEvents].sort((a, b) => a.at.localeCompare(b.at));
    if (activityFilter === 'comments') return merged.filter((event) => event.kind === 'comment');
    if (activityFilter === 'history') return merged.filter((event) => event.kind === 'history');
    return merged;
  }, [data, activityFilter]);

  if (isLoading) {
    return (
      <div className={compact ? '' : 'page'}>
        <div className="skeleton" style={{ width: 160, height: 12, marginBottom: 'var(--space-5)' }} />
        <div className="skeleton" style={{ width: '70%', height: 20, marginBottom: 'var(--space-6)' }} />
        <SkeletonRows rows={6} columns={2} />
      </div>
    );
  }

  if (isError || !data || !issue) {
    const apiError = error instanceof ApiError ? error : null;
    return (
      <div className={compact ? '' : 'page'}>
        <ErrorState
          title={apiError?.code === 'gone' ? 'This issue has been deleted' : 'Could not load this issue'}
          body={apiError?.message ?? 'Unknown error.'}
          onRetry={apiError?.code === 'gone' ? undefined : () => void refetch()}
        />
      </div>
    );
  }

  const project = issue.project_key;
  const canEdit = permissions.can('issue.edit.any') || (permissions.can('issue.edit.own') && issue.reporter_id === me?.user.id);
  const editReason = canEdit ? null : permissions.reason('issue.edit.any');
  const agile = data.sprints.length > 0 || issue.story_points !== null;
  const watching = me ? issue.watchers.includes(me.user.id) : false;

  return (
    <div className={compact ? '' : 'page'} ref={rootRef}>
      {/* header */}
      <div className="row" style={{ marginBottom: 'var(--space-5)', flexWrap: 'wrap' }}>
        <Link href={`/projects/${project}/board`} className="meta">
          {project}
        </Link>
        <span className="meta">/</span>
        <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />
        <span className="mono">{issue.key}</span>

        {resultSet && (position >= 0 || resultLoading) && (
          <span className="row-tight" aria-label="Position in the list this issue was opened from">
            <button
              className="btn btn-sm btn-icon"
              disabled={!previousKey}
              title={previousKey ? `Previous: ${previousKey}` : 'This is the first in the list'}
              aria-label={previousKey ? `Previous issue, ${previousKey}` : 'No previous issue'}
              onClick={() => previousKey && router.push(browseHref(previousKey, resultSet))}
            >
              <Icon.ChevronLeft />
            </button>
            <span className="meta mono">
              {resultLoading ? '…' : `${position + 1} of ${resultKeys.length}`}
            </span>
            <button
              className="btn btn-sm btn-icon"
              disabled={!nextKey}
              title={nextKey ? `Next: ${nextKey}` : 'This is the last in the list'}
              aria-label={nextKey ? `Next issue, ${nextKey}` : 'No next issue'}
              onClick={() => nextKey && router.push(browseHref(nextKey, resultSet))}
            >
              <Icon.ChevronRight />
            </button>
          </span>
        )}

        <div className="spacer" />

        <button
          className="btn btn-sm"
          onClick={() => save.mutate({ watchers: watching ? issue.watchers.filter((id) => id !== me?.user.id) : [...issue.watchers, me?.user.id] })}
          aria-pressed={watching}
        >
          <Icon.Watch /> {watching ? 'Watching' : 'Watch'} ({issue.watchers.length})
        </button>
        <button
          className="btn btn-sm"
          onClick={() => {
            void navigator.clipboard?.writeText(`${window.location.origin}/browse/${issue.key}`);
            toast('Link copied', 'success');
          }}
        >
          <Icon.Link /> Share
        </button>
        <GuardedButton
          className="btn btn-sm"
          deniedReason={permissions.reason('issue.clone')}
          onClick={async () => {
            const clone = await apiPost<IssueView>(`/issues/${issue.key}/clone`, { include_subtasks: false, include_links: false });
            toast(`Cloned to ${clone.key}`, 'success', { label: 'Open', href: `/browse/${clone.key}` });
          }}
        >
          Clone
        </GuardedButton>
        <GuardedButton className="btn btn-sm" deniedReason={permissions.reason('issue.move')} onClick={() => setMoving(true)}>
          Move
        </GuardedButton>
        <GuardedButton
          className="btn btn-sm btn-danger"
          deniedReason={permissions.reason('issue.delete')}
          onClick={async () => {
            if (!confirm(`Delete ${issue.key}? Sub-tasks are deleted with it; epic children are detached.`)) return;
            await apiDelete(`/issues/${issue.key}`);
            toast(`${issue.key} deleted`, 'success');
            router.push(`/projects/${project}/board`);
          }}
        >
          Delete
        </GuardedButton>
      </div>

      {conflict && (
        <ConflictBanner
          conflict={conflict}
          mine={issue}
          onKeepMine={(fields) => {
            const patch: Record<string, unknown> = { updated_at: conflict.current.updated_at };
            for (const field of fields) patch[field] = (issue as unknown as Record<string, unknown>)[field];
            setConflict(null);
            save.mutate(patch);
          }}
          onTakeTheirs={() => {
            setConflict(null);
            void queryClient.invalidateQueries({ queryKey });
          }}
        />
      )}

      <div className="detail-layout">
        {/* ---------------------------------------------------------------- */}
        <div>
          <InlineTextarea
            ref={summaryRef}
            value={issue.summary}
            disabledReason={editReason}
            ariaLabel="Summary"
            className="wrap-anywhere"
            style={{ fontSize: 'var(--text-heading)', fontFamily: 'var(--font-heading)', fontWeight: 600 }}
            draftKey={draftKey(issue.key, 'summary')}
            onCommit={(value) => value !== issue.summary && save.mutate({ summary: value })}
          />

          <section style={{ marginTop: 'var(--space-6)' }}>
            <h4>Description</h4>
            <DescriptionEditor
              value={issue.description}
              disabledReason={editReason}
              draftKey={draftKey(issue.key, 'description')}
              onCommit={(value) => value !== issue.description && save.mutate({ description: value })}
            />
          </section>

          {/* subtasks */}
          <section style={{ marginTop: 'var(--space-7)' }}>
            <div className="row" style={{ marginBottom: 'var(--space-4)' }}>
              <h4 style={{ margin: 0 }}>Sub-tasks</h4>
              <div className="spacer" />
              <GuardedButton
                className="btn btn-sm"
                deniedReason={permissions.reason('issue.create')}
                onClick={() => openCreate({ projectId: issue.project_id, parentId: issue.id })}
              >
                <Icon.Plus /> Add
              </GuardedButton>
            </div>
            {data.subtasks.length === 0 ? (
              <p className="meta">None.</p>
            ) : (
              <>
                <div className="row" style={{ marginBottom: 'var(--space-4)' }}>
                  <ProgressBar
                    done={data.subtasks.filter((s) => s.status_category === 'done').length}
                    total={data.subtasks.length}
                    label="Sub-task progress"
                  />
                  <span className="meta">
                    {data.subtasks.filter((s) => s.status_category === 'done').length}/{data.subtasks.length}
                  </span>
                </div>
                <div className="panel">
                  {data.subtasks.map((subtask) => (
                    <div key={subtask.id} className="list-grid" style={{ gridTemplateColumns: '90px 1fr 120px 24px' }}>
                      <Link className="mono meta" href={`/browse/${subtask.key}`}>
                        {subtask.key}
                      </Link>
                      <span className="truncate">{subtask.summary}</span>
                      <span className="chip truncate">{subtask.status_name}</span>
                      <Avatar name={subtask.assignee_name} size="sm" />
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>

          {/* links */}
          <section style={{ marginTop: 'var(--space-7)' }}>
            <div className="row" style={{ marginBottom: 'var(--space-4)' }}>
              <h4 style={{ margin: 0 }}>Linked issues</h4>
              <div className="spacer" />
              <GuardedButton className="btn btn-sm" deniedReason={permissions.reason('issue.link')} onClick={() => setLinking(true)}>
                <Icon.Link /> Link
              </GuardedButton>
            </div>
            {data.links.length === 0 ? (
              <p className="meta">None.</p>
            ) : (
              Object.entries(groupLinks(data.links)).map(([type, links]) => (
                <div key={type} style={{ marginBottom: 'var(--space-4)' }}>
                  <div className="meta" style={{ textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    {LINK_LABELS[type as IssueLinkType]}
                  </div>
                  <div className="panel">
                    {links.map((link) => (
                      <div key={link.id} className="list-grid" style={{ gridTemplateColumns: '90px 1fr 120px 28px' }}>
                        <Link className="mono meta" href={`/browse/${link.issue?.key ?? ''}`}>
                          {link.issue?.key ?? 'unknown'}
                        </Link>
                        <span className="truncate">{link.issue?.summary ?? '—'}</span>
                        <span className="chip truncate">{link.issue?.status_name ?? '—'}</span>
                        <GuardedButton
                          className="btn btn-quiet btn-sm btn-icon"
                          deniedReason={permissions.reason('issue.link')}
                          aria-label="Remove link"
                          onClick={async () => {
                            await apiDelete(`/issues/${issue.key}/links?linkId=${link.id}`);
                            void queryClient.invalidateQueries({ queryKey });
                          }}
                        >
                          <Icon.Close />
                        </GuardedButton>
                      </div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>

          {/* activity */}
          <section style={{ marginTop: 'var(--space-7)' }}>
            <div className="row" style={{ marginBottom: 'var(--space-4)' }}>
              <h4 style={{ margin: 0 }}>Activity</h4>
              <div className="spacer" />
              <div className="row-tight">
                {(['all', 'comments', 'history'] as const).map((filter) => (
                  <button
                    key={filter}
                    className={activityFilter === filter ? 'chip chip-button chip-active' : 'chip chip-button'}
                    onClick={() => setActivityFilter(filter)}
                    aria-pressed={activityFilter === filter}
                  >
                    {filter}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label className="visually-hidden" htmlFor="new-comment">
                Add a comment
              </label>
              <textarea
                id="new-comment"
                ref={commentRef}
                className="textarea"
                rows={3}
                // Controlled, so a half-written comment survives a reload or a re-login. It
                // is the text people most often lose and least often retype.
                value={commentDraft.value}
                dir="auto"
                onChange={(event) => commentDraft.set(event.target.value)}
                placeholder={
                  permissions.can('comment.create') ? 'Add a comment. Markdown and @mentions supported.' : 'You cannot comment here'
                }
                disabled={!permissions.can('comment.create')}
                title={permissions.reason('comment.create') ?? undefined}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    const value = commentDraft.value.trim();
                    if (value) comment.mutate(value);
                  }
                }}
              />
              <div className="row">
                <span className="field-hint">Ctrl/⌘ + Enter to post</span>
                {commentDraft.restored && (
                  <span className="meta" role="status">
                    Restored an unsaved comment.
                  </span>
                )}
                <div className="spacer" />
                <GuardedButton
                  className="btn btn-primary btn-sm"
                  deniedReason={permissions.reason('comment.create')}
                  disabled={comment.isPending}
                  onClick={() => {
                    const value = commentDraft.value.trim();
                    if (value) comment.mutate(value);
                  }}
                >
                  Comment
                </GuardedButton>
              </div>
            </div>

            {activity.length === 0 && <p className="meta">Nothing yet.</p>}
            {activity.map((event, index) =>
              event.kind === 'comment' ? (
                <CommentRow
                  key={event.comment.id}
                  comment={event.comment}
                  canEdit={
                    permissions.can('comment.edit.any') ||
                    (permissions.can('comment.edit.own') && event.comment.author_id === me?.user.id)
                  }
                  canDelete={
                    permissions.can('comment.delete.any') ||
                    (permissions.can('comment.delete.own') && event.comment.author_id === me?.user.id)
                  }
                  onChanged={() => void queryClient.invalidateQueries({ queryKey })}
                />
              ) : (
                <div className="activity-row" key={`${event.entry.id}-${index}`}>
                  <span className="meta" style={{ minWidth: 96 }}>
                    {formatRelative(event.at)}
                  </span>
                  <span>{describeAudit(event.entry)}</span>
                </div>
              ),
            )}
          </section>
        </div>

        {/* ---------------------------------------------------------------- */}
        <aside>
          <div className="rail">
            <div className="rail-row">
              <span className="rail-label">Status</span>
              <StatusControl
                issue={issue}
                transitions={data.transitions}
                blocked={data.blockedTransitions}
                onTransition={(toStatusId, resolution) => transition.mutate({ to_status_id: toStatusId, resolution })}
              />
            </div>

            <RailSelect
              label="Assignee"
              value={issue.assignee_id ?? ''}
              disabledReason={permissions.reason('issue.assign')}
              options={[{ value: '', label: 'Unassigned' }, ...memberOptions]}
              onChange={(value) => save.mutate({ assignee_id: value || null })}
            />

            <div className="rail-row">
              <span className="rail-label">Reporter</span>
              <span className="row-tight">
                <Avatar name={issue.reporter_name} size="sm" />
                {issue.reporter_name ?? '—'}
              </span>
            </div>

            <RailSelect
              label="Priority"
              value={issue.priority}
              disabledReason={editReason}
              options={(['highest', 'high', 'medium', 'low', 'lowest'] as IssuePriority[]).map((priority) => ({
                value: priority,
                label: priority,
              }))}
              onChange={(value) => save.mutate({ priority: value })}
            />

            <div className="rail-row">
              <span className="rail-label">Labels</span>
              <InlineInput
                value={issue.labels.join(', ')}
                disabledReason={editReason}
                ariaLabel="Labels, comma separated"
                onCommit={(value) =>
                  save.mutate({ labels: value.split(',').map((label) => label.trim()).filter(Boolean) })
                }
              />
            </div>

            <div className="rail-row">
              <span className="rail-label">Components</span>
              <InlineInput
                value={issue.components.join(', ')}
                disabledReason={editReason}
                ariaLabel="Components, comma separated"
                onCommit={(value) =>
                  save.mutate({ components: value.split(',').map((item) => item.trim()).filter(Boolean) })
                }
              />
            </div>

            {agile && (
              <>
                <div className="rail-row">
                  <span className="rail-label">Points</span>
                  <InlineInput
                    value={issue.story_points === null ? '' : String(issue.story_points)}
                    disabledReason={editReason}
                    ariaLabel="Story points"
                    onCommit={(value) => save.mutate({ story_points: value === '' ? null : Number(value) })}
                  />
                </div>
                <RailSelect
                  label="Sprint"
                  value={issue.sprint_id ?? ''}
                  disabledReason={editReason}
                  options={[
                    { value: '', label: 'Backlog' },
                    ...data.sprints.filter((s) => s.state !== 'closed').map((s) => ({ value: s.id, label: s.name })),
                  ]}
                  onChange={(value) => save.mutate({ sprint_id: value || null })}
                />
                <div className="rail-row">
                  <span className="rail-label">Epic</span>
                  <span>{issue.epic_key ? <Link href={`/browse/${issue.epic_key}`}>{issue.epic_key}</Link> : '—'}</span>
                </div>
              </>
            )}

            <div className="rail-row">
              <span className="rail-label">Due</span>
              <InlineInput
                value={issue.due_date ?? ''}
                disabledReason={editReason}
                ariaLabel="Due date"
                type="date"
                onCommit={(value) => save.mutate({ due_date: value || null })}
              />
            </div>

            <div className="rail-row">
              <span className="rail-label">Created</span>
              <span className="meta" title={issue.created_at}>
                {formatDate(issue.created_at)}
              </span>
            </div>
            <div className="rail-row">
              <span className="rail-label">Updated</span>
              <span className="meta" title={issue.updated_at}>
                {formatRelative(issue.updated_at)}
              </span>
            </div>
            {issue.resolution && (
              <div className="rail-row">
                <span className="rail-label">Resolution</span>
                <span className="chip">{issue.resolution}</span>
              </div>
            )}
            {issue.alias_keys.length > 0 && (
              <div className="rail-row">
                <span className="rail-label">Old keys</span>
                <span className="meta mono">{issue.alias_keys.join(', ')}</span>
              </div>
            )}
          </div>
        </aside>
      </div>

      {linking && (
        <LinkModal
          issueKey={issue.key}
          onClose={() => setLinking(false)}
          onLinked={() => {
            setLinking(false);
            void queryClient.invalidateQueries({ queryKey });
          }}
        />
      )}
      {assigning && (
        <AssigneePicker
          projectId={issue.project_id}
          title={issue.key}
          currentAssigneeId={issue.assignee_id}
          onClose={() => setAssigning(false)}
          onPick={(userId) => {
            setAssigning(false);
            if (userId !== issue.assignee_id) save.mutate({ assignee_id: userId });
          }}
        />
      )}
      {moving && (
        <MoveModal
          issue={issue}
          onClose={() => setMoving(false)}
          onMoved={(newKey) => {
            setMoving(false);
            router.replace(`/browse/${newKey}`);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

/** Assignee options. Called unconditionally at the top of the screen, before any early return. */
function useMemberOptions(projectId: string | undefined) {
  const { data } = useQuery({
    queryKey: ['project-members', projectId],
    queryFn: ({ signal }) => apiGet<{ user: User }[]>(`/projects/${projectId}/members`, signal),
    enabled: Boolean(projectId),
  });
  return (data ?? []).map(({ user }) => ({ value: user.id, label: user.display_name }));
}

function StatusControl({
  issue,
  transitions,
  blocked,
  onTransition,
}: {
  issue: IssueView;
  transitions: { to_status_id: string; name: string; requiredFields: string[] }[];
  blocked: { to_status_id: string | null; name: string; reason: string }[];
  onTransition: (toStatusId: string, resolution?: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [resolving, setResolving] = useState<{ id: string; name: string } | null>(null);

  return (
    <div style={{ position: 'relative' }}>
      <button className="btn btn-sm" style={{ width: '100%' }} onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {issue.status_name}
        <Icon.ChevronDown />
      </button>

      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', left: 0, right: 0 }} role="menu">
            {transitions.length === 0 && <div className="menu-item muted">No transitions available</div>}
            {transitions.map((option, index) => (
              <button
                key={option.to_status_id}
                className="menu-item"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  if (option.requiredFields.includes('resolution')) {
                    setResolving({ id: option.to_status_id, name: option.name });
                  } else {
                    onTransition(option.to_status_id);
                  }
                }}
              >
                {option.name}
                <kbd style={{ marginLeft: 'auto' }}>{index + 1}</kbd>
              </button>
            ))}
            {blocked.length > 0 && <div className="menu-separator" />}
            {blocked.map((option) => (
              <button key={option.name} className="menu-item" disabled title={option.reason}>
                {option.name}
                <span className="meta" style={{ marginLeft: 'auto' }}>
                  locked
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {resolving && (
        <ResolutionModal
          statusName={resolving.name}
          onClose={() => setResolving(null)}
          onConfirm={(resolution) => {
            onTransition(resolving.id, resolution);
            setResolving(null);
          }}
        />
      )}
    </div>
  );
}

function ResolutionModal({
  statusName,
  onClose,
  onConfirm,
}: {
  statusName: string;
  onClose: () => void;
  onConfirm: (resolution: string) => void;
}) {
  const [resolution, setResolution] = useState('Completed');
  return (
    <Modal
      title={`Move to ${statusName}`}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onConfirm(resolution)}>
            Confirm
          </button>
        </>
      }
    >
      <p className="meta">A done status needs a resolution before the issue can enter it.</p>
      <div className="field">
        <label className="field-label" htmlFor="resolution">
          Resolution
        </label>
        <select id="resolution" className="select" data-autofocus value={resolution} onChange={(event) => setResolution(event.target.value)}>
          {['Completed', 'Duplicate', 'Cannot Reproduce', 'Won’t Do', 'Declined'].map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}

/**
 * A conflict is never resolved by overwriting. The banner names the fields that changed
 * and offers keep-mine or take-theirs for each.
 */
function CommentRow({
  comment,
  canEdit,
  canDelete,
  onChanged,
}: {
  comment: Comment;
  canEdit: boolean;
  canDelete: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(comment.body);

  return (
    <div className="comment">
      <Avatar name={null} size="sm" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="row">
          <span className="meta">{formatRelative(comment.created_at)}</span>
          {comment.edited_at && <span className="meta">(edited)</span>}
          <div className="spacer" />
          {canEdit && !editing && (
            <button className="btn btn-quiet btn-sm" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {canDelete && (
            <button
              className="btn btn-quiet btn-sm"
              onClick={async () => {
                if (!confirm('Delete this comment?')) return;
                await apiDelete(`/comments/${comment.id}`);
                onChanged();
              }}
            >
              Delete
            </button>
          )}
        </div>
        {editing ? (
          <>
            <textarea className="textarea" rows={3} value={body} onChange={(event) => setBody(event.target.value)} />
            <div className="row" style={{ marginTop: 'var(--space-3)' }}>
              <button
                className="btn btn-primary btn-sm"
                onClick={async () => {
                  await apiPatch(`/comments/${comment.id}`, { body });
                  setEditing(false);
                  onChanged();
                }}
              >
                Save
              </button>
              <button className="btn btn-sm" onClick={() => { setBody(comment.body); setEditing(false); }}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div className="comment-body">
            <Markdown source={comment.body} />
          </div>
        )}
      </div>
    </div>
  );
}

function describeAudit(entry: AuditEntry): string {
  if (entry.field) {
    const from = entry.old_value || 'empty';
    const to = entry.new_value || 'empty';
    return `${entry.action} ${entry.field}: ${from} → ${to}`;
  }
  return entry.action;
}

function groupLinks(links: { id: string; type: IssueLinkType; issue: IssueView | null }[]) {
  const grouped: Record<string, typeof links> = {};
  for (const link of links) {
    grouped[link.type] = [...(grouped[link.type] ?? []), link];
  }
  return grouped;
}

// --- inline editors ---------------------------------------------------------

function InlineInput({
  value,
  onCommit,
  disabledReason,
  ariaLabel,
  type = 'text',
}: {
  value: string;
  onCommit: (value: string) => void;
  disabledReason: string | null;
  ariaLabel: string;
  type?: string;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  return (
    <input
      className="inline-edit"
      type={type}
      value={draft}
      aria-label={ariaLabel}
      disabled={Boolean(disabledReason)}
      title={disabledReason ?? undefined}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          setDraft(value);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

interface InlineTextareaProps {
  value: string;
  onCommit: (value: string) => void;
  disabledReason: string | null;
  ariaLabel: string;
  className?: string;
  style?: React.CSSProperties;
  /** Set to keep unsaved text across a reload; see lib/client/drafts.ts. */
  draftKey?: string;
}

/** The summary editor. `e` focuses it, Enter commits, Escape reverts. */
const InlineTextarea = forwardRef<HTMLTextAreaElement, InlineTextareaProps>(function InlineTextarea(
  { value, onCommit, disabledReason, ariaLabel, className, style, draftKey: key },
  ref,
) {
  // Unsaved text outlives a reload and a forced re-login; it is forgotten as soon as the
  // server agrees with it. See lib/client/drafts.ts.
  const { value: draft, set: setDraft, reset, restored } = usePersistentDraft(key ?? null, value);

  return (
    <>
      <textarea
        ref={ref}
        className={`inline-edit ${className ?? ''}`}
        style={{ resize: 'none', overflow: 'hidden', ...style }}
        rows={Math.max(1, Math.ceil(draft.length / 60))}
        value={draft}
        // The caret has to sit at the end of the text the typist is reading, whichever way
        // that text runs, so the base direction follows the content.
        dir="auto"
        aria-label={ariaLabel}
        disabled={Boolean(disabledReason)}
        title={disabledReason ?? undefined}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => draft !== value && onCommit(draft.trim())}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === 'Escape') {
            reset();
            event.currentTarget.blur();
          }
        }}
      />
      {restored && (
        <p className="meta" role="status">
          Restored an unsaved edit.{' '}
          <button className="btn btn-quiet btn-sm" onClick={reset}>
            Discard
          </button>
        </p>
      )}
    </>
  );
});

function DescriptionEditor({
  value,
  onCommit,
  disabledReason,
  draftKey: key,
}: {
  value: string;
  onCommit: (value: string) => void;
  disabledReason: string | null;
  draftKey?: string;
}) {
  const { value: draft, set: setDraft, reset, restored } = usePersistentDraft(key ?? null, value);
  // A description someone was part-way through re-opens in the editor rather than hiding the
  // unsaved text behind a rendered copy of the saved one.
  const [editing, setEditing] = useState(restored);

  if (!editing) {
    return (
      <div
        className="inline-edit"
        role={disabledReason ? undefined : 'button'}
        tabIndex={disabledReason ? -1 : 0}
        title={disabledReason ?? 'Click to edit'}
        onClick={() => !disabledReason && setEditing(true)}
        onKeyDown={(event) => {
          if (!disabledReason && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            setEditing(true);
          }
        }}
      >
        <Markdown source={value} />
      </div>
    );
  }

  return (
    <div>
      <textarea className="textarea" rows={12} value={draft} autoFocus onChange={(event) => setDraft(event.target.value)} />
      <div className="row" style={{ marginTop: 'var(--space-3)' }}>
        <button
          className="btn btn-primary btn-sm"
          onClick={() => {
            setEditing(false);
            onCommit(draft);
          }}
        >
          Save
        </button>
        <button className="btn btn-sm" onClick={() => { reset(); setEditing(false); }}>
          Cancel
        </button>
        <div className="spacer" />
        {restored && <span className="meta" role="status">Restored an unsaved edit.</span>}
        <span className="field-hint">Markdown</span>
      </div>
      <details style={{ marginTop: 'var(--space-4)' }}>
        <summary className="meta">Preview</summary>
        <Markdown source={draft} />
      </details>
    </div>
  );
}

function RailSelect({
  label,
  value,
  options,
  onChange,
  disabledReason,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabledReason: string | null;
}) {
  const id = `rail-${label.toLowerCase().replace(/\s+/g, '-')}`;
  return (
    <div className="rail-row">
      <label className="rail-label" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="select"
        style={{ height: 22, fontSize: 'var(--text-small)' }}
        value={value}
        disabled={Boolean(disabledReason)}
        title={disabledReason ?? undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function LinkModal({ issueKey, onClose, onLinked }: { issueKey: string; onClose: () => void; onLinked: () => void }) {
  const [type, setType] = useState<IssueLinkType>('relates_to');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      title="Link issue"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            onClick={async () => {
              try {
                await apiPost(`/issues/${issueKey}/links`, { type, target_issue_key: target.toUpperCase() });
                onLinked();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not create that link');
              }
            }}
            disabled={!target}
          >
            Link
          </button>
        </>
      }
    >
      {error && (
        <div className="banner banner-danger" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
          <Icon.Warning />
          {error}
        </div>
      )}
      <div className="grid-2">
        <div className="field">
          <label className="field-label" htmlFor="link-type">
            This issue
          </label>
          <select id="link-type" className="select" value={type} onChange={(event) => setType(event.target.value as IssueLinkType)}>
            {(Object.keys(LINK_LABELS) as IssueLinkType[]).map((option) => (
              <option key={option} value={option}>
                {LINK_LABELS[option]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="link-target">
            Issue key
          </label>
          <input
            id="link-target"
            className="input mono"
            data-autofocus
            value={target}
            placeholder="OPS-12"
            onChange={(event) => setTarget(event.target.value)}
          />
        </div>
      </div>
      <p className="meta">A link that would create a blocking cycle is rejected, naming the offending path.</p>
    </Modal>
  );
}

function MoveModal({ issue, onClose, onMoved }: { issue: IssueView; onClose: () => void; onMoved: (key: string) => void }) {
  const [targetId, setTargetId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<{ id: string; key: string; name: string }[]>('/projects', signal),
  });

  return (
    <Modal
      title={`Move ${issue.key}`}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!targetId}
            onClick={async () => {
              try {
                const moved = await apiPost<IssueView>(`/issues/${issue.key}/move`, { target_project_id: targetId });
                toast(`${issue.key} is now ${moved.key}`, 'success');
                onMoved(moved.key);
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'The move failed');
              }
            }}
          >
            Move
          </button>
        </>
      }
    >
      {error && (
        <div className="banner banner-danger" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
          <Icon.Warning />
          {error}
        </div>
      )}
      <div className="field">
        <label className="field-label" htmlFor="move-target">
          Target project
        </label>
        <select id="move-target" className="select" data-autofocus value={targetId} onChange={(event) => setTargetId(event.target.value)}>
          <option value="">Choose…</option>
          {(projects ?? [])
            .filter((project) => project.id !== issue.project_id)
            .map((project) => (
              <option key={project.id} value={project.id}>
                {project.key} · {project.name}
              </option>
            ))}
        </select>
      </div>
      <p className="meta">
        The issue gets a new key; <span className="mono">{issue.key}</span> is kept as an alias so existing links still
        resolve. The status is mapped onto the target workflow, and sprint and epic are cleared if they do not exist
        there. Sub-tasks move with it.
      </p>
    </Modal>
  );
}
