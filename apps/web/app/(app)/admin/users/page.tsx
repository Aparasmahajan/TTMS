'use client';

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Role, User } from '@ttms/shared';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { usePermissions } from '@/lib/client/hooks';
import { toast } from '@/lib/client/stores';
import {
  Avatar,
  EmptyState,
  GuardedButton,
  Icon,
  Modal,
  SkeletonRows,
  formatRelative,
} from '@/components/primitives';

interface AdminUser extends User {
  org_role: Role | null;
  project_count: number;
}

export default function AdminUsersPage() {
  const queryClient = useQueryClient();
  const permissions = usePermissions(null);
  const [inviting, setInviting] = useState(false);
  const [bulkInviting, setBulkInviting] = useState(false);
  const [deactivating, setDeactivating] = useState<AdminUser | null>(null);

  const { data: users, isLoading } = useQuery({
    queryKey: ['admin-users'],
    queryFn: ({ signal }) => apiGet<AdminUser[]>('/admin/users', signal),
  });

  const { data: roles } = useQuery({
    queryKey: ['roles'],
    queryFn: ({ signal }) => apiGet<Role[]>('/admin/roles', signal),
  });

  const manageReason = permissions.reason('admin.users.manage');

  if (isLoading) return <SkeletonRows rows={10} columns={5} />;

  return (
    <>
      <div className="row" style={{ marginBottom: 'var(--space-5)' }}>
        <span className="meta">{(users ?? []).length} people</span>
        <div className="spacer" />
        <GuardedButton className="btn btn-sm" deniedReason={manageReason} onClick={() => setBulkInviting(true)}>
          Bulk invite (CSV)
        </GuardedButton>
        <GuardedButton className="btn btn-primary btn-sm" deniedReason={manageReason} onClick={() => setInviting(true)}>
          <Icon.Plus /> Invite
        </GuardedButton>
      </div>

      <div className="panel">
        {(users ?? []).length === 0 ? (
          <EmptyState title="No users yet" body="Invite someone to get started." />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Person</th>
                <th style={{ width: 110 }}>Status</th>
                <th style={{ width: 170 }}>Organisation role</th>
                <th style={{ width: 90 }}>Projects</th>
                <th style={{ width: 120 }}>Last login</th>
                <th style={{ width: 190 }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {(users ?? []).map((user) => (
                <tr key={user.id}>
                  <td>
                    <span className="row-tight">
                      <Avatar name={user.display_name} size="sm" />
                      <span className="col" style={{ gap: 0 }}>
                        <span>{user.display_name}</span>
                        <span className="meta">{user.email}</span>
                      </span>
                    </span>
                  </td>
                  <td>
                    <span className="chip">{user.status}</span>
                  </td>
                  <td>
                    <select
                      className="select"
                      style={{ height: 22 }}
                      value={user.org_role?.id ?? ''}
                      disabled={Boolean(manageReason)}
                      title={manageReason ?? undefined}
                      aria-label={`Organisation role for ${user.display_name}`}
                      onChange={async (event) => {
                        try {
                          await apiPatch(`/admin/users/${user.id}`, { role_id: event.target.value });
                          void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
                          toast(`${user.display_name} updated`, 'success');
                        } catch (caught) {
                          toast(caught instanceof ApiError ? caught.message : 'Could not change that role', 'error');
                        }
                      }}
                    >
                      <option value="">None</option>
                      {(roles ?? []).map((role) => (
                        <option key={role.id} value={role.id}>
                          {role.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="meta">{user.project_count}</td>
                  <td className="meta">{user.last_login_at ? formatRelative(user.last_login_at) : 'never'}</td>
                  <td>
                    <div className="row-tight">
                      {user.status === 'deactivated' ? (
                        <GuardedButton
                          className="btn btn-sm"
                          deniedReason={manageReason}
                          onClick={async () => {
                            await apiPatch(`/admin/users/${user.id}`, { status: 'active' });
                            void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
                          }}
                        >
                          Reactivate
                        </GuardedButton>
                      ) : (
                        <GuardedButton className="btn btn-sm" deniedReason={manageReason} onClick={() => setDeactivating(user)}>
                          Deactivate
                        </GuardedButton>
                      )}
                      <GuardedButton
                        className="btn btn-sm"
                        deniedReason={manageReason}
                        onClick={async () => {
                          await apiDelete(`/admin/users/${user.id}`);
                          toast(`${user.display_name} signed out everywhere`, 'success');
                        }}
                      >
                        Sign out
                      </GuardedButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <p className="meta" style={{ marginTop: 'var(--space-5)' }}>
        Users are never hard deleted — deactivating keeps their authorship intact and offers to reassign their open
        issues. The last active administrator cannot be demoted or deactivated.
      </p>

      {inviting && (
        <InviteModal
          roles={roles ?? []}
          onClose={() => setInviting(false)}
          onInvited={() => {
            setInviting(false);
            void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
          }}
        />
      )}

      {bulkInviting && (
        <BulkInviteModal
          roles={roles ?? []}
          onClose={() => setBulkInviting(false)}
          onDone={() => {
            setBulkInviting(false);
            void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
          }}
        />
      )}

      {deactivating && (
        <DeactivateModal
          user={deactivating}
          users={(users ?? []).filter((candidate) => candidate.id !== deactivating.id && candidate.status === 'active')}
          onClose={() => setDeactivating(null)}
          onDone={() => {
            setDeactivating(null);
            void queryClient.invalidateQueries({ queryKey: ['admin-users'] });
          }}
        />
      )}
    </>
  );
}

function InviteModal({ roles, onClose, onInvited }: { roles: Role[]; onClose: () => void; onInvited: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [roleId, setRoleId] = useState(roles.find((role) => role.key === 'member')?.id ?? roles[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  if (inviteUrl) {
    return (
      <Modal title="Invitation created" onClose={onInvited}>
        <p>
          Email delivery is stubbed in this build, so share this link directly. It expires in seven days.
        </p>
        <code className="wrap-anywhere">{`${window.location.origin}${inviteUrl}`}</code>
        <div className="row" style={{ marginTop: 'var(--space-5)' }}>
          <button
            className="btn btn-primary"
            onClick={() => {
              void navigator.clipboard?.writeText(`${window.location.origin}${inviteUrl}`);
              toast('Invite link copied', 'success');
            }}
          >
            Copy link
          </button>
          <button className="btn" onClick={onInvited}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Invite someone"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!email || !name || !roleId}
            onClick={async () => {
              try {
                const result = await apiPost<{ inviteUrl: string }>('/admin/users', {
                  email,
                  display_name: name,
                  role_id: roleId,
                });
                setInviteUrl(result.inviteUrl);
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not send that invitation');
              }
            }}
          >
            Invite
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
        <label className="field-label" htmlFor="invite-email">
          Email
        </label>
        <input id="invite-email" className="input" type="email" data-autofocus value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="invite-name">
          Name
        </label>
        <input id="invite-name" className="input" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="invite-role">
          Organisation role
        </label>
        <select id="invite-role" className="select" value={roleId} onChange={(event) => setRoleId(event.target.value)}>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}

function BulkInviteModal({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [csv, setCsv] = useState('email,display_name\n');
  const [roleId, setRoleId] = useState(roles.find((role) => role.key === 'member')?.id ?? roles[0]?.id ?? '');
  const [result, setResult] = useState<{ invited: { email: string }[]; failed: { email: string; reason: string }[] } | null>(null);

  return (
    <Modal
      title="Bulk invite"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={result ? onDone : onClose}>
            {result ? 'Done' : 'Cancel'}
          </button>
          {!result && (
            <button
              className="btn btn-primary"
              onClick={async () => {
                const response = await apiPost<{ invited: { email: string }[]; failed: { email: string; reason: string }[] }>(
                  '/admin/users',
                  { csv, role_id: roleId },
                );
                setResult(response);
              }}
            >
              Invite all
            </button>
          )}
        </>
      }
    >
      {result ? (
        <>
          <p>
            {result.invited.length} invited, {result.failed.length} refused.
          </p>
          {result.failed.length > 0 && (
            <table className="table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                {result.failed.map((row) => (
                  <tr key={row.email}>
                    <td className="mono">{row.email}</td>
                    <td>{row.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : (
        <>
          <div className="field">
            <label className="field-label" htmlFor="bulk-csv">
              CSV — email,name per line
            </label>
            <textarea id="bulk-csv" className="textarea mono" rows={8} value={csv} onChange={(event) => setCsv(event.target.value)} />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="bulk-role">
              Organisation role for everyone
            </label>
            <select id="bulk-role" className="select" value={roleId} onChange={(event) => setRoleId(event.target.value)}>
              {roles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
    </Modal>
  );
}

function DeactivateModal({
  user,
  users,
  onClose,
  onDone,
}: {
  user: AdminUser;
  users: AdminUser[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [reassignTo, setReassignTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal
      title={`Deactivate ${user.display_name}`}
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-danger"
            onClick={async () => {
              try {
                await apiPatch(`/admin/users/${user.id}`, {
                  status: 'deactivated',
                  reassign_issues_to: reassignTo || null,
                });
                toast(`${user.display_name} deactivated`, 'success');
                onDone();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not deactivate that account');
              }
            }}
          >
            Deactivate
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
        The account keeps its authorship on every issue and comment and can be reactivated later. Pending mentions are
        preserved and shown when they return.
      </p>
      <div className="field">
        <label className="field-label" htmlFor="reassign">
          Reassign their open issues to
        </label>
        <select id="reassign" className="select" data-autofocus value={reassignTo} onChange={(event) => setReassignTo(event.target.value)}>
          <option value="">Leave unassigned</option>
          {users.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.display_name}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}
