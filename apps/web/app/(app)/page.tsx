'use client';

import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import type { IssueView, Project } from '@ttms/shared';
import { apiGet } from '@/lib/client/api';
import { useMe } from '@/lib/client/hooks';
import { useTransientStore } from '@/lib/client/stores';
import { EmptyState, Icon, PriorityMarker, SkeletonRows, TypeMarker, formatRelative } from '@/components/primitives';

/** A landing page that answers "what is mine, and where do I go next". */
export default function HomePage() {
  const { data: me } = useMe();
  const openCreate = useTransientStore((state) => state.openCreateModal);

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<Project[]>('/projects', signal),
  });

  const { data: mine, isLoading } = useQuery({
    queryKey: ['issues', 'mine'],
    queryFn: ({ signal }) =>
      apiGet<IssueView[]>(
        `/issues?query=${encodeURIComponent('assignee = currentUser() AND statusCategory != "done" ORDER BY updated DESC')}&limit=20`,
        signal,
      ),
  });

  return (
    <div className="main-scroll">
      <div className="page">
        <div className="page-header">
          <div>
            <h1>{me ? `Hello, ${me.user.display_name.split(' ')[0]}` : 'TTMS'}</h1>
            <p className="meta">{me?.tenant.name}</p>
          </div>
          <button className="btn btn-primary" onClick={() => openCreate({})}>
            <Icon.Plus /> Create issue
          </button>
        </div>

        <div className="panel" style={{ marginBottom: 'var(--space-7)' }}>
          <div className="panel-header">
            <span className="panel-title">Assigned to me</span>
            <Link className="meta" href={`/issues?q=${encodeURIComponent('assignee = currentUser()')}`}>
              Open in list
            </Link>
          </div>
          {isLoading ? (
            <SkeletonRows rows={5} columns={4} />
          ) : (mine ?? []).length === 0 ? (
            <EmptyState title="Nothing assigned to you" body="When someone assigns you an issue it will appear here." />
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 100 }}>Key</th>
                  <th>Summary</th>
                  <th style={{ width: 130 }}>Status</th>
                  <th style={{ width: 90 }}>Priority</th>
                  <th style={{ width: 110 }}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {(mine ?? []).map((issue) => (
                  <tr key={issue.id}>
                    <td>
                      <Link className="mono" href={`/browse/${issue.key}`}>
                        {issue.key}
                      </Link>
                    </td>
                    <td>
                      <div className="row-tight">
                        <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />
                        <span className="truncate">{issue.summary}</span>
                      </div>
                    </td>
                    <td>
                      <span className="chip">{issue.status_name}</span>
                    </td>
                    <td>
                      <PriorityMarker priority={issue.priority} withText />
                    </td>
                    <td className="meta">{formatRelative(issue.updated_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <h2 style={{ marginBottom: 'var(--space-5)' }}>Projects</h2>
        <div className="grid-3">
          {(projects ?? []).map((project) => (
            <Link key={project.id} className="panel" href={`/projects/${project.key}/board`} style={{ padding: 'var(--space-5)' }}>
              <div className="row">
                <span className="mono meta">{project.key}</span>
                <div className="spacer" />
                {project.features.agile && <span className="chip">agile</span>}
              </div>
              <div style={{ fontSize: 'var(--text-title)', fontFamily: 'var(--font-heading)' }}>{project.name}</div>
              <p className="meta truncate">{project.description || 'No description'}</p>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
