'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { IssueType, Project, Role, User } from '@ttms/shared';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/client/api';
import { usePermissions } from '@/lib/client/hooks';
import { useProjectByKey } from '@/lib/client/project';
import { toast, useUiStore } from '@/lib/client/stores';
import { WorkflowEditor } from '@/components/settings/WorkflowEditor';
import {
  Avatar,
  EmptyState,
  GuardedButton,
  Icon,
  Modal,
  SkeletonRows,
  TypeMarker,
} from '@/components/primitives';

const TABS = ['details', 'features', 'types', 'workflow', 'members', 'danger'] as const;
type Tab = (typeof TABS)[number];

const TAB_LABELS: Record<Tab, string> = {
  details: 'Details',
  features: 'Features',
  types: 'Issue types',
  workflow: 'Statuses & workflow',
  members: 'Members & roles',
  danger: 'Danger zone',
};

interface ProjectBundle {
  project: Project;
  issueTypes: IssueType[];
  members: { membership_id: string; user: User | null; role: Role | null }[];
}

export default function ProjectSettingsPage() {
  const params = useParams<{ key: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const projectKey = params.key;
  const setLastView = useUiStore((state) => state.setLastView);

  const { data: resolved } = useProjectByKey(projectKey);
  const permissions = usePermissions(resolved?.id ?? null);
  const [tab, setTab] = useState<Tab>('details');

  useEffect(() => setLastView(projectKey, 'settings'), [projectKey, setLastView]);

  const queryKey = ['project-bundle', resolved?.id];
  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: ({ signal }) => apiGet<ProjectBundle>(`/projects/${resolved!.id}`, signal),
    enabled: Boolean(resolved),
  });

  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) => apiPatch<Project>(`/projects/${resolved!.id}`, patch),
    onSuccess: (project) => {
      toast('Project updated', 'success');
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      if (project.key !== projectKey) router.replace(`/projects/${project.key}/settings`);
    },
    onError: (caught) => toast(caught instanceof ApiError ? caught.message : 'Could not save', 'error'),
  });

  if (isLoading || !data) {
    return (
      <div className="page">
        <SkeletonRows rows={8} columns={2} />
      </div>
    );
  }

  const project = data.project;
  const editReason = permissions.reason('project.edit');

  return (
    <div className="main-scroll">
      <div className="page">
        <div className="page-header">
          <div>
            <h1>{project.name}</h1>
            <p className="meta mono">{project.key}</p>
          </div>
        </div>

        <div className="tabs" role="tablist" aria-label="Project settings">
          {TABS.map((candidate) => (
            <button
              key={candidate}
              role="tab"
              aria-selected={tab === candidate}
              className={tab === candidate ? 'tab tab-active' : 'tab'}
              onClick={() => setTab(candidate)}
            >
              {TAB_LABELS[candidate]}
            </button>
          ))}
        </div>

        <div style={{ paddingTop: 'var(--space-6)' }}>
          {tab === 'details' && <DetailsTab project={project} editReason={editReason} onSave={(patch) => update.mutate(patch)} />}
          {tab === 'features' && <FeaturesTab project={project} editReason={editReason} onSave={(patch) => update.mutate(patch)} />}
          {tab === 'types' && <TypesTab types={data.issueTypes} editReason={permissions.reason('issuetype.manage')} />}
          {tab === 'workflow' && <WorkflowEditor projectId={project.id} deniedReason={permissions.reason('workflow.edit')} />}
          {tab === 'members' && (
            <MembersTab
              projectId={project.id}
              members={data.members}
              editReason={permissions.reason('project.members.manage')}
              onChanged={() => void queryClient.invalidateQueries({ queryKey })}
            />
          )}
          {tab === 'danger' && (
            <DangerTab
              project={project}
              archiveReason={permissions.reason('project.archive')}
              deleteReason={permissions.reason('project.delete')}
              onArchive={(archived) => update.mutate({ archived })}
              onDeleted={() => router.push('/projects')}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function DetailsTab({
  project,
  editReason,
  onSave,
}: {
  project: Project;
  editReason: string | null;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState(project.name);
  const [key, setKey] = useState(project.key);
  const [description, setDescription] = useState(project.description);
  const [confirmingKey, setConfirmingKey] = useState(false);

  const { data: members } = useQuery({
    queryKey: ['project-members', project.id],
    queryFn: ({ signal }) => apiGet<{ user: User }[]>(`/projects/${project.id}/members`, signal),
  });

  return (
    <div className="panel" style={{ maxWidth: 620 }}>
      <div className="panel-body">
        <div className="field">
          <label className="field-label" htmlFor="settings-name">
            Name
          </label>
          <input
            id="settings-name"
            className="input"
            value={name}
            disabled={Boolean(editReason)}
            title={editReason ?? undefined}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => name !== project.name && onSave({ name })}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="settings-key">
            Key
          </label>
          <input
            id="settings-key"
            className="input mono"
            value={key}
            disabled={Boolean(editReason)}
            title={editReason ?? undefined}
            onChange={(event) => setKey(event.target.value.toUpperCase())}
            onBlur={() => key !== project.key && setConfirmingKey(true)}
          />
          <span className="field-hint">
            Renaming the key rewrites every issue key in this project. Old keys are kept as aliases so existing links
            still resolve.
          </span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="settings-description">
            Description
          </label>
          <textarea
            id="settings-description"
            className="textarea"
            rows={4}
            value={description}
            disabled={Boolean(editReason)}
            title={editReason ?? undefined}
            onChange={(event) => setDescription(event.target.value)}
            onBlur={() => description !== project.description && onSave({ description })}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="settings-lead">
            Lead
          </label>
          <select
            id="settings-lead"
            className="select"
            value={project.lead_user_id ?? ''}
            disabled={Boolean(editReason)}
            title={editReason ?? undefined}
            onChange={(event) => onSave({ lead_user_id: event.target.value })}
          >
            {(members ?? []).map(({ user }) => (
              <option key={user.id} value={user.id}>
                {user.display_name}
              </option>
            ))}
          </select>
          <span className="field-hint">A project must always have a lead; choose a replacement to change it.</span>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="settings-default-assignee">
            Default assignee for new issues
          </label>
          <select
            id="settings-default-assignee"
            className="select"
            value={project.default_assignee}
            disabled={Boolean(editReason)}
            onChange={(event) => onSave({ default_assignee: event.target.value })}
          >
            <option value="unassigned">Unassigned</option>
            <option value="lead">Project lead</option>
          </select>
        </div>
      </div>

      {confirmingKey && (
        <Modal
          title="Rename the project key?"
          onClose={() => {
            setKey(project.key);
            setConfirmingKey(false);
          }}
          footer={
            <>
              <div className="spacer" />
              <button
                className="btn"
                onClick={() => {
                  setKey(project.key);
                  setConfirmingKey(false);
                }}
              >
                Cancel
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  onSave({ key });
                  setConfirmingKey(false);
                }}
              >
                Rename
              </button>
            </>
          }
        >
          <p>
            Every issue in <strong>{project.key}</strong> will be renumbered to <strong>{key}-n</strong> inside one
            queued job, so nobody sees the project half-renamed. The previous keys stay resolvable as aliases.
          </p>
        </Modal>
      )}
    </div>
  );
}

function FeaturesTab({
  project,
  editReason,
  onSave,
}: {
  project: Project;
  editReason: string | null;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const FEATURES = [
    { key: 'agile', label: 'Agile features', hint: 'Sprints, backlog, story points, epics and reports. Turning this off hides sprint data — it never deletes it.' },
    { key: 'subtasks', label: 'Sub-tasks', hint: 'Allow issues to have children.' },
    { key: 'timeEstimates', label: 'Time estimates', hint: 'Track an original estimate in minutes.' },
    { key: 'parallelSprints', label: 'Parallel sprints', hint: 'Allow more than one sprint to be active at a time.' },
    { key: 'wipLimits', label: 'Work-in-progress limits', hint: 'Warn when a column holds more cards than its limit.' },
  ] as const;

  return (
    <div className="panel" style={{ maxWidth: 620 }}>
      <div className="panel-body">
        {FEATURES.map((feature) => (
          <div key={feature.key} className="field">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={project.features[feature.key]}
                disabled={Boolean(editReason)}
                title={editReason ?? undefined}
                onChange={(event) => onSave({ features: { [feature.key]: event.target.checked } })}
              />
              {feature.label}
            </label>
            <span className="field-hint">{feature.hint}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function TypesTab({ types, editReason }: { types: IssueType[]; editReason: string | null }) {
  return (
    <div className="panel" style={{ maxWidth: 620 }}>
      <table className="table">
        <thead>
          <tr>
            <th style={{ width: 40 }}>Marker</th>
            <th>Name</th>
            <th style={{ width: 120 }}>Role</th>
          </tr>
        </thead>
        <tbody>
          {types.map((type) => (
            <tr key={type.id}>
              <td>
                <TypeMarker iconKey={type.icon_key} name={type.name} />
              </td>
              <td>{type.name}</td>
              <td className="meta">{type.is_epic ? 'Epic' : type.is_subtask ? 'Sub-task' : 'Standard'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="panel-body">
        <p className="meta">
          {editReason
            ? editReason
            : 'A type that is still used by issues cannot be removed until those issues are remapped to another type.'}
        </p>
      </div>
    </div>
  );
}

function MembersTab({
  projectId,
  members,
  editReason,
  onChanged,
}: {
  projectId: string;
  members: { membership_id: string; user: User | null; role: Role | null }[];
  editReason: string | null;
  onChanged: () => void;
}) {
  const [adding, setAdding] = useState(false);

  const { data: roles } = useQuery({
    queryKey: ['roles'],
    queryFn: ({ signal }) => apiGet<Role[]>('/admin/roles', signal),
  });

  return (
    <div className="panel" style={{ maxWidth: 720 }}>
      <div className="panel-header">
        <span className="panel-title">Members</span>
        <GuardedButton className="btn btn-sm" deniedReason={editReason} onClick={() => setAdding(true)}>
          <Icon.Plus /> Add member
        </GuardedButton>
      </div>

      {members.length === 0 ? (
        <EmptyState title="No project members" body="Add someone to give them access to this project." />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Person</th>
              <th style={{ width: 180 }}>Project role</th>
              <th style={{ width: 80 }} />
            </tr>
          </thead>
          <tbody>
            {members.map((member) => (
              <tr key={member.membership_id}>
                <td>
                  <span className="row-tight">
                    <Avatar name={member.user?.display_name ?? null} size="sm" />
                    {member.user?.display_name}
                    <span className="meta">{member.user?.email}</span>
                  </span>
                </td>
                <td>
                  <select
                    className="select"
                    style={{ height: 22 }}
                    value={member.role?.id ?? ''}
                    disabled={Boolean(editReason)}
                    title={editReason ?? undefined}
                    aria-label={`Role for ${member.user?.display_name}`}
                    onChange={async (event) => {
                      await apiPost(`/projects/${projectId}/members`, {
                        user_id: member.user!.id,
                        role_id: event.target.value,
                      });
                      onChanged();
                    }}
                  >
                    {(roles ?? []).map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <GuardedButton
                    className="btn btn-quiet btn-sm"
                    deniedReason={editReason}
                    onClick={async () => {
                      try {
                        await apiDelete(`/projects/${projectId}/members?membershipId=${member.membership_id}`);
                        onChanged();
                      } catch (caught) {
                        toast(caught instanceof ApiError ? caught.message : 'Could not remove that member', 'error');
                      }
                    }}
                  >
                    Remove
                  </GuardedButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {adding && (
        <AddMemberModal
          projectId={projectId}
          roles={roles ?? []}
          existing={members.map((member) => member.user?.id ?? '')}
          onClose={() => setAdding(false)}
          onAdded={() => {
            setAdding(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

function AddMemberModal({
  projectId,
  roles,
  existing,
  onClose,
  onAdded,
}: {
  projectId: string;
  roles: Role[];
  existing: string[];
  onClose: () => void;
  onAdded: () => void;
}) {
  const [userId, setUserId] = useState('');
  const [roleId, setRoleId] = useState(roles.find((role) => role.key === 'member')?.id ?? roles[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);

  const { data: users } = useQuery({
    queryKey: ['admin-users'],
    queryFn: ({ signal }) => apiGet<User[]>('/admin/users', signal),
  });

  return (
    <Modal
      title="Add member"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!userId || !roleId}
            onClick={async () => {
              try {
                await apiPost(`/projects/${projectId}/members`, { user_id: userId, role_id: roleId });
                onAdded();
              } catch (caught) {
                setError(caught instanceof ApiError ? caught.message : 'Could not add that member');
              }
            }}
          >
            Add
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
        <label className="field-label" htmlFor="member-user">
          Person
        </label>
        <select id="member-user" className="select" data-autofocus value={userId} onChange={(event) => setUserId(event.target.value)}>
          <option value="">Choose…</option>
          {(users ?? [])
            .filter((user) => !existing.includes(user.id) && user.status !== 'deactivated')
            .map((user) => (
              <option key={user.id} value={user.id}>
                {user.display_name} — {user.email}
              </option>
            ))}
        </select>
      </div>
      <div className="field">
        <label className="field-label" htmlFor="member-role">
          Role in this project
        </label>
        <select id="member-role" className="select" value={roleId} onChange={(event) => setRoleId(event.target.value)}>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
        <span className="field-hint">You cannot grant a permission you do not hold yourself.</span>
      </div>
    </Modal>
  );
}

function DangerTab({
  project,
  archiveReason,
  deleteReason,
  onArchive,
  onDeleted,
}: {
  project: Project;
  archiveReason: string | null;
  deleteReason: string | null;
  onArchive: (archived: boolean) => void;
  onDeleted: () => void;
}) {
  const [confirmation, setConfirmation] = useState('');

  return (
    <div className="panel" style={{ maxWidth: 620, borderColor: 'var(--danger)' }}>
      <div className="panel-body">
        <h3 style={{ marginBottom: 'var(--space-4)' }}>Archive</h3>
        <p className="meta">
          An archived project disappears from switchers and boards and becomes read-only, but stays reachable by direct
          link. Nothing is deleted.
        </p>
        <GuardedButton className="btn" deniedReason={archiveReason} onClick={() => onArchive(!project.archived)}>
          {project.archived ? 'Restore project' : 'Archive project'}
        </GuardedButton>

        <hr style={{ border: 0, borderTop: 'var(--hairline) solid var(--line)', margin: 'var(--space-7) 0' }} />

        <h3 style={{ marginBottom: 'var(--space-4)' }}>Delete</h3>
        <p className="meta">
          Deleting removes the project, its issues, sprints, workflow and membership permanently. Type{' '}
          <strong className="mono">{project.key}</strong> to confirm.
        </p>
        <div className="row">
          <input
            className="input mono"
            style={{ width: 160 }}
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            aria-label={`Type ${project.key} to confirm deletion`}
            placeholder={project.key}
          />
          <GuardedButton
            className="btn btn-danger"
            deniedReason={deleteReason}
            disabled={confirmation !== project.key}
            onClick={async () => {
              try {
                await apiDelete(`/projects/${project.id}`);
                toast(`${project.key} deleted`, 'success');
                onDeleted();
              } catch (caught) {
                toast(caught instanceof ApiError ? caught.message : 'Could not delete the project', 'error');
              }
            }}
          >
            Delete project
          </GuardedButton>
        </div>
      </div>
    </div>
  );
}
