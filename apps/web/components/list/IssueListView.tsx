'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  QUERY_FIELDS,
  chipsToQuery,
  queryToChips,
  serializeQuery,
  tryParseQuery,
  type FilterChip,
  type IssuePriority,
  type IssueView,
  type OrderBy,
  type Project,
  type SavedFilter,
} from '@ttms/shared';
import { ApiError, apiGetWithMeta, apiPatch, apiPost } from '@/lib/client/api';
import { useDebounced, usePermissions } from '@/lib/client/hooks';
import { browseHref } from '@/lib/client/result-set';
import { toast } from '@/lib/client/stores';
import {
  Avatar,
  EmptyState,
  ErrorState,
  GuardedButton,
  Icon,
  Modal,
  SkeletonRows,
  TypeMarker,
  formatRelative,
} from '@/components/primitives';

/**
 * The dense list. All filter state lives in the URL, so a view can be pasted into chat.
 *
 * The chip bar and the text query box are two editors over one JSON query object: chips
 * serialize to text, text parses back to chips whenever it is simple enough to.
 */

const ALL_COLUMNS = [
  { id: 'key', label: 'Key', width: 96 },
  { id: 'type', label: 'Type', width: 40 },
  { id: 'summary', label: 'Summary', width: 0 },
  { id: 'status', label: 'Status', width: 130 },
  { id: 'assignee', label: 'Assignee', width: 140 },
  { id: 'reporter', label: 'Reporter', width: 140 },
  { id: 'priority', label: 'Priority', width: 80 },
  { id: 'points', label: 'Points', width: 60 },
  { id: 'labels', label: 'Labels', width: 150 },
  { id: 'sprint', label: 'Sprint', width: 130 },
  { id: 'created', label: 'Created', width: 100 },
  { id: 'updated', label: 'Updated', width: 100 },
] as const;

type ColumnId = (typeof ALL_COLUMNS)[number]['id'];

const DEFAULT_COLUMNS: ColumnId[] = ['key', 'type', 'summary', 'status', 'assignee', 'priority', 'updated'];

/** The bounds a column can be dragged or arrow-keyed between, announced by the resizer. */
const MIN_COLUMN_WIDTH = 40;
const MAX_COLUMN_WIDTH = 600;
const ROW_HEIGHT = 28;

