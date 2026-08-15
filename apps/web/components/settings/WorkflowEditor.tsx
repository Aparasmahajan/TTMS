'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ANY_STATUS, type Status, type StatusCategory, type Transition } from '@ttms/shared';
import { ApiError, apiGet, apiPut } from '@/lib/client/api';
import { toast } from '@/lib/client/stores';
import { GuardedButton, Icon, Modal, SkeletonRows } from '@/components/primitives';

interface WorkflowData {
  statuses: Status[];
  transitions: Transition[];
}

interface DraftStatus {
  id?: string;
  name: string;
  category: StatusCategory;
  order_index: number;
  wip_limit: number | null;
  /** Local handle, so a not-yet-saved status can still be wired into the matrix. */
  localId: string;
}

interface DraftTransition {
  from: string;
  to: string;
  name: string;
  allowed_role_keys: string[];
  required_fields: string[];
  auto_assign_to_actor: boolean;
}

const CATEGORIES: { value: StatusCategory; label: string }[] = [
  { value: 'todo', label: 'To do' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'done', label: 'Done' },
];

/**
 * Two panes: a reorderable list of statuses on the left, a from×to matrix on the right,
 * with per-transition settings in a side panel. No node-graph canvas — a matrix is
 * faster to read and to edit, and it makes an unreachable status obvious.
 */
