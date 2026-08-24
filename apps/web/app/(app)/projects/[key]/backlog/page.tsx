'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IssueType, IssueView, Project, Sprint, Status } from '@ttms/shared';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { usePermissions } from '@/lib/client/hooks';
import { useProjectByKey } from '@/lib/client/project';
import { browseHref } from '@/lib/client/result-set';
import { toast, useTransientStore, useUiStore } from '@/lib/client/stores';
import {
  Avatar,
  EmptyState,
  ErrorState,
  GuardedButton,
  Icon,
  Modal,
  PriorityMarker,
  SkeletonRows,
  TypeMarker,
  formatDate,
} from '@/components/primitives';

interface BacklogData {
  project: Project;
  sections: { sprint: Sprint; issueIds: string[]; points: { total: number; done: number } }[];
  backlogIssueIds: string[];
  backlogPoints: { total: number; done: number };
  issues: IssueView[];
  statuses: Status[];
  issueTypes: IssueType[];
  permissions: string[];
}

const BACKLOG_ID = 'backlog';

/**
 * Stacked sections: every future and active sprint, then the backlog. Issues drag
 * between sections and rank within them; shift-click and ctrl/cmd-click multi-select for
 * bulk moves. Hidden entirely when agile is off.
 */
export default function BacklogPage() {
  const params = useParams<{ key: string }>();
  const projectKey = params.key;
  const queryClient = useQueryClient();
  const setLastView = useUiStore((state) => state.setLastView);
  const openCreate = useTransientStore((state) => state.openCreateModal);

  const { data: project, isLoading: projectLoading } = useProjectByKey(projectKey);
  const permissions = usePermissions(project?.id ?? null);

  const [selected, setSelected] = useState<string[]>([]);
  const [lastClicked, setLastClicked] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [completing, setCompleting] = useState<Sprint | null>(null);
  const [editingSprint, setEditingSprint] = useState<Sprint | null>(null);
  const [creatingSprint, setCreatingSprint] = useState(false);

  useEffect(() => setLastView(projectKey, 'backlog'), [projectKey, setLastView]);

  const queryKey = ['backlog', project?.id];
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiGet<BacklogData>(`/backlog/${project!.id}`, signal),
    enabled: Boolean(project),
  });

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor));

  const move = useMutation({
    mutationFn: (input: { id: string; sprintId: string | null; after: string | null; before: string | null }) =>
      apiPost<IssueView>(`/issues/${input.id}/rank`, {
        after_issue_id: input.after,
        before_issue_id: input.before,
        sprint_id: input.sprintId,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<BacklogData>(queryKey);
      queryClient.setQueryData<BacklogData>(queryKey, (current) =>
        current
          ? {
              ...current,
              issues: current.issues.map((issue) =>
                issue.id === input.id ? { ...issue, sprint_id: input.sprintId } : issue,
              ),
            }
          : current,
      );
      return { previous };
    },
    onError: (caught, _input, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      toast(caught instanceof ApiError ? caught.message : 'That move was rejected.', 'error');
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const bulkMove = useMutation({
    mutationFn: (input: { ids: string[]; sprintId: string | null }) =>
      apiPost('/issues/bulk', {
        issue_ids: input.ids,
        action: { kind: 'move_to_sprint', sprint_id: input.sprintId },
      }),
    onSuccess: () => {
      setSelected([]);
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  const startSprint = useMutation({
    mutationFn: (sprintId: string) => apiPost<Sprint>(`/sprints/${sprintId}/start`),
    onSuccess: (sprint) => {
      toast(`${sprint.name} started`, 'success');
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Could not start the sprint', 'error'),
  });

  if (projectLoading || isLoading) {
    return (
      <div className="page">
        <SkeletonRows rows={10} columns={5} />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="page">
        <EmptyState title="Project not found" body={`No project with key ${projectKey} is visible to you.`} />
      </div>
    );
  }

  // With agile off there is no backlog, no sprint and no such vocabulary anywhere.
  if (!project.features.agile) {
    return (
      <div className="page">
        <EmptyState
          title="This project uses the simple board"
          body="Agile features are switched off, so there is no backlog here. Turn them on in project settings to plan work in sprints."
          action={
            <Link className="btn" href={`/projects/${projectKey}/settings`}>
              Open settings
            </Link>
          }
        />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="page">
        <ErrorState body={error instanceof ApiError ? error.message : 'The backlog could not be loaded.'} onRetry={() => void refetch()} />
      </div>
    );
  }

  const byId = new Map(data.issues.map((issue) => [issue.id, issue]));
  const sections = [
    ...data.sections.map((section) => ({
      id: section.sprint.id,
      sprint: section.sprint,
      issueIds: section.issueIds,
      points: section.points,
    })),
    { id: BACKLOG_ID, sprint: null, issueIds: data.backlogIssueIds, points: data.backlogPoints },
  ];

  function onDragEnd(event: DragEndEvent) {
    setDragging(null);
    const activeId = String(event.active.id);
    if (!event.over) return;
    const overId = String(event.over.id);

    const targetSection = overId.startsWith('section:')
      ? overId.slice('section:'.length)
      : sections.find((section) => section.issueIds.includes(overId))?.id;
    if (!targetSection) return;

    const sprintId = targetSection === BACKLOG_ID ? null : targetSection;
    const list = sections.find((section) => section.id === targetSection)!.issueIds.filter((id) => id !== activeId);

    let after: string | null = null;
    let before: string | null = null;
    if (!overId.startsWith('section:')) {
      const index = list.indexOf(overId);
      after = index <= 0 ? null : (list[index - 1] ?? null);
      before = list[index] ?? null;
    } else {
      after = list[list.length - 1] ?? null;
    }

    // Dragging one card of a multi-selection moves the whole selection.
    if (selected.length > 1 && selected.includes(activeId)) {
      bulkMove.mutate({ ids: selected, sprintId });
      return;
    }
    move.mutate({ id: activeId, sprintId, after, before });
  }

  function toggleSelect(issueId: string, event: React.MouseEvent) {
    const ordered = sections.flatMap((section) => section.issueIds);
    if (event.shiftKey && lastClicked) {
      const from = ordered.indexOf(lastClicked);
      const to = ordered.indexOf(issueId);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelected([...new Set([...selected, ...ordered.slice(start, end + 1)])]);
        return;
      }
    }
    if (event.metaKey || event.ctrlKey) {
      setSelected((current) =>
        current.includes(issueId) ? current.filter((id) => id !== issueId) : [...current, issueId],
      );
    } else {
      setSelected([issueId]);
    }
    setLastClicked(issueId);
  }

  return (
    <>
      <div className="toolbar">
        <strong style={{ fontSize: 'var(--text-small)' }}>Backlog</strong>
        <span className="meta">{data.issues.length} issues</span>
        <div className="spacer" />
        {selected.length > 1 && (
          <>
            <span className="meta">{selected.length} selected</span>
            <select
              className="select"
              style={{ width: 170 }}
              value=""
              aria-label="Move selection to"
              onChange={(event) => {
                if (!event.target.value) return;
                bulkMove.mutate({
                  ids: selected,
                  sprintId: event.target.value === BACKLOG_ID ? null : event.target.value,
                });
              }}
            >
              <option value="">Move selection to…</option>
              {data.sections.map((section) => (
                <option key={section.sprint.id} value={section.sprint.id}>
                  {section.sprint.name}
                </option>
              ))}
              <option value={BACKLOG_ID}>Backlog</option>
            </select>
            <button className="btn btn-sm" onClick={() => setSelected([])}>
              Clear
            </button>
          </>
        )}
        <GuardedButton
          className="btn btn-sm"
          deniedReason={permissions.reason('sprint.manage')}
          onClick={() => setCreatingSprint(true)}
        >
          <Icon.Plus /> Sprint
        </GuardedButton>
      </div>

      <div className="main-scroll">
        <div className="page-wide">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={(event) => setDragging(String(event.active.id))}
            onDragEnd={onDragEnd}
            onDragCancel={() => setDragging(null)}
            accessibility={{
              announcements: {
                onDragStart: ({ active }) => `Picked up ${byId.get(String(active.id))?.key ?? 'issue'}.`,
                onDragOver: ({ active, over }) =>
                  over
                    ? `${byId.get(String(active.id))?.key} is over ${describeSection(String(over.id), sections)}.`
                    : '',
                onDragEnd: ({ active, over }) =>
                  over
                    ? `${byId.get(String(active.id))?.key} dropped into ${describeSection(String(over.id), sections)}.`
                    : 'Returned to its position.',
                onDragCancel: () => 'Move cancelled.',
              },
            }}
          >
            {sections.map((section) => (
              <BacklogSection
                key={section.id}
                id={section.id}
                projectId={project.id}
                sprint={section.sprint}
                issues={section.issueIds.map((id) => byId.get(id)).filter(Boolean) as IssueView[]}
                points={section.points}
                statuses={data.statuses}
                selected={selected}
                draggingId={dragging}
                canRank={permissions.can('issue.rank')}
                canManage={permissions.reason('sprint.manage')}
                canStart={permissions.reason('sprint.start')}
                canComplete={permissions.reason('sprint.complete')}
                onSelect={toggleSelect}
                onCreate={() => openCreate({ projectId: project.id, sprintId: section.id === BACKLOG_ID ? null : section.id })}
                onStart={() => section.sprint && startSprint.mutate(section.sprint.id)}
                onComplete={() => section.sprint && setCompleting(section.sprint)}
                onEdit={() => section.sprint && setEditingSprint(section.sprint)}
              />
            ))}

            <DragOverlay>
              {dragging && byId.get(dragging) && (
                <div className="card card-overlay" style={{ width: 420 }}>
                  <span className="mono meta">{byId.get(dragging)!.key}</span>
                  <span>{byId.get(dragging)!.summary}</span>
                </div>
              )}
            </DragOverlay>
          </DndContext>
        </div>
      </div>

      {completing && (
        <CompleteSprintModal
          sprint={completing}
          sprints={data.sections.map((section) => section.sprint)}
          incompleteCount={
            data.sections
              .find((section) => section.sprint.id === completing.id)
              ?.issueIds.map((id) => byId.get(id))
              .filter((issue) => issue && issue.status_category !== 'done').length ?? 0
          }
          onClose={() => setCompleting(null)}
          onDone={() => {
            setCompleting(null);
            void queryClient.invalidateQueries({ queryKey });
            void queryClient.invalidateQueries({ queryKey: ['board'] });
          }}
        />
      )}

      {(creatingSprint || editingSprint) && (
        <SprintModal
          projectId={project.id}
          sprint={editingSprint}
          onClose={() => {
            setCreatingSprint(false);
            setEditingSprint(null);
          }}
          onSaved={() => {
            setCreatingSprint(false);
            setEditingSprint(null);
            void queryClient.invalidateQueries({ queryKey });
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function BacklogSection({
  id,
  projectId,
  sprint,
  issues,
  points,
  selected,
  draggingId,
  canRank,
  canManage,
  canStart,
  canComplete,
  onSelect,
  onCreate,
  onStart,
  onComplete,
  onEdit,
}: {
  id: string;
  projectId: string;
  sprint: Sprint | null;
  issues: IssueView[];
  points: { total: number; done: number };
  statuses: Status[];
  selected: string[];
  draggingId: string | null;
  canRank: boolean;
  canManage: string | null;
  canStart: string | null;
  canComplete: string | null;
  onSelect: (id: string, event: React.MouseEvent) => void;
  onCreate: () => void;
  onStart: () => void;
  onComplete: () => void;
  onEdit: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `section:${id}` });
  const [collapsed, setCollapsed] = useState(false);

  return (
    <section className="panel" style={{ marginBottom: 'var(--space-6)' }}>
      <div className="panel-header" style={{ background: isOver ? 'var(--accent-faint)' : undefined }}>
        <div className="row" style={{ minWidth: 0 }}>
          <button
            className="btn btn-quiet btn-sm btn-icon"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand section' : 'Collapse section'}
            aria-expanded={!collapsed}
          >
            {collapsed ? <Icon.ChevronRight /> : <Icon.ChevronDown />}
          </button>
          <span className="panel-title truncate">{sprint ? sprint.name : 'Backlog'}</span>
          {sprint?.state === 'active' && <span className="chip chip-active">active</span>}
          {sprint?.goal && <span className="meta truncate">{sprint.goal}</span>}
        </div>

        <div className="row">
          {sprint && (sprint.start_date || sprint.end_date) && (
            <span className="meta">
              {formatDate(sprint.start_date)} → {formatDate(sprint.end_date)}
            </span>
          )}
          <span className="meta">{issues.length} issues</span>
          <span className="chip" title="Points: done of total">
            {points.done}/{points.total} pts
          </span>

          {sprint && (
            <>
              <GuardedButton className="btn btn-sm" deniedReason={canManage} onClick={onEdit}>
                Edit
              </GuardedButton>
              {sprint.state === 'future' && (
                <GuardedButton className="btn btn-sm btn-primary" deniedReason={canStart} onClick={onStart}>
                  Start sprint
                </GuardedButton>
              )}
              {sprint.state === 'active' && (
                <GuardedButton className="btn btn-sm" deniedReason={canComplete} onClick={onComplete}>
                  Complete sprint
                </GuardedButton>
              )}
            </>
          )}
        </div>
      </div>

      {!collapsed && (
        <div ref={setNodeRef}>
          <SortableContext items={issues.map((issue) => issue.id)} strategy={verticalListSortingStrategy}>
            {issues.length === 0 && (
              <div className="list-grid" style={{ gridTemplateColumns: '1fr', color: 'var(--ink-tertiary)' }}>
                {sprint ? 'Drag issues here to plan them into this sprint.' : 'Nothing in the backlog.'}
              </div>
            )}
            {issues.map((issue) => (
              <BacklogRow
                key={issue.id}
                issue={issue}
                projectId={projectId}
                selected={selected.includes(issue.id)}
                dragging={draggingId === issue.id}
                canRank={canRank}
                onSelect={onSelect}
              />
            ))}
          </SortableContext>

          <div className="list-grid" style={{ gridTemplateColumns: '1fr' }}>
            <button className="btn btn-quiet btn-sm" onClick={onCreate} style={{ justifyContent: 'flex-start' }}>
              <Icon.Plus /> Create issue in {sprint ? sprint.name : 'the backlog'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function BacklogRow({
  issue,
  projectId,
  selected,
  dragging,
  canRank,
  onSelect,
}: {
  issue: IssueView;
  projectId: string;
  selected: boolean;
  dragging: boolean;
  canRank: boolean;
  onSelect: (id: string, event: React.MouseEvent) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: issue.id,
    disabled: !canRank,
  });

  return (
    /*
     * The row itself is not interactive, and that is deliberate. It used to carry dnd-kit's
     * attributes — which make it a `role="button"` with a tabindex — around a link and a
     * status chip, and an interactive element wrapping focusable children is both invalid
     * (`aria-selected` is not allowed on a button) and unusable: a screen reader announces a
     * button, and Enter on it did nothing, because a div with role="button" gets no
     * synthesised click. Now the drag handle is the focusable control, the key is the link it
     * always was, and selection state is announced as text.
     */
    <div
      ref={setNodeRef}
      className={`list-grid${selected ? ' list-grid-selected' : ''}`}
      style={{
        gridTemplateColumns: '16px 18px 96px minmax(0, 1fr) 140px 60px 44px 24px',
        opacity: dragging || isDragging ? 0.4 : 1,
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      onClick={(event) => onSelect(issue.id, event)}
      data-selected={selected || undefined}
    >
      {selected && <span className="visually-hidden">Selected. </span>}
      <button
        type="button"
        className="btn btn-quiet btn-icon btn-sm"
        style={{ width: 16, height: 18, padding: 0, cursor: canRank ? 'grab' : 'not-allowed' }}
        aria-label={`Reorder ${issue.key}`}
        disabled={!canRank}
        onClick={(event) => event.stopPropagation()}
        {...attributes}
        {...listeners}
      >
        <Icon.Drag />
      </button>
      <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />
      {/* Carries the backlog as the result set, so the detail screen can step through it. */}
      <Link
        className="mono meta"
        href={browseHref(issue.key, { kind: 'backlog', projectId })}
        onClick={(event) => event.stopPropagation()}
      >
        {issue.key}
      </Link>
      {/* Isolated for the same reason as on a card: the columns either side are always
          left-to-right, whatever the summary happens to be. */}
      <span className="truncate" dir="auto">
        {issue.summary}
      </span>
      <span className="chip truncate">{issue.status_name}</span>
      <PriorityMarker priority={issue.priority} />
      <span className="meta">{issue.story_points ?? '—'}</span>
      <Avatar name={issue.assignee_name} size="sm" />
    </div>
  );
}

function describeSection(overId: string, sections: { id: string; sprint: Sprint | null }[]): string {
  const id = overId.startsWith('section:') ? overId.slice('section:'.length) : overId;
  const section = sections.find((candidate) => candidate.id === id);
  return section ? (section.sprint?.name ?? 'the backlog') : 'a position';
}

// ---------------------------------------------------------------------------

function CompleteSprintModal({
  sprint,
  sprints,
  incompleteCount,
  onClose,
  onDone,
}: {
  sprint: Sprint;
  sprints: Sprint[];
  incompleteCount: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [destination, setDestination] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      title={`Complete ${sprint.name}`}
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
                const result = await apiPost<{ movedIssueCount: number }>(`/sprints/${sprint.id}/complete`, {
                  move_incomplete_to: destination || null,
                });
                toast(
                  result.movedIssueCount > 0
                    ? `${sprint.name} completed. ${result.movedIssueCount} incomplete issue(s) moved.`
                    : `${sprint.name} completed.`,
                  'success',
                );
                onDone();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not complete the sprint');
              }
            }}
          >
            Complete sprint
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
      <p>
        <strong>{incompleteCount}</strong> issue{incompleteCount === 1 ? '' : 's'} in this sprint {incompleteCount === 1 ? 'is' : 'are'} not
        done. Choose where they go — nothing is dropped.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="complete-destination">
          Move incomplete issues to
        </label>
        <select
          id="complete-destination"
          className="select"
          data-autofocus
          value={destination}
          onChange={(event) => setDestination(event.target.value)}
        >
          <option value="">The backlog</option>
          {sprints
            .filter((candidate) => candidate.id !== sprint.id && candidate.state !== 'closed')
            .map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
        </select>
      </div>
    </Modal>
  );
}

function SprintModal({
  projectId,
  sprint,
  onClose,
  onSaved,
}: {
  projectId: string;
  sprint: Sprint | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(sprint?.name ?? '');
  const [goal, setGoal] = useState(sprint?.goal ?? '');
  const [start, setStart] = useState(sprint?.start_date?.slice(0, 10) ?? '');
  const [end, setEnd] = useState(sprint?.end_date?.slice(0, 10) ?? '');
  const [error, setError] = useState<string | null>(null);

  async function save() {
    try {
      const payload = {
        name,
        goal,
        start_date: start ? new Date(`${start}T09:00:00.000Z`).toISOString() : null,
        end_date: end ? new Date(`${end}T17:00:00.000Z`).toISOString() : null,
      };
      if (sprint) await apiPatch(`/sprints/${sprint.id}`, payload);
      else await apiPost('/sprints', { project_id: projectId, ...payload });
      onSaved();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not save the sprint');
    }
  }

  return (
    <Modal
      title={sprint ? `Edit ${sprint.name}` : 'New sprint'}
      onClose={onClose}
      footer={
        <>
          {sprint && sprint.state !== 'active' && (
            <button
              className="btn btn-danger btn-sm"
              onClick={async () => {
                if (!confirm(`Delete ${sprint.name}? Its issues return to the backlog.`)) return;
                await apiDelete(`/sprints/${sprint.id}`);
                onSaved();
              }}
            >
              Delete
            </button>
          )}
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={!name}>
            Save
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
        <label className="field-label" htmlFor="sprint-name">
          Name
        </label>
        <input id="sprint-name" className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="sprint-goal">
          Goal
        </label>
        <textarea id="sprint-goal" className="textarea" rows={2} value={goal} onChange={(event) => setGoal(event.target.value)} />
      </div>
      <div className="grid-2">
        <div className="field">
          <label className="field-label" htmlFor="sprint-start">
            Start
          </label>
          <input id="sprint-start" className="input" type="date" value={start} onChange={(event) => setStart(event.target.value)} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="sprint-end">
            End
          </label>
          <input id="sprint-end" className="input" type="date" value={end} onChange={(event) => setEnd(event.target.value)} />
        </div>
      </div>
    </Modal>
  );
}