export function IssueListView({ projectKey, projectId }: { projectKey?: string; projectId?: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const permissions = usePermissions(projectId ?? null);

  const urlQuery = searchParams.get('q') ?? (projectKey ? `project = "${projectKey}"` : '');
  const [queryText, setQueryText] = useState(urlQuery);
  const [columns, setColumns] = useState<ColumnId[]>(DEFAULT_COLUMNS);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [lastClicked, setLastClicked] = useState<string | null>(null);
  const [savingFilter, setSavingFilter] = useState(false);
  const [showColumns, setShowColumns] = useState(false);

  const debouncedQuery = useDebounced(queryText, 300);
  const parsed = useMemo(() => tryParseQuery(debouncedQuery), [debouncedQuery]);
  const parseError = 'error' in parsed ? parsed.error : null;
  const query = 'query' in parsed ? parsed.query : null;
  const chips = query ? queryToChips(query) : null;

  // The URL is the source of truth for the view, so it survives a paste and a refresh.
  useEffect(() => {
    if (parseError) return;
    const params = new URLSearchParams(searchParams.toString());
    if (debouncedQuery) params.set('q', debouncedQuery);
    else params.delete('q');
    const next = `${window.location.pathname}?${params.toString()}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      router.replace(next, { scroll: false });
    }
  }, [debouncedQuery, parseError, router, searchParams]);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['issues', debouncedQuery, parseError !== null],
    queryFn: ({ signal }) =>
      apiGetWithMeta<IssueView[]>(`/issues?query=${encodeURIComponent(debouncedQuery)}&limit=200`, signal),
    enabled: parseError === null,
    placeholderData: (previous) => previous,
  });

  const issues = data?.data ?? [];
  const total = Number(data?.meta?.total ?? issues.length);

  const { data: filters } = useQuery({
    queryKey: ['filters'],
    queryFn: ({ signal }) => apiGetWithMeta<SavedFilter[]>('/filters', signal).then((result) => result.data),
  });

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGetWithMeta<Project[]>('/projects', signal).then((result) => result.data),
  });

  const bulk = useMutation({
    mutationFn: (action: Record<string, unknown>) =>
      apiPost<{ succeeded: string[]; failed: { id: string; message: string }[] }>('/issues/bulk', {
        issue_ids: selected,
        action,
      }),
    onSuccess: (result) => {
      if (result.failed.length > 0) {
        toast(`${result.succeeded.length} updated, ${result.failed.length} refused: ${result.failed[0]!.message}`, 'error');
      } else {
        toast(`${result.succeeded.length} issue(s) updated`, 'success');
      }
      setSelected([]);
      void queryClient.invalidateQueries({ queryKey: ['issues'] });
    },
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Bulk action failed', 'error'),
  });

  /** The detail screen steps through this exact ordering; see lib/client/result-set.ts. */
  const hrefFor = useCallback(
    (issueKey: string) => browseHref(issueKey, { kind: 'list', query: debouncedQuery }),
    [debouncedQuery],
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: issues.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  const gridTemplate = columns
    .map((id) => {
      const column = ALL_COLUMNS.find((candidate) => candidate.id === id)!;
      const width = widths[id] ?? column.width;
      return width === 0 ? 'minmax(220px, 1fr)' : `${width}px`;
    })
    .join(' ');

  const applyChips = useCallback(
    (nextChips: FilterChip[], orderBy: OrderBy[]) => {
      setQueryText(serializeQuery(chipsToQuery(nextChips, orderBy)));
    },
    [],
  );

  function toggleSort(columnId: ColumnId) {
    if (!query) return;
    const field = (columnId === 'summary' ? 'text' : columnId) as OrderBy['field'];
    if (!QUERY_FIELDS.includes(field)) return;
    const existing = query.orderBy[0];
    const direction: 'asc' | 'desc' = existing?.field === field && existing.direction === 'asc' ? 'desc' : 'asc';
    setQueryText(serializeQuery({ ...query, orderBy: [{ field, direction }] }));
  }

  /** Column widths are a per-session preference: dragged with the pointer, nudged with the arrows. */
  function resizeTo(columnId: ColumnId, width: number) {
    setWidths((current) => ({
      ...current,
      [columnId]: Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, Math.round(width))),
    }));
  }

  function startResize(event: React.PointerEvent, columnId: ColumnId, startWidth: number) {
    event.preventDefault();
    const startX = event.clientX;
    const onMove = (move: PointerEvent) => resizeTo(columnId, startWidth + move.clientX - startX);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function toggleRow(issueId: string, event: React.MouseEvent) {
    if (event.shiftKey && lastClicked) {
      const ordered = issues.map((issue) => issue.id);
      const from = ordered.indexOf(lastClicked);
      const to = ordered.indexOf(issueId);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        setSelected([...new Set([...selected, ...ordered.slice(start, end + 1)])]);
        return;
      }
    }
    setSelected((current) =>
      current.includes(issueId) ? current.filter((id) => id !== issueId) : [...current, issueId],
    );
    setLastClicked(issueId);
  }

  return (
    <>
      <div className="toolbar">
        {/* chips */}
        {chips !== null ? (
          <>
            {chips.map((chip, index) => (
              <span key={`${chip.field}-${index}`} className="chip chip-removable">
                <span className="meta">{chip.field}</span>
                <span>{chip.comparator}</span>
                <strong>{describeValue(chip)}</strong>
                <button
                  className="btn btn-quiet btn-sm btn-icon"
                  aria-label={`Remove ${chip.field} filter`}
                  onClick={() => applyChips(chips.filter((_, position) => position !== index), query?.orderBy ?? [])}
                >
                  <Icon.Close />
                </button>
              </span>
            ))}
            <AddChip
              projects={projects ?? []}
              onAdd={(chip) => applyChips([...chips, chip], query?.orderBy ?? [])}
            />
          </>
        ) : (
          <span className="chip" title="This query is more complex than the chips can show">
            Advanced query
          </span>
        )}

        <div className="spacer" />
        <span className="meta">{total} issues</span>

        <div style={{ position: 'relative' }}>
          <button className="btn btn-sm" onClick={() => setShowColumns((value) => !value)} aria-expanded={showColumns}>
            Columns
          </button>
          {showColumns && (
            <>
              <div style={{ position: 'fixed', inset: 0 }} onClick={() => setShowColumns(false)} aria-hidden />
              <div className="popover" style={{ top: '100%', right: 0 }}>
                {ALL_COLUMNS.map((column) => (
                  <label key={column.id} className="menu-item">
                    <input
                      type="checkbox"
                      checked={columns.includes(column.id)}
                      onChange={(event) =>
                        setColumns((current) =>
                          event.target.checked
                            ? ALL_COLUMNS.filter((candidate) => [...current, column.id].includes(candidate.id)).map((c) => c.id)
                            : current.filter((id) => id !== column.id),
                        )
                      }
                    />
                    {column.label}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>

        <GuardedButton className="btn btn-sm" deniedReason={permissions.reason('filter.save')} onClick={() => setSavingFilter(true)}>
          Save filter
        </GuardedButton>
      </div>

      {/* query language escape hatch */}
      <div className="toolbar" style={{ gap: 'var(--space-3)' }}>
        <label className="visually-hidden" htmlFor="query-text">
          Query
        </label>
        <input
          id="query-text"
          className={parseError ? 'input input-invalid mono' : 'input mono'}
          style={{ flex: 1 }}
          value={queryText}
          onChange={(event) => setQueryText(event.target.value)}
          placeholder={'project = "OPS" AND status IN ("Open","In Progress") AND assignee = currentUser() ORDER BY updated DESC'}
          aria-invalid={Boolean(parseError)}
          aria-describedby={parseError ? 'query-error' : undefined}
          spellCheck={false}
        />
        {(filters ?? []).length > 0 && (
          <select
            className="select"
            style={{ width: 170 }}
            value=""
            aria-label="Saved filters"
            onChange={(event) => {
              const filter = (filters ?? []).find((candidate) => candidate.id === event.target.value);
              if (filter) setQueryText(serializeQuery(filter.query as never));
            }}
          >
            <option value="">Saved filters…</option>
            {(filters ?? []).map((filter) => (
              <option key={filter.id} value={filter.id}>
                {filter.name}
                {filter.shared ? ' (shared)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {parseError && (
        <div className="banner banner-danger" id="query-error" role="alert">
          <Icon.Warning />
          {parseError.message} (position {parseError.position})
        </div>
      )}

      {/* bulk action bar */}
      {selected.length > 0 && (
        <div className="toolbar" role="region" aria-label="Bulk actions">
          <strong style={{ fontSize: 'var(--text-small)' }}>{selected.length} selected</strong>
          <BulkActions
            selected={selected}
            issues={issues}
            permissions={permissions}
            onAction={(action) => bulk.mutate(action)}
          />
          <div className="spacer" />
          <button className="btn btn-sm" onClick={() => setSelected([])}>
            Clear selection
          </button>
        </div>
      )}

      {/* header */}
      <div className="list-grid list-header" style={{ gridTemplateColumns: `28px ${gridTemplate}` }}>
        <input
          type="checkbox"
          aria-label="Select all"
          checked={selected.length > 0 && selected.length === issues.length}
          ref={(node) => {
            if (node) node.indeterminate = selected.length > 0 && selected.length < issues.length;
          }}
          onChange={(event) => setSelected(event.target.checked ? issues.map((issue) => issue.id) : [])}
        />
        {columns.map((id) => {
          const column = ALL_COLUMNS.find((candidate) => candidate.id === id)!;
          const sorted = query?.orderBy[0]?.field === (id === 'summary' ? 'text' : id);
          return (
            <span key={id} className="row-tight" style={{ minWidth: 0, gap: 0 }}>
              <button
                className="btn btn-quiet btn-sm truncate"
                style={{ justifyContent: 'flex-start', height: 'auto', padding: 0, border: 0, flex: '1 1 auto' }}
                onClick={() => toggleSort(id)}
                // `aria-sort` belongs on a columnheader, not on a button — it is invalid
                // here and axe rejects it. The state goes into the accessible name instead,
                // which is what a screen reader announces on focus either way.
                aria-label={
                  sorted
                    ? `${column.label}, sorted ${query!.orderBy[0]!.direction === 'asc' ? 'ascending' : 'descending'}`
                    : `${column.label}, not sorted`
                }
              >
                {column.label}
                {sorted && (query!.orderBy[0]!.direction === 'asc' ? ' ↑' : ' ↓')}
              </button>
              {/* The flexible summary column is the filler and has no fixed width to drag. */}
              {column.width > 0 && (
                <span
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize the ${column.label} column`}
                  // A focusable separator is a *window splitter*, and the spec requires its
                  // current value: without aria-valuenow a screen reader can announce the
                  // control but not what the arrow keys just did.
                  aria-valuenow={widths[id] ?? column.width}
                  aria-valuemin={MIN_COLUMN_WIDTH}
                  aria-valuemax={MAX_COLUMN_WIDTH}
                  tabIndex={0}
                  className="column-resizer"
                  onPointerDown={(event) => startResize(event, id, widths[id] ?? column.width)}
                  onKeyDown={(event) => {
                    const delta = event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0;
                    if (delta === 0) return;
                    event.preventDefault();
                    resizeTo(id, (widths[id] ?? column.width) + delta);
                  }}
                />
              )}
            </span>
          );
        })}
      </div>

      {/* rows */}
      <div className="main-scroll" ref={scrollRef}>
        {isLoading && <SkeletonRows rows={14} columns={columns.length} />}

        {isError && (
          <div className="page">
            <ErrorState body={error instanceof ApiError ? error.message : 'Could not load issues.'} onRetry={() => void refetch()} />
          </div>
        )}

        {!isLoading && !isError && issues.length === 0 && (
          <div className="page">
            <EmptyState
              title="No issues match"
              body="Nothing matches this query. Remove a filter, or widen the date range."
            />
          </div>
        )}

        {!isLoading && issues.length > 0 && (
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const issue = issues[virtualRow.index]!;
              return (
                <div
                  key={issue.id}
                  className={`list-grid${selected.includes(issue.id) ? ' list-grid-selected' : ''}`}
                  style={{
                    gridTemplateColumns: `28px ${gridTemplate}`,
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  // Not `aria-selected`: that attribute is only allowed inside a listbox,
                  // grid or tree, and this row is a plain div carrying a checkbox. The
                  // checkbox already carries the state, both to the eye and to a screen
                  // reader, so the row needs an attribute for styling and nothing more.
                  data-selected={selected.includes(issue.id) || undefined}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select ${issue.key}`}
                    checked={selected.includes(issue.id)}
                    onClick={(event) => toggleRow(issue.id, event)}
                    onChange={() => undefined}
                  />
                  {columns.map((id) => (
                    <Cell key={id} column={id} issue={issue} permissions={permissions} href={hrefFor(issue.key)} />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {savingFilter && (
        <SaveFilterModal
          query={queryText}
          projectId={projectId ?? null}
          columns={columns}
          canShare={permissions.reason('filter.share')}
          onClose={() => setSavingFilter(false)}
          onSaved={() => {
            setSavingFilter(false);
            void queryClient.invalidateQueries({ queryKey: ['filters'] });
          }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function Cell({
  column,
  issue,
  permissions,
  href,
}: {
  column: ColumnId;
  issue: IssueView;
  permissions: ReturnType<typeof usePermissions>;
  /** Carries this list's ordering into the detail screen, for previous/next (§8.5). */
  href: string;
}) {
  switch (column) {
    case 'key':
      return (
        <Link className="mono meta" href={href}>
          {issue.key}
        </Link>
      );
    case 'type':
      return <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />;
    case 'summary':
      return (
        // Isolated for the same reason as on the card: the columns either side of this one
        // are left-to-right whatever the row happens to contain.
        <Link href={href} className="truncate" style={{ color: 'var(--ink)' }} dir="auto">
          {issue.summary}
        </Link>
      );
    case 'status':
      return <InlineStatus issue={issue} permissions={permissions} />;
    case 'assignee':
      return (
        <span className="row-tight truncate">
          <Avatar name={issue.assignee_name} size="sm" />
          <span className="truncate">{issue.assignee_name ?? 'Unassigned'}</span>
        </span>
      );
    case 'reporter':
      return <span className="truncate">{issue.reporter_name ?? '—'}</span>;
    case 'priority':
      return <InlinePriority issue={issue} permissions={permissions} />;
    case 'points':
      return <span className="meta">{issue.story_points ?? '—'}</span>;
    case 'labels':
      return <span className="truncate meta">{issue.labels.join(', ') || '—'}</span>;
    case 'sprint':
      return <span className="truncate meta">{issue.sprint_id ? 'In sprint' : '—'}</span>;
    case 'created':
      return <span className="meta">{formatRelative(issue.created_at)}</span>;
    case 'updated':
      return <span className="meta">{formatRelative(issue.updated_at)}</span>;
    default:
      return <span />;
  }
}

/** Status, assignee and priority are editable directly in the row. */
function InlineStatus({ issue, permissions }: { issue: IssueView; permissions: ReturnType<typeof usePermissions> }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data } = useQuery({
    queryKey: ['issue-transitions', issue.id],
    queryFn: ({ signal }) =>
      apiGetWithMeta<{ transitions: { to_status_id: string; name: string; requiredFields: string[] }[] }>(
        `/issues/${issue.id}`,
        signal,
      ).then((result) => result.data),
    enabled: open,
  });

  const denied = permissions.reason('issue.transition');

  return (
    <span style={{ position: 'relative' }}>
      <button
        className="chip chip-button truncate"
        onClick={() => !denied && setOpen((value) => !value)}
        disabled={Boolean(denied)}
        title={denied ?? 'Change status'}
      >
        {issue.status_name}
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', left: 0 }}>
            {(data?.transitions ?? []).map((option) => (
              <button
                key={option.to_status_id}
                className="menu-item"
                onClick={async () => {
                  setOpen(false);
                  try {
                    await apiPost(`/issues/${issue.id}/transition`, {
                      updated_at: issue.updated_at,
                      to_status_id: option.to_status_id,
                      resolution: option.requiredFields.includes('resolution') ? 'Completed' : null,
                    });
                    void queryClient.invalidateQueries({ queryKey: ['issues'] });
                  } catch (caught) {
                    toast(caught instanceof ApiError ? caught.message : 'Transition failed', 'error');
                  }
                }}
              >
                {option.name}
              </button>
            ))}
            {(data?.transitions ?? []).length === 0 && <div className="menu-item muted">No transitions</div>}
          </div>
        </>
      )}
    </span>
  );
}

function InlinePriority({ issue, permissions }: { issue: IssueView; permissions: ReturnType<typeof usePermissions> }) {
  const queryClient = useQueryClient();
  const denied = permissions.reason('issue.edit.any');
  return (
    <select
      className="select"
      style={{ height: 20, fontSize: 'var(--text-metadata)', border: 0, background: 'transparent' }}
      value={issue.priority}
      disabled={Boolean(denied)}
      title={denied ?? 'Change priority'}
      aria-label={`Priority of ${issue.key}`}
      onChange={async (event) => {
        try {
          await apiPatch(`/issues/${issue.id}`, {
            updated_at: issue.updated_at,
            priority: event.target.value as IssuePriority,
          });
          void queryClient.invalidateQueries({ queryKey: ['issues'] });
        } catch (caught) {
          toast(caught instanceof ApiError ? caught.message : 'Could not change priority', 'error');
        }
      }}
    >
      {(['highest', 'high', 'medium', 'low', 'lowest'] as const).map((priority) => (
        <option key={priority} value={priority}>
          {priority}
        </option>
      ))}
    </select>
  );
}

function BulkActions({
  selected,
  issues,
  permissions,
  onAction,
}: {
  selected: string[];
  issues: IssueView[];
  permissions: ReturnType<typeof usePermissions>;
  onAction: (action: Record<string, unknown>) => void;
}) {
  const [label, setLabel] = useState('');
  const projectIds = new Set(issues.filter((issue) => selected.includes(issue.id)).map((issue) => issue.project_id));
  const mixed = projectIds.size > 1;

  return (
    <div className="row" style={{ flexWrap: 'wrap' }}>
      <select
        className="select"
        style={{ width: 130 }}
        value=""
        aria-label="Set priority"
        disabled={Boolean(permissions.reason('issue.edit.any'))}
        onChange={(event) => event.target.value && onAction({ kind: 'set_priority', priority: event.target.value })}
      >
        <option value="">Priority…</option>
        {(['highest', 'high', 'medium', 'low', 'lowest'] as const).map((priority) => (
          <option key={priority} value={priority}>
            {priority}
          </option>
        ))}
      </select>

      <div className="row-tight">
        <input
          className="input"
          style={{ width: 120 }}
          placeholder="Add label"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          aria-label="Label to add"
        />
        <GuardedButton
          className="btn btn-sm"
          deniedReason={permissions.reason('issue.edit.any')}
          disabled={!label}
          onClick={() => {
            onAction({ kind: 'add_label', label });
            setLabel('');
          }}
        >
          Add
        </GuardedButton>
      </div>

      <GuardedButton
        className="btn btn-sm"
        deniedReason={permissions.reason('issue.assign')}
        onClick={() => onAction({ kind: 'assign', assignee_id: null })}
      >
        Unassign
      </GuardedButton>

      <GuardedButton
        className="btn btn-sm btn-danger"
        deniedReason={permissions.reason('issue.delete')}
        onClick={() => {
          if (confirm(`Delete ${selected.length} issue(s)? This cannot be undone.`)) onAction({ kind: 'delete' });
        }}
      >
        Delete
      </GuardedButton>

      {mixed && <span className="meta">Selection spans {projectIds.size} projects — some actions may be refused per issue.</span>}
    </div>
  );
}

function AddChip({ projects, onAdd }: { projects: Project[]; onAdd: (chip: FilterChip) => void }) {
  const [open, setOpen] = useState(false);
  const [field, setField] = useState<FilterChip['field']>('status');
  const [value, setValue] = useState('');

  return (
    <span style={{ position: 'relative' }}>
      <button className="chip chip-button" onClick={() => setOpen((current) => !current)} aria-expanded={open}>
        <Icon.Plus /> Filter
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', left: 0, padding: 'var(--space-4)', minWidth: 240 }}>
            <div className="field">
              <label className="field-label" htmlFor="chip-field">
                Field
              </label>
              <select
                id="chip-field"
                className="select"
                value={field}
                onChange={(event) => setField(event.target.value as FilterChip['field'])}
              >
                {QUERY_FIELDS.map((candidate) => (
                  <option key={candidate} value={candidate}>
                    {candidate}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="chip-value">
                Value
              </label>
              {field === 'project' ? (
                <select id="chip-value" className="select" value={value} onChange={(event) => setValue(event.target.value)}>
                  <option value="">Choose…</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.key}>
                      {project.key}
                    </option>
                  ))}
                </select>
              ) : (
                <input id="chip-value" className="input" value={value} onChange={(event) => setValue(event.target.value)} />
              )}
            </div>
            <button
              className="btn btn-primary btn-sm"
              disabled={!value}
              onClick={() => {
                onAdd({ op: 'cmp', field, comparator: '=', value: { kind: 'literal', value } });
                setValue('');
                setOpen(false);
              }}
            >
              Add filter
            </button>
          </div>
        </>
      )}
    </span>
  );
}

function SaveFilterModal({
  query,
  projectId,
  columns,
  canShare,
  onClose,
  onSaved,
}: {
  query: string;
  projectId: string | null;
  columns: string[];
  canShare: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = tryParseQuery(query);

  return (
    <Modal
      title="Save filter"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!name || 'error' in parsed}
            onClick={async () => {
              if ('error' in parsed) return;
              try {
                await apiPost('/filters', {
                  name,
                  project_id: projectId,
                  query: parsed.query,
                  columns,
                  shared,
                });
                toast(`Saved "${name}"`, 'success');
                onSaved();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not save the filter');
              }
            }}
          >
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
        <label className="field-label" htmlFor="filter-name">
          Name
        </label>
        <input id="filter-name" className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <span className="field-label">Query</span>
        <code className="wrap-anywhere">{query || '(everything)'}</code>
      </div>
      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={shared}
          disabled={Boolean(canShare)}
          title={canShare ?? undefined}
          onChange={(event) => setShared(event.target.checked)}
        />
        Share with the organisation
      </label>
    </Modal>
  );
}

function describeValue(chip: FilterChip): string {
  if (chip.value.kind === 'literal') return String(chip.value.value ?? 'empty');
  if (chip.value.kind === 'function') return `${chip.value.name}()`;
  return chip.value.values.join(', ');
}
