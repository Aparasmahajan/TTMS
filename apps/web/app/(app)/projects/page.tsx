'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Project } from '@ttms/shared';
import { ApiError, apiGet, apiPost } from '@/lib/client/api';
import { usePermissions } from '@/lib/client/hooks';
import { toast, useUiStore } from '@/lib/client/stores';
import { EmptyState, GuardedButton, Icon, Modal, SkeletonRows } from '@/components/primitives';

export default function ProjectsPage() {
  const queryClient = useQueryClient();
  const permissions = usePermissions(null);
  const starred = useUiStore((state) => state.starredProjects);
  const toggleStar = useUiStore((state) => state.toggleStar);

  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['projects', showArchived],
    queryFn: ({ signal }) => apiGet<Project[]>(`/projects?includeArchived=${showArchived}`, signal),
  });

  return (
    <div className="main-scroll">
      <div className="page">
        <div className="page-header">
          <h1>Projects</h1>
          <div className="row">
            <label className="checkbox-row">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
              Show archived
            </label>
            <GuardedButton
              className="btn btn-primary"
              deniedReason={permissions.reason('project.create')}
              onClick={() => setCreating(true)}
            >
              <Icon.Plus /> New project
            </GuardedButton>
          </div>
        </div>

        <div className="panel">
          {isLoading ? (
            <SkeletonRows rows={6} columns={4} />
          ) : (data ?? []).length === 0 ? (
            <EmptyState
              title="No projects yet"
              body="A project holds issues, a workflow and its own membership. Create one to get started."
            />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 34 }}>
                    <span className="visually-hidden">Starred</span>
                  </th>
                  <th style={{ width: 90 }}>Key</th>
                  <th>Name</th>
                  <th style={{ width: 110 }}>Mode</th>
                  <th style={{ width: 110 }}>State</th>
                </tr>
              </thead>
              <tbody>
                {(data ?? []).map((project) => (
                  <tr key={project.id}>
                    <td>
                      <button
                        className="btn btn-quiet btn-sm btn-icon"
                        onClick={() => toggleStar(project.key)}
                        aria-pressed={starred.includes(project.key)}
                        aria-label={starred.includes(project.key) ? `Unstar ${project.key}` : `Star ${project.key}`}
                      >
                        <Icon.Star filled={starred.includes(project.key)} />
                      </button>
                    </td>
                    <td>
                      <Link className="mono" href={`/projects/${project.key}/board`}>
                        {project.key}
                      </Link>
                    </td>
                    <td>
                      <Link href={`/projects/${project.key}/board`}>{project.name}</Link>
                      <div className="meta truncate">{project.description}</div>
                    </td>
                    <td>
                      <span className="chip">{project.features.agile ? 'Agile' : 'Simple'}</span>
                    </td>
                    <td className="meta">{project.archived ? 'Archived' : 'Active'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {creating && (
        <CreateProjectModal
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void queryClient.invalidateQueries({ queryKey: ['projects'] });
          }}
        />
      )}
    </div>
  );
}

function CreateProjectModal({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [agile, setAgile] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      apiPost<Project>('/projects', {
        key: key.toUpperCase(),
        name,
        description: '',
        lead_user_id: null,
        features: { agile },
        default_assignee: 'unassigned',
      }),
    onSuccess: (project) => {
      toast(`Created ${project.key}`, 'success');
      onCreated();
    },
    onError: (caught) => setError(caught instanceof ApiError ? caught.message : 'Could not create the project'),
  });

  return (
    <Modal
      title="New project"
      onClose={onClose}
      footer={
        <>
          <div className="spacer" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={() => create.mutate()} disabled={create.isPending || !name || !key}>
            Create project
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
        <label className="field-label" htmlFor="project-name">
          Name
        </label>
        <input
          id="project-name"
          className="input"
          data-autofocus
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (!key) {
              setKey(
                event.target.value
                  .replace(/[^A-Za-z]/g, '')
                  .slice(0, 4)
                  .toUpperCase(),
              );
            }
          }}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="project-key">
          Key
        </label>
        <input
          id="project-key"
          className="input mono"
          value={key}
          onChange={(event) => setKey(event.target.value.toUpperCase())}
          maxLength={10}
        />
        <span className="field-hint">Issue keys look like {key || 'ABC'}-1. Unique within this organisation.</span>
      </div>
      <label className="checkbox-row">
        <input type="checkbox" checked={agile} onChange={(event) => setAgile(event.target.checked)} />
        Agile features (sprints, story points, epics, backlog, reports)
      </label>
    </Modal>
  );
}
