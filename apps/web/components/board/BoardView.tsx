'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { IssueType, IssueView, Project, Sprint, Status, User } from '@ttms/shared';
import { ApiError, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { useMe, usePermissions, isTypingTarget } from '@/lib/client/hooks';
import { toast, useTransientStore, useUiStore } from '@/lib/client/stores';
import { browseHref } from '@/lib/client/result-set';
import { EmptyState, ErrorState, Icon, SkeletonCards } from '@/components/primitives';
import { AssigneePicker } from '@/components/issue/AssigneePicker';
import { BoardCard } from './BoardCard';

interface BoardData {
  project: Project;
  statuses: Status[];
  issueTypes: IssueType[];
  sprints: Sprint[];
  activeSprintId: string | null;
  scopedSprintId: string | null;
  issues: IssueView[];
  people: User[];
  allUsers: User[];
  permissions: string[];
}

type Swimlane = 'none' | 'assignee' | 'epic' | 'priority';

const QUICK_FILTERS = [
  { id: 'mine', label: 'My issues' },
  { id: 'unassigned', label: 'Unassigned' },
  { id: 'recent', label: 'Updated recently' },
] as const;

/** Columns past this many cards are virtualized rather than rendered whole. */
const VIRTUALIZE_ABOVE = 100;

export function BoardView({ projectKey, projectId }: { projectKey: string; projectId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const permissions = usePermissions(projectId);
  const openCreate = useTransientStore((state) => state.openCreateModal);
  const boardPref = useUiStore((state) => state.boardPrefs[projectKey]);
  const setBoardPref = useUiStore((state) => state.setBoardPref);

  const [sprintScope, setSprintScope] = useState<string | null>(null);
  const [quickFilters, setQuickFilters] = useState<string[]>([]);
  const [textFilter, setTextFilter] = useState('');
  const [labelFilter, setLabelFilter] = useState('');
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /** The card `a` opened the assignee picker for. */
  const [assigning, setAssigning] = useState<IssueView | null>(null);
  const [cardMenu, setCardMenu] = useState<{ issue: IssueView; x: number; y: number } | null>(null);

  const swimlane = (boardPref?.swimlane ?? 'none') as Swimlane;
  const collapsed = boardPref?.collapsedColumns ?? [];

  /** Opening a card hands the board's ordering to the detail screen, for previous/next (§8.5). */
  const openIssue = useCallback(
    (issueKey: string) => router.push(browseHref(issueKey, { kind: 'board', projectId, sprintId: sprintScope })),
    [router, projectId, sprintScope],
  );

  const queryKey = ['board', projectId, sprintScope];
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      apiGet<BoardData>(`/boards/${projectId}${sprintScope ? `?sprintId=${sprintScope}` : ''}`, signal),
  });

  const { data: me } = useMe();
  const currentUserId = me?.user.id ?? null;

  /** Optimistic move with rollback: a rejected write must never leave a card moved. */
  const rank = useMutation({
    mutationFn: (input: { id: string; after: string | null; before: string | null; statusId: string }) =>
      apiPost<IssueView>(`/issues/${input.id}/rank`, {
        after_issue_id: input.after,
        before_issue_id: input.before,
        status_id: input.statusId,
      }),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<BoardData>(queryKey);
      queryClient.setQueryData<BoardData>(queryKey, (current) => {
        if (!current) return current;
        return {
          ...current,
          issues: current.issues.map((issue) =>
            issue.id === input.id ? { ...issue, status_id: input.statusId } : issue,
          ),
        };
      });
      return { previous };
    },
    onError: (caught, _input, context) => {
      if (context?.previous) queryClient.setQueryData(queryKey, context.previous);
      toast(caught instanceof ApiError ? caught.message : 'That move was rejected.', 'error');
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const transition = useMutation({
    mutationFn: (input: { id: string; updatedAt: string; toStatusId: string; resolution?: string }) =>
      apiPost<IssueView>(`/issues/${input.id}/transition`, {
        updated_at: input.updatedAt,
        to_status_id: input.toStatusId,
        resolution: input.resolution ?? null,
      }),
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Transition failed', 'error'),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const assign = useMutation({
    mutationFn: (input: { id: string; updatedAt: string; assigneeId: string | null }) =>
      apiPatch<IssueView>(`/issues/${input.id}`, {
        updated_at: input.updatedAt,
        assignee_id: input.assigneeId,
      }),
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Assignment failed', 'error'),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey }),
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const visibleIssues = useMemo(() => {
    let issues = data?.issues ?? [];
    if (quickFilters.includes('mine')) {
      issues = issues.filter((issue) => issue.assignee_id === currentUserId);
    }
    if (quickFilters.includes('unassigned')) issues = issues.filter((issue) => !issue.assignee_id);
    if (quickFilters.includes('recent')) {
      const cutoff = Date.now() - 2 * 86_400_000;
      issues = issues.filter((issue) => Date.parse(issue.updated_at) > cutoff);
    }
    if (labelFilter) issues = issues.filter((issue) => issue.labels.includes(labelFilter));
    if (textFilter.trim()) {
      const needle = textFilter.trim().toLowerCase();
      issues = issues.filter(
        (issue) =>
          issue.key.toLowerCase().includes(needle) || issue.summary.toLowerCase().includes(needle),
      );
    }
    return issues;
  }, [data, quickFilters, textFilter, labelFilter, currentUserId]);

  const lanes = useMemo(() => buildLanes(visibleIssues, swimlane), [visibleIssues, swimlane]);
  const allLabels = useMemo(
    () => [...new Set((data?.issues ?? []).flatMap((issue) => issue.labels))].sort(),
    [data],
  );

  const onDragStart = (event: DragStartEvent) => setDraggingId(String(event.active.id));

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingId(null);
      const activeId = String(event.active.id);
      const over = event.over;
      if (!over || !data) return;

      const overId = String(over.id);
      const targetStatusId = overId.startsWith('column:')
        ? overId.slice('column:'.length)
        : (data.issues.find((issue) => issue.id === overId)?.status_id ?? null);
      if (!targetStatusId) return;

      const column = data.issues
        .filter((issue) => issue.status_id === targetStatusId && issue.id !== activeId)
        .sort((a, b) => (a.rank < b.rank ? -1 : 1));

      let after: string | null = null;
      let before: string | null = null;
      if (!overId.startsWith('column:')) {
        const index = column.findIndex((issue) => issue.id === overId);
        if (index >= 0) {
          after = index === 0 ? null : (column[index - 1]?.id ?? null);
          before = column[index]?.id ?? null;
        }
      } else {
        after = column[column.length - 1]?.id ?? null;
      }

      rank.mutate({ id: activeId, after, before, statusId: targetStatusId });
    },
    [data, rank],
  );

  // --- keyboard: arrows move focus, Enter opens, i assigns to me, 1..9 transitions ---
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (isTypingTarget(event.target) || !data) return;
      const flat = lanes.flatMap((lane) => lane.columns.flatMap((column) => column.issues));
      if (flat.length === 0) return;
      const currentIndex = flat.findIndex((issue) => issue.id === focusedId);
      const current = flat[currentIndex] ?? flat[0]!;

      const columnOf = (issue: IssueView) => data.statuses.findIndex((s) => s.id === issue.status_id);
      const inColumn = (columnIndex: number) =>
        flat.filter((issue) => columnOf(issue) === columnIndex).sort((a, b) => (a.rank < b.rank ? -1 : 1));

      const move = (next: IssueView | undefined) => {
        if (!next) return;
        setFocusedId(next.id);
        requestAnimationFrame(() => {
          document.querySelector<HTMLElement>(`[data-issue-id="${next.id}"]`)?.focus();
        });
      };

      switch (event.key) {
        case 'ArrowDown':
        case 'ArrowUp': {
          event.preventDefault();
          const column = inColumn(columnOf(current));
          const position = column.findIndex((issue) => issue.id === current.id);
          move(column[position + (event.key === 'ArrowDown' ? 1 : -1)]);
          break;
        }
        case 'ArrowLeft':
        case 'ArrowRight': {
          event.preventDefault();
          const delta = event.key === 'ArrowRight' ? 1 : -1;
          for (let index = columnOf(current) + delta; index >= 0 && index < data.statuses.length; index += delta) {
            const column = inColumn(index);
            if (column.length > 0) {
              move(column[0]);
              break;
            }
          }
          break;
        }
        case 'Enter':
          event.preventDefault();
          openIssue(current.key);
          break;
        case 'a': {
          event.preventDefault();
          if (!permissions.can('issue.assign')) {
            toast(permissions.reason('issue.assign') ?? 'Not permitted', 'error');
            break;
          }
          setAssigning(current);
          break;
        }
        case 'i': {
          event.preventDefault();
          if (!permissions.can('issue.assign')) {
            toast(permissions.reason('issue.assign') ?? 'Not permitted', 'error');
            break;
          }
          if (currentUserId) {
            assign.mutate({ id: current.id, updatedAt: current.updated_at, assigneeId: currentUserId });
          }
          break;
        }
        default: {
          const digit = Number(event.key);
          if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
            event.preventDefault();
            void transitionToNth(current, digit - 1);
          }
        }
      }
    },
    [data, lanes, focusedId, openIssue, permissions, currentUserId, assign],
  );

  /** `1`…`9` transition to the nth transition the workflow engine allows for this actor. */
  async function transitionToNth(issue: IssueView, index: number) {
    const detail = await apiGet<{ transitions: { to_status_id: string; name: string; requiredFields: string[] }[] }>(
      `/issues/${issue.id}`,
    );
    const target = detail.transitions[index];
    if (!target) {
      toast(`There is no transition ${index + 1} for ${issue.key}`, 'error');
      return;
    }
    if (target.requiredFields.includes('resolution')) {
      openIssue(issue.key);
      toast(`${target.name} needs a resolution — opening ${issue.key}`, 'info');
      return;
    }
    transition.mutate({ id: issue.id, updatedAt: issue.updated_at, toStatusId: target.to_status_id });
  }

  if (isLoading) {
    return (
      <div className="board">
        {[0, 1, 2, 3].map((column) => (
          <div key={column} className="board-column">
            <div className="board-column-header">
              <div className="skeleton" style={{ width: 80 }} />
            </div>
            <div className="board-column-scroll">
              <SkeletonCards count={3} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError || !data) {
    const apiError = error instanceof ApiError ? error : null;
    if (apiError?.code === 'forbidden') {
      return <div className="page"><ErrorState title="No access to this board" body={apiError.message} /></div>;
    }
    return (
      <div className="page">
        <ErrorState body={apiError?.message ?? 'The board could not be loaded.'} onRetry={() => void refetch()} />
      </div>
    );
  }

  const agile = data.project.features.agile;
  const canRank = permissions.can('issue.rank');

  return (
    <>
      <div className="toolbar">
        {agile && (
          <>
            <label className="visually-hidden" htmlFor="board-sprint">
              Sprint
            </label>
            <select
              id="board-sprint"
              className="select"
              style={{ width: 190 }}
              value={sprintScope ?? data.scopedSprintId ?? ''}
              onChange={(event) => setSprintScope(event.target.value || null)}
            >
              {data.sprints
                .filter((sprint) => sprint.state !== 'closed')
                .map((sprint) => (
                  <option key={sprint.id} value={sprint.id}>
                    {sprint.name}
                    {sprint.state === 'active' ? ' (active)' : ''}
                  </option>
                ))}
              <option value="all">All issues</option>
            </select>
          </>
        )}

        {QUICK_FILTERS.map((filter) => (
          <button
            key={filter.id}
            className={quickFilters.includes(filter.id) ? 'chip chip-button chip-active' : 'chip chip-button'}
            aria-pressed={quickFilters.includes(filter.id)}
            onClick={() =>
              setQuickFilters((current) =>
                current.includes(filter.id) ? current.filter((id) => id !== filter.id) : [...current, filter.id],
              )
            }
          >
            {filter.label}
          </button>
        ))}

        {allLabels.length > 0 && (
          <select
            className="select"
            style={{ width: 130 }}
            value={labelFilter}
            onChange={(event) => setLabelFilter(event.target.value)}
            aria-label="Filter by label"
          >
            <option value="">All labels</option>
            {allLabels.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        )}

        <input
          className="input"
          style={{ width: 170 }}
          placeholder="Filter cards"
          value={textFilter}
          onChange={(event) => setTextFilter(event.target.value)}
          aria-label="Filter cards by text"
        />

        <div className="spacer" />

        <label className="row-tight meta" htmlFor="board-swimlane">
          Swimlanes
        </label>
        <select
          id="board-swimlane"
          className="select"
          style={{ width: 120 }}
          value={swimlane}
          onChange={(event) => setBoardPref(projectKey, { swimlane: event.target.value })}
        >
          <option value="none">None</option>
          <option value="assignee">Assignee</option>
          {agile && <option value="epic">Epic</option>}
          <option value="priority">Priority</option>
        </select>
      </div>

      <div className="main-scroll" onKeyDown={onKeyDown}>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCorners}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onDragCancel={() => setDraggingId(null)}
          accessibility={{
            announcements: {
              onDragStart: ({ active }) => `Picked up ${labelOf(data.issues, active.id)}.`,
              onDragOver: ({ active, over }) =>
                over ? `${labelOf(data.issues, active.id)} is over ${describeTarget(data, over.id)}.` : '',
              onDragEnd: ({ active, over }) =>
                over
                  ? `${labelOf(data.issues, active.id)} dropped on ${describeTarget(data, over.id)}.`
                  : `${labelOf(data.issues, active.id)} returned to its position.`,
              onDragCancel: ({ active }) => `Cancelled. ${labelOf(data.issues, active.id)} returned.`,
            },
          }}
        >
          {lanes.map((lane) => (
            <div key={lane.id}>
              {swimlane !== 'none' && (
                <div className="swimlane-header">
                  {lane.label}
                  <span className="meta">{lane.columns.reduce((sum, column) => sum + column.issues.length, 0)}</span>
                </div>
              )}
              <div className="board">
                {data.statuses.map((status) => {
                  const column = lane.columns.find((candidate) => candidate.status.id === status.id);
                  const issues = column?.issues ?? [];
                  return (
                    <BoardColumn
                      key={status.id}
                      status={status}
                      issues={issues}
                      agile={agile}
                      wipEnabled={data.project.features.wipLimits}
                      collapsed={collapsed.includes(status.id)}
                      canRank={canRank}
                      focusedId={focusedId}
                      draggingId={draggingId}
                      onToggleCollapse={() =>
                        setBoardPref(projectKey, {
                          collapsedColumns: collapsed.includes(status.id)
                            ? collapsed.filter((id) => id !== status.id)
                            : [...collapsed, status.id],
                        })
                      }
                      onOpen={(issue) => openIssue(issue.key)}
                      onFocus={setFocusedId}
                      onContextMenu={(issue, event) => {
                        event.preventDefault();
                        setFocusedId(issue.id);
                        setCardMenu({ issue, x: event.clientX, y: event.clientY });
                      }}
                      onCreate={() => openCreate({ projectId, sprintId: sprintScope })}
                    />
                  );
                })}
              </div>
            </div>
          ))}

          <DragOverlay>
            {draggingId && (
              <BoardCard
                issue={data.issues.find((issue) => issue.id === draggingId)!}
                agile={agile}
                overlay
              />
            )}
          </DragOverlay>
        </DndContext>

        {visibleIssues.length === 0 && (
          <div style={{ padding: 'var(--space-6)' }}>
            <EmptyState
              title="Nothing on this board"
              body={
                quickFilters.length > 0 || textFilter
                  ? 'No cards match the current filters. Clear them to see everything in this column set.'
                  : agile
                    ? 'This sprint has no issues yet. Add some from the backlog, or create one.'
                    : 'No open issues in this project yet.'
              }
              action={
                <button className="btn btn-primary" onClick={() => openCreate({ projectId, sprintId: sprintScope })}>
                  <Icon.Plus /> Create issue
                </button>
              }
            />
          </div>
        )}
      </div>

      {cardMenu && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 'var(--z-popover)' }} onClick={() => setCardMenu(null)} aria-hidden />
          <div
            className="popover"
            role="menu"
            aria-label={`Actions for ${cardMenu.issue.key}`}
            style={{ position: 'fixed', top: cardMenu.y, left: cardMenu.x }}
          >
            <button className="menu-item" role="menuitem" onClick={() => openIssue(cardMenu.issue.key)}>
              Open {cardMenu.issue.key}
            </button>
            <button
              className="menu-item"
              role="menuitem"
              disabled={!permissions.can('issue.assign')}
              title={permissions.reason('issue.assign') ?? undefined}
              onClick={() => {
                setAssigning(cardMenu.issue);
                setCardMenu(null);
              }}
            >
              Assign… <kbd>a</kbd>
            </button>
            <button
              className="menu-item"
              role="menuitem"
              disabled={!permissions.can('issue.assign') || !currentUserId}
              title={permissions.reason('issue.assign') ?? undefined}
              onClick={() => {
                if (currentUserId) {
                  assign.mutate({
                    id: cardMenu.issue.id,
                    updatedAt: cardMenu.issue.updated_at,
                    assigneeId: currentUserId,
                  });
                }
                setCardMenu(null);
              }}
            >
              Assign to me <kbd>i</kbd>
            </button>
            <div className="menu-separator" />
            <button
              className="menu-item"
              role="menuitem"
              onClick={() => {
                void navigator.clipboard?.writeText(`${window.location.origin}/browse/${cardMenu.issue.key}`);
                toast('Link copied', 'success');
                setCardMenu(null);
              }}
            >
              Copy link
            </button>
          </div>
        </>
      )}

      {assigning && (
        <AssigneePicker
          projectId={projectId}
          title={assigning.key}
          currentAssigneeId={assigning.assignee_id}
          onClose={() => setAssigning(null)}
          onPick={(userId) => {
            assign.mutate({ id: assigning.id, updatedAt: assigning.updated_at, assigneeId: userId });
            setAssigning(null);
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function BoardColumn({
  status,
  issues,
  agile,
  wipEnabled,
  collapsed,
  canRank,
  focusedId,
  draggingId,
  onToggleCollapse,
  onOpen,
  onFocus,
  onContextMenu,
  onCreate,
}: {
  status: Status;
  issues: IssueView[];
  agile: boolean;
  wipEnabled: boolean;
  collapsed: boolean;
  canRank: boolean;
  focusedId: string | null;
  draggingId: string | null;
  onToggleCollapse: () => void;
  onOpen: (issue: IssueView) => void;
  onFocus: (id: string) => void;
  onContextMenu: (issue: IssueView, event: React.MouseEvent) => void;
  onCreate: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status.id}` });
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const overLimit = wipEnabled && status.wip_limit !== null && issues.length > status.wip_limit;
  const virtualize = issues.length > VIRTUALIZE_ABOVE;

  const virtualizer = useVirtualizer({
    count: virtualize ? issues.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 96,
    overscan: 8,
  });

  if (collapsed) {
    return (
      <div className="board-column board-column-collapsed">
        <button
          className="board-column-header"
          onClick={onToggleCollapse}
          style={{ writingMode: 'vertical-rl', height: 'auto', padding: 'var(--space-4) 0' }}
          aria-label={`Expand ${status.name} column`}
        >
          {status.name} ({issues.length})
        </button>
      </div>
    );
  }

  return (
    <section className="board-column" aria-label={`${status.name}, ${issues.length} issues`}>
      <div className={`board-column-header${overLimit ? ' wip-exceeded' : ''}${isOver ? ' board-column-over' : ''}`}>
        <button
          className="btn btn-quiet btn-sm btn-icon"
          onClick={onToggleCollapse}
          aria-label={`Collapse ${status.name} column`}
        >
          <Icon.ChevronDown />
        </button>
        <span className="truncate">{status.name}</span>
        <div className="spacer" />
        {overLimit && <Icon.Warning label="Over the work-in-progress limit" />}
        <span className="mono">
          {issues.length}
          {wipEnabled && status.wip_limit !== null ? ` / ${status.wip_limit}` : ''}
        </span>
      </div>

      {overLimit && (
        <div className="banner" style={{ fontSize: 'var(--text-metadata)', padding: 'var(--space-2) var(--space-4)' }}>
          Over the limit of {status.wip_limit}. Finish something before starting more.
        </div>
      )}

      <div className="board-column-scroll" ref={(node) => { setNodeRef(node); scrollRef.current = node; }}>
        <SortableContext items={issues.map((issue) => issue.id)} strategy={verticalListSortingStrategy}>
          {virtualize ? (
            <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const issue = issues[virtualRow.index]!;
                return (
                  <div
                    key={issue.id}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      transform: `translateY(${virtualRow.start}px)`,
                      paddingBottom: 'var(--space-3)',
                    }}
                  >
                    <SortableCard
                      issue={issue}
                      agile={agile}
                      canRank={canRank}
                      focused={focusedId === issue.id}
                      dragging={draggingId === issue.id}
                      onOpen={() => onOpen(issue)}
                      onFocus={() => onFocus(issue.id)}
                      onContextMenu={(event) => onContextMenu(issue, event)}
                    />
                  </div>
                );
              })}
            </div>
          ) : (
            issues.map((issue) => (
              <SortableCard
                key={issue.id}
                issue={issue}
                agile={agile}
                canRank={canRank}
                focused={focusedId === issue.id}
                dragging={draggingId === issue.id}
                onOpen={() => onOpen(issue)}
                onFocus={() => onFocus(issue.id)}
                onContextMenu={(event) => onContextMenu(issue, event)}
              />
            ))
          )}
        </SortableContext>

        <button className="btn btn-quiet btn-sm" onClick={onCreate} style={{ justifyContent: 'flex-start' }}>
          <Icon.Plus /> Create
        </button>
      </div>
    </section>
  );
}

function SortableCard({
  issue,
  agile,
  canRank,
  focused,
  dragging,
  onOpen,
  onFocus,
  onContextMenu,
}: {
  issue: IssueView;
  agile: boolean;
  canRank: boolean;
  focused: boolean;
  dragging: boolean;
  onOpen: () => void;
  onFocus: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: issue.id,
    disabled: !canRank,
  });

  return (
    <BoardCard
      ref={setNodeRef}
      issue={issue}
      agile={agile}
      focused={focused}
      dragging={dragging || isDragging}
      onOpen={onOpen}
      onContextMenu={onContextMenu}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      dragHandleProps={{ ...attributes, ...listeners, onFocus }}
    />
  );
}

// ---------------------------------------------------------------------------

interface Lane {
  id: string;
  label: string;
  columns: { status: Status; issues: IssueView[] }[];
}

function buildLanes(issues: IssueView[], swimlane: Swimlane): Lane[] {
  const byStatus = (subset: IssueView[]) => {
    const map = new Map<string, IssueView[]>();
    for (const issue of subset) {
      const list = map.get(issue.status_id) ?? [];
      list.push(issue);
      map.set(issue.status_id, list);
    }
    return map;
  };

  const toColumns = (subset: IssueView[]) => {
    const grouped = byStatus(subset);
    return [...grouped.entries()].map(([statusId, list]) => ({
      status: { id: statusId, name: list[0]?.status_name ?? '' } as Status,
      issues: list.sort((a, b) => (a.rank < b.rank ? -1 : 1)),
    }));
  };

  if (swimlane === 'none') {
    return [{ id: 'all', label: 'All', columns: toColumns(issues) }];
  }

  const keyOf = (issue: IssueView): [string, string] => {
    switch (swimlane) {
      case 'assignee':
        return [issue.assignee_id ?? 'unassigned', issue.assignee_name ?? 'Unassigned'];
      case 'epic':
        return [issue.epic_id ?? 'no-epic', issue.epic_key ?? 'No epic'];
      case 'priority':
        return [issue.priority, issue.priority];
      default:
        return ['all', 'All'];
    }
  };

  const lanes = new Map<string, { label: string; issues: IssueView[] }>();
  for (const issue of issues) {
    const [id, label] = keyOf(issue);
    const lane = lanes.get(id) ?? { label, issues: [] };
    lane.issues.push(issue);
    lanes.set(id, lane);
  }

  return [...lanes.entries()].map(([id, lane]) => ({
    id,
    label: lane.label,
    columns: toColumns(lane.issues),
  }));
}

function labelOf(issues: IssueView[], id: string | number): string {
  const issue = issues.find((candidate) => candidate.id === String(id));
  return issue ? `${issue.key}, ${issue.summary}` : 'card';
}

function describeTarget(data: BoardData, id: string | number): string {
  const raw = String(id);
  if (raw.startsWith('column:')) {
    return data.statuses.find((status) => status.id === raw.slice(7))?.name ?? 'a column';
  }
  const issue = data.issues.find((candidate) => candidate.id === raw);
  return issue ? `${issue.key} in ${issue.status_name}` : 'a position';
}