export function WorkflowEditor({
  projectId,
  deniedReason,
}: {
  projectId: string;
  deniedReason: string | null;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['workflow', projectId];

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiGet<WorkflowData>(`/projects/${projectId}/workflow`, signal),
  });

  const [statuses, setStatuses] = useState<DraftStatus[]>([]);
  const [transitions, setTransitions] = useState<Map<string, DraftTransition>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  const [remap, setRemap] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!data) return;
    setStatuses(
      data.statuses.map((status) => ({
        id: status.id,
        localId: status.id,
        name: status.name,
        category: status.category,
        order_index: status.order_index,
        wip_limit: status.wip_limit,
      })),
    );
    const map = new Map<string, DraftTransition>();
    for (const transition of data.transitions) {
      map.set(`${transition.from_status_id}→${transition.to_status_id}`, {
        from: transition.from_status_id,
        to: transition.to_status_id,
        name: transition.name,
        allowed_role_keys: transition.allowed_role_keys,
        required_fields: transition.required_fields,
        auto_assign_to_actor: transition.auto_assign_to_actor,
      });
    }
    setTransitions(map);
    setDirty(false);
  }, [data]);

  const save = useMutation({
    mutationFn: () =>
      apiPut<WorkflowData>(`/projects/${projectId}/workflow`, {
        statuses: statuses.map((status, index) => ({
          ...(status.id ? { id: status.id } : {}),
          name: status.name,
          category: status.category,
          order_index: index,
          wip_limit: status.wip_limit,
        })),
        transitions: [...transitions.values()].map((transition) => ({
          from_status_id: transition.from,
          to_status_id: transition.to,
          name: transition.name,
          allowed_role_keys: transition.allowed_role_keys,
          required_fields: transition.required_fields,
          auto_assign_to_actor: transition.auto_assign_to_actor,
        })),
        ...(Object.keys(remap).length > 0 ? { statusRemap: remap } : {}),
      }),
    onSuccess: () => {
      toast('Workflow saved', 'success');
      setDirty(false);
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['board'] });
    },
    onError: (caught) => {
      if (caught instanceof ApiError && caught.code === 'conflict') {
        const details = caught.details as { statusId?: string; issueCount?: number } | undefined;
        toast(caught.message, 'error');
        if (details?.statusId) {
          const target = statuses[0]?.id;
          if (target) setRemap((current) => ({ ...current, [details.statusId!]: target }));
        }
        return;
      }
      toast(caught instanceof ApiError ? caught.message : 'Could not save the workflow', 'error');
    },
  });

  if (isLoading) return <SkeletonRows rows={8} columns={4} />;

  const toggle = (from: string, to: string) => {
    if (from === to) return;
    const key = `${from}→${to}`;
    setTransitions((current) => {
      const next = new Map(current);
      if (next.has(key)) next.delete(key);
      else {
        const target = statuses.find((status) => status.localId === to);
        next.set(key, {
          from,
          to,
          name: target?.name ?? 'Move',
          allowed_role_keys: [],
          required_fields: target?.category === 'done' ? ['resolution'] : [],
          auto_assign_to_actor: false,
        });
      }
      return next;
    });
    setDirty(true);
  };

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= statuses.length) return;
    const next = [...statuses];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    setStatuses(next);
    setDirty(true);
  };

  const rows = [{ localId: ANY_STATUS, name: 'Any status', category: 'todo' as StatusCategory }, ...statuses];

  return (
    <div className="grid-2" style={{ gridTemplateColumns: '280px minmax(0, 1fr)', alignItems: 'start' }}>
      {/* statuses */}
      <div className="panel">
        <div className="panel-header">
          <span className="panel-title">Statuses</span>
          <GuardedButton
            className="btn btn-sm"
            deniedReason={deniedReason}
            onClick={() => {
              setStatuses((current) => [
                ...current,
                {
                  localId: `new-${Math.random().toString(36).slice(2)}`,
                  name: 'New status',
                  category: 'todo',
                  order_index: current.length,
                  wip_limit: null,
                },
              ]);
              setDirty(true);
            }}
          >
            <Icon.Plus /> Add
          </GuardedButton>
        </div>

        {statuses.map((status, index) => (
          <div key={status.localId} className="rail-row" style={{ gridTemplateColumns: '1fr auto' }}>
            <div className="col" style={{ gap: 'var(--space-2)' }}>
              <input
                className="input"
                style={{ height: 22 }}
                value={status.name}
                disabled={Boolean(deniedReason)}
                aria-label={`Status ${index + 1} name`}
                onChange={(event) => {
                  setStatuses((current) =>
                    current.map((candidate) =>
                      candidate.localId === status.localId ? { ...candidate, name: event.target.value } : candidate,
                    ),
                  );
                  setDirty(true);
                }}
              />
              <div className="row-tight">
                <select
                  className="select"
                  style={{ height: 20, fontSize: 'var(--text-metadata)' }}
                  value={status.category}
                  disabled={Boolean(deniedReason)}
                  aria-label={`${status.name} category`}
                  onChange={(event) => {
                    setStatuses((current) =>
                      current.map((candidate) =>
                        candidate.localId === status.localId
                          ? { ...candidate, category: event.target.value as StatusCategory }
                          : candidate,
                      ),
                    );
                    setDirty(true);
                  }}
                >
                  {CATEGORIES.map((category) => (
                    <option key={category.value} value={category.value}>
                      {category.label}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  style={{ height: 20, width: 62, fontSize: 'var(--text-metadata)' }}
                  type="number"
                  min={1}
                  placeholder="WIP"
                  value={status.wip_limit ?? ''}
                  disabled={Boolean(deniedReason)}
                  aria-label={`${status.name} work-in-progress limit`}
                  onChange={(event) => {
                    setStatuses((current) =>
                      current.map((candidate) =>
                        candidate.localId === status.localId
                          ? { ...candidate, wip_limit: event.target.value ? Number(event.target.value) : null }
                          : candidate,
                      ),
                    );
                    setDirty(true);
                  }}
                />
              </div>
            </div>
            <div className="col" style={{ gap: 2 }}>
              <button className="btn btn-quiet btn-sm btn-icon" onClick={() => move(index, -1)} aria-label={`Move ${status.name} up`} disabled={Boolean(deniedReason)}>
                ↑
              </button>
              <button className="btn btn-quiet btn-sm btn-icon" onClick={() => move(index, 1)} aria-label={`Move ${status.name} down`} disabled={Boolean(deniedReason)}>
                ↓
              </button>
              <button
                className="btn btn-quiet btn-sm btn-icon"
                aria-label={`Remove ${status.name}`}
                disabled={Boolean(deniedReason) || statuses.length === 1}
                onClick={() => {
                  setStatuses((current) => current.filter((candidate) => candidate.localId !== status.localId));
                  setTransitions((current) => {
                    const next = new Map(current);
                    for (const [key, value] of current) {
                      if (value.from === status.localId || value.to === status.localId) next.delete(key);
                    }
                    return next;
                  });
                  setDirty(true);
                }}
              >
                <Icon.Close />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* matrix */}
      <div className="panel">
        <div className="panel-header">
          <span className="panel-title">Transitions</span>
          <div className="row">
            {dirty && <span className="meta">Unsaved changes</span>}
            <GuardedButton
              className="btn btn-primary btn-sm"
              deniedReason={deniedReason}
              disabled={!dirty || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? 'Saving…' : 'Save workflow'}
            </GuardedButton>
          </div>
        </div>

        <div className="panel-body scroll-x">
          <table className="table">
            <caption className="visually-hidden">
              Transition matrix. Rows are the status an issue is leaving, columns the status it may enter.
            </caption>
            <thead>
              <tr>
                <th style={{ position: 'sticky', left: 0, zIndex: 2 }}>From ↓ / To →</th>
                {statuses.map((status) => (
                  <th key={status.localId} style={{ writingMode: 'vertical-rl', height: 90 }}>
                    {status.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.localId}>
                  <th scope="row" style={{ position: 'sticky', left: 0, background: 'var(--surface)', zIndex: 1 }}>
                    {row.name}
                  </th>
                  {statuses.map((column) => {
                    const key = `${row.localId}→${column.localId}`;
                    const enabled = transitions.has(key);
                    const same = row.localId === column.localId;
                    return (
                      <td key={column.localId} style={{ textAlign: 'center' }}>
                        {same ? (
                          <span className="meta">—</span>
                        ) : (
                          <span className="row-tight" style={{ justifyContent: 'center' }}>
                            <input
                              type="checkbox"
                              checked={enabled}
                              disabled={Boolean(deniedReason)}
                              aria-label={`Allow ${row.name} to ${column.name}`}
                              onChange={() => toggle(row.localId, column.localId)}
                            />
                            {enabled && (
                              <button
                                className="btn btn-quiet btn-sm btn-icon"
                                aria-label={`Settings for ${row.name} to ${column.name}`}
                                onClick={() => setEditing(key)}
                              >
                                <Icon.Settings />
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="meta" style={{ marginTop: 'var(--space-5)' }}>
            The <strong>Any status</strong> row is the wildcard: a transition from it applies from anywhere, which is how
            a global cancel or reopen is built. Entering a done-category status always requires a resolution, whether or
            not it is listed below.
          </p>
        </div>
      </div>

      {editing && transitions.get(editing) && (
        <TransitionSettings
          transition={transitions.get(editing)!}
          statusNames={new Map(statuses.map((status) => [status.localId, status.name]))}
          onClose={() => setEditing(null)}
          onSave={(updated) => {
            setTransitions((current) => new Map(current).set(editing, updated));
            setDirty(true);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function TransitionSettings({
  transition,
  statusNames,
  onClose,
  onSave,
}: {
  transition: DraftTransition;
  statusNames: Map<string, string>;
  onClose: () => void;
  onSave: (transition: DraftTransition) => void;
}) {
  const [draft, setDraft] = useState(transition);

  return (
    <Modal
      title={`${statusNames.get(draft.from) ?? 'Any status'} → ${statusNames.get(draft.to) ?? ''}`}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => onSave(draft)}>
            Apply
          </button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="transition-name">
          Button label
        </label>
        <input
          id="transition-name"
          className="input"
          data-autofocus
          value={draft.name}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </div>

      <div className="field">
        <label className="field-label" htmlFor="transition-roles">
          Restrict to role keys
        </label>
        <input
          id="transition-roles"
          className="input mono"
          placeholder="org_admin, project_lead"
          value={draft.allowed_role_keys.join(', ')}
          onChange={(event) =>
            setDraft({
              ...draft,
              allowed_role_keys: event.target.value.split(',').map((key) => key.trim()).filter(Boolean),
            })
          }
        />
        <span className="field-hint">Leave empty to allow anyone who holds issue.transition.</span>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="transition-fields">
          Required fields
        </label>
        <input
          id="transition-fields"
          className="input mono"
          placeholder="resolution, assignee_id"
          value={draft.required_fields.join(', ')}
          onChange={(event) =>
            setDraft({
              ...draft,
              required_fields: event.target.value.split(',').map((field) => field.trim()).filter(Boolean),
            })
          }
        />
      </div>

      <label className="checkbox-row">
        <input
          type="checkbox"
          checked={draft.auto_assign_to_actor}
          onChange={(event) => setDraft({ ...draft, auto_assign_to_actor: event.target.checked })}
        />
        Assign the issue to whoever makes this transition
      </label>
    </Modal>
  );
}
