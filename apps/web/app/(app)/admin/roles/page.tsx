'use client';

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSION_GROUPS, PERMISSION_LABELS, type PermissionKey, type Role } from '@ttms/shared';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { useMe, usePermissions } from '@/lib/client/hooks';
import { toast } from '@/lib/client/stores';
import { GuardedButton, Icon, Modal, SkeletonRows } from '@/components/primitives';

interface RoleRow extends Role {
  assigned_count: number;
}

/**
 * The permission matrix as a checkbox grid, with role duplication and a preview panel
 * showing what a role can actually reach.
 */
export default function AdminRolesPage() {
  const queryClient = useQueryClient();
  const permissions = usePermissions(null);
  const { data: me } = useMe();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Set<PermissionKey>>(new Set());
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [duplicating, setDuplicating] = useState<RoleRow | null>(null);

  const { data: roles, isLoading } = useQuery({
    queryKey: ['roles'],
    queryFn: ({ signal }) => apiGet<RoleRow[]>('/admin/roles', signal),
  });

  const selected = (roles ?? []).find((role) => role.id === selectedId) ?? roles?.[0] ?? null;

  useEffect(() => {
    if (selected) {
      setDraft(new Set(selected.permissions));
      setDirty(false);
    }
  }, [selected?.id]);

  const manageReason = permissions.reason('admin.roles.manage');
  const held = new Set(me?.orgPermissions ?? []);

  if (isLoading) return <SkeletonRows rows={10} columns={3} />;

  return (
    <div className="grid-2" style={{ gridTemplateColumns: '260px minmax(0, 1fr)', alignItems: 'start' }}>
      <div className="panel">
        <div className="panel-header">
          <span className="panel-title">Roles</span>
          <GuardedButton className="btn btn-sm" deniedReason={manageReason} onClick={() => setCreating(true)}>
            <Icon.Plus /> New
          </GuardedButton>
        </div>
        {(roles ?? []).map((role) => (
          <button
            key={role.id}
            className={selected?.id === role.id ? 'nav-item nav-item-active' : 'nav-item'}
            onClick={() => setSelectedId(role.id)}
            style={{ height: 'auto', paddingTop: 'var(--space-3)', paddingBottom: 'var(--space-3)' }}
          >
            <span className="col" style={{ gap: 0, alignItems: 'flex-start' }}>
              <span>{role.name}</span>
              <span className="meta">
                {role.is_system ? 'system · ' : ''}
                {role.permissions.length} permissions · {role.assigned_count} assigned
              </span>
            </span>
          </button>
        ))}
      </div>

      {selected && (
        <div className="panel">
          <div className="panel-header">
            <div className="col" style={{ gap: 0 }}>
              <span className="panel-title">{selected.name}</span>
              <span className="meta">{selected.description}</span>
            </div>
            <div className="row">
              {selected.is_system && <span className="chip">system role</span>}
              <GuardedButton className="btn btn-sm" deniedReason={manageReason} onClick={() => setDuplicating(selected)}>
                Duplicate
              </GuardedButton>
              <GuardedButton
                className="btn btn-sm btn-danger"
                deniedReason={manageReason ?? (selected.is_system ? 'System roles cannot be deleted. Duplicate it instead.' : null)}
                onClick={async () => {
                  if (!confirm(`Delete ${selected.name}?`)) return;
                  try {
                    await apiDelete(`/admin/roles/${selected.id}`);
                    toast('Role deleted', 'success');
                    setSelectedId(null);
                    void queryClient.invalidateQueries({ queryKey: ['roles'] });
                  } catch (caught) {
                    toast(caught instanceof ApiError ? caught.message : 'Could not delete that role', 'error');
                  }
                }}
              >
                Delete
              </GuardedButton>
              <GuardedButton
                className="btn btn-primary btn-sm"
                deniedReason={manageReason ?? (selected.is_system ? 'System roles cannot be edited. Duplicate it instead.' : null)}
                disabled={!dirty}
                onClick={async () => {
                  try {
                    await apiPatch(`/admin/roles/${selected.id}`, { permissions: [...draft] });
                    toast('Role saved', 'success');
                    setDirty(false);
                    void queryClient.invalidateQueries({ queryKey: ['roles'] });
                    void queryClient.invalidateQueries({ queryKey: ['me'] });
                  } catch (caught) {
                    toast(caught instanceof ApiError ? caught.message : 'Could not save the role', 'error');
                  }
                }}
              >
                Save
              </GuardedButton>
            </div>
          </div>

          <div className="panel-body">
            {selected.is_system && (
              <div className="banner banner-info" style={{ marginBottom: 'var(--space-5)' }}>
                This is one of the five seeded roles. It cannot be edited or deleted — duplicate it and edit the copy.
              </div>
            )}

            {PERMISSION_GROUPS.map((group) => (
              <fieldset key={group.label} style={{ border: 0, padding: 0, margin: '0 0 var(--space-6)' }}>
                <legend className="field-label">{group.label}</legend>
                <div className="grid-2">
                  {group.keys.map((key) => {
                    // Nobody can grant a permission they do not hold themselves.
                    const cannotGrant = !held.has(key);
                    const disabled = Boolean(manageReason) || selected.is_system || cannotGrant;
                    return (
                      <label key={key} className="checkbox-row" title={cannotGrant ? `You do not hold ${key}, so you cannot grant it` : key}>
                        <input
                          type="checkbox"
                          checked={draft.has(key)}
                          disabled={disabled}
                          onChange={(event) => {
                            setDraft((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(key);
                              else next.delete(key);
                              return next;
                            });
                            setDirty(true);
                          }}
                        />
                        <span className="col" style={{ gap: 0 }}>
                          <span>{PERMISSION_LABELS[key]}</span>
                          <span className="meta mono">{key}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            ))}

            <div className="panel" style={{ background: 'var(--surface-sunken)' }}>
              <div className="panel-header">
                <span className="panel-title">What this role can reach</span>
              </div>
              <div className="panel-body">
                <ul style={{ margin: 0, paddingLeft: 'var(--space-6)' }}>
                  <li>{draft.has('project.view') ? 'Sees projects it belongs to' : 'Cannot open any project'}</li>
                  <li>{draft.has('issue.create') ? 'Can create issues' : 'Create button is disabled'}</li>
                  <li>
                    {draft.has('issue.edit.any')
                      ? 'Can edit any issue'
                      : draft.has('issue.edit.own')
                        ? 'Can edit only issues it reported'
                        : 'All issue fields are read-only'}
                  </li>
                  <li>{draft.has('issue.transition') ? 'Can move cards between columns' : 'Board drag and drop is disabled'}</li>
                  <li>{draft.has('sprint.start') ? 'Can start and plan sprints' : 'Sprint controls are disabled'}</li>
                  <li>{draft.has('admin.users.manage') ? 'Reaches the administration screens' : 'No administration access'}</li>
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}

      {(creating || duplicating) && (
        <RoleModal
          source={duplicating}
          onClose={() => {
            setCreating(false);
            setDuplicating(null);
          }}
          onSaved={() => {
            setCreating(false);
            setDuplicating(null);
            void queryClient.invalidateQueries({ queryKey: ['roles'] });
          }}
        />
      )}
    </div>
  );
}

function RoleModal({ source, onClose, onSaved }: { source: RoleRow | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(source ? `${source.name} (copy)` : '');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      title={source ? `Duplicate ${source.name}` : 'New role'}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!name}
            onClick={async () => {
              try {
                if (source) await apiPatch(`/admin/roles/${source.id}`, { duplicateAs: name });
                else await apiPost('/admin/roles', { name, description, permissions: [] });
                toast('Role created', 'success');
                onSaved();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not create that role');
              }
            }}
          >
            Create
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
        <label className="field-label" htmlFor="role-name">
          Name
        </label>
        <input id="role-name" className="input" data-autofocus value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      {!source && (
        <div className="field">
          <label className="field-label" htmlFor="role-description">
            Description
          </label>
          <input id="role-description" className="input" value={description} onChange={(event) => setDescription(event.target.value)} />
        </div>
      )}
    </Modal>
  );
}
