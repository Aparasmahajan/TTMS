'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Issue, IssuePriority, IssueType, Project, Sprint, User } from '@ttms/shared';
import { ApiError, apiGet, apiPost } from '@/lib/client/api';
import { toast, useTransientStore, useUiStore } from '@/lib/client/stores';
import { Icon, Modal } from '@/components/primitives';

const DRAFT_KEY = 'ttms.createDraft';

interface ProjectBundle {
  project: Project;
  issueTypes: IssueType[];
}

interface Draft {
  projectId: string;
  typeId: string;
  summary: string;
  description: string;
  priority: IssuePriority;
  assigneeId: string;
  labels: string;
  sprintId: string;
  storyPoints: string;
  dueDate: string;
}

const EMPTY: Draft = {
  projectId: '',
  typeId: '',
  summary: '',
  description: '',
  priority: 'medium',
  assigneeId: '',
  labels: '',
  sprintId: '',
  storyPoints: '',
  dueDate: '',
};

/**
 * Opens from anywhere, including with `c`. Remembers the last project and type, keeps a
 * localStorage draft in case it is dismissed by accident, and "Create another" retains
 * project, type and sprint while clearing the rest.
 */
export function CreateIssueModal() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const close = useTransientStore((state) => state.closeCreateModal);
  const defaults = useTransientStore((state) => state.createModalDefaults);
  const lastContext = useUiStore((state) => state.lastCreateContext);
  const setCreateContext = useUiStore((state) => state.setCreateContext);

  const [draft, setDraft] = useState<Draft>(() => restoreDraft(defaults, lastContext));
  const [createAnother, setCreateAnother] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const summaryRef = useRef<HTMLInputElement>(null);

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<Project[]>('/projects', signal),
  });

  const projectId = draft.projectId || projects?.[0]?.id || '';

  const { data: bundle } = useQuery({
    queryKey: ['project-bundle', projectId],
    queryFn: ({ signal }) => apiGet<ProjectBundle>(`/projects/${projectId}`, signal),
    enabled: Boolean(projectId),
  });

  const { data: sprints } = useQuery({
    queryKey: ['sprints', projectId],
    queryFn: ({ signal }) => apiGet<Sprint[]>(`/sprints?projectId=${projectId}`, signal),
    enabled: Boolean(projectId) && Boolean(bundle?.project.features.agile),
  });

  const { data: members } = useQuery({
    queryKey: ['project-members', projectId],
    queryFn: ({ signal }) => apiGet<{ user: User }[]>(`/projects/${projectId}/members`, signal),
    enabled: Boolean(projectId),
  });

  // Keep a draft so an accidental dismissal does not lose typing.
  useEffect(() => {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ ...draft, projectId }));
  }, [draft, projectId]);

  const agile = bundle?.project.features.agile ?? false;
  const types = bundle?.issueTypes ?? [];
  const typeId = draft.typeId && types.some((t) => t.id === draft.typeId) ? draft.typeId : (types[0]?.id ?? '');

  const create = useMutation({
    mutationFn: (input: Record<string, unknown>) => apiPost<Issue>('/issues', input),
    onSuccess: (issue) => {
      localStorage.removeItem(DRAFT_KEY);
      setCreateContext({ projectId, typeId, sprintId: draft.sprintId || null });
      void queryClient.invalidateQueries({ queryKey: ['board'] });
      void queryClient.invalidateQueries({ queryKey: ['backlog'] });
      void queryClient.invalidateQueries({ queryKey: ['issues'] });

      toast(`Created ${issue.key}`, 'success', { label: 'Open', href: `/browse/${issue.key}` });

      if (createAnother) {
        // Keep project, type and sprint; clear everything else.
        setDraft((current) => ({ ...EMPTY, projectId, typeId, sprintId: current.sprintId }));
        setTimeout(() => summaryRef.current?.focus(), 0);
      } else {
        close();
        router.push(`/browse/${issue.key}`);
      }
    },
    onError: (caught) => {
      const apiError = caught instanceof ApiError ? caught : null;
      setError(apiError?.message ?? 'The issue could not be created.');
      const details = apiError?.details as { fieldErrors?: Record<string, string[]> } | undefined;
      const firstField = details?.fieldErrors ? Object.keys(details.fieldErrors)[0] : undefined;
      setFieldError(firstField ?? null);
      summaryRef.current?.focus();
    },
  });

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setFieldError(null);

    if (draft.summary.trim().length === 0) {
      setError('A summary is required.');
      setFieldError('summary');
      summaryRef.current?.focus();
      return;
    }

    create.mutate({
      project_id: projectId,
      type_id: typeId,
      summary: draft.summary.trim(),
      description: draft.description,
      priority: draft.priority,
      assignee_id: draft.assigneeId || null,
      labels: draft.labels.split(',').map((label) => label.trim()).filter(Boolean),
      components: [],
      sprint_id: agile && draft.sprintId ? draft.sprintId : null,
      epic_id: defaults.epicId ?? null,
      parent_id: defaults.parentId ?? null,
      story_points: agile && draft.storyPoints ? Number(draft.storyPoints) : null,
      original_estimate_min: null,
      due_date: draft.dueDate || null,
    });
  }

  return (
    <Modal
      title="Create issue"
      onClose={close}
      labelledBy="create-issue-title"
      footer={
        <>
          <label className="checkbox-row" style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={createAnother} onChange={(event) => setCreateAnother(event.target.checked)} />
            Create another
          </label>
          <button className="btn" onClick={close} type="button">
            Cancel
          </button>
          <button className="btn btn-primary" form="create-issue-form" type="submit" disabled={create.isPending}>
            {create.isPending ? 'Creating…' : 'Create'}
          </button>
        </>
      }
    >
      <form id="create-issue-form" onSubmit={submit} noValidate>
        {error && (
          <div className="banner banner-danger" role="alert" style={{ marginBottom: 'var(--space-5)' }}>
            <Icon.Warning />
            {error}
          </div>
        )}

        <div className="grid-2">
          <div className="field">
            <label className="field-label" htmlFor="create-project">
              Project
            </label>
            <select
              id="create-project"
              className="select"
              value={projectId}
              onChange={(event) => setDraft({ ...draft, projectId: event.target.value, typeId: '' })}
            >
              {(projects ?? []).map((project) => (
                <option key={project.id} value={project.id}>
                  {project.key} · {project.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="create-type">
              Type
            </label>
            <select
              id="create-type"
              className="select"
              value={typeId}
              onChange={(event) => setDraft({ ...draft, typeId: event.target.value })}
            >
              {types.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="field">
          <label className="field-label" htmlFor="create-summary">
            Summary
          </label>
          <input
            id="create-summary"
            ref={summaryRef}
            className={fieldError === 'summary' ? 'input input-invalid' : 'input'}
            value={draft.summary}
            onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
            maxLength={255}
            autoFocus
            data-autofocus
            aria-invalid={fieldError === 'summary'}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="create-description">
            Description
          </label>
          <textarea
            id="create-description"
            className="textarea"
            rows={5}
            value={draft.description}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
          <span className="field-hint">Markdown supported.</span>
        </div>

        <div className="grid-3">
          <div className="field">
            <label className="field-label" htmlFor="create-assignee">
              Assignee
            </label>
            <select
              id="create-assignee"
              className="select"
              value={draft.assigneeId}
              onChange={(event) => setDraft({ ...draft, assigneeId: event.target.value })}
            >
              <option value="">Unassigned</option>
              {(members ?? []).map(({ user }) => (
                <option key={user.id} value={user.id}>
                  {user.display_name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="create-priority">
              Priority
            </label>
            <select
              id="create-priority"
              className="select"
              value={draft.priority}
              onChange={(event) => setDraft({ ...draft, priority: event.target.value as IssuePriority })}
            >
              {(['highest', 'high', 'medium', 'low', 'lowest'] as const).map((priority) => (
                <option key={priority} value={priority}>
                  {priority}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="create-due">
              Due date
            </label>
            <input
              id="create-due"
              className="input"
              type="date"
              value={draft.dueDate}
              onChange={(event) => setDraft({ ...draft, dueDate: event.target.value })}
            />
          </div>
        </div>

        <div className="grid-3">
          <div className="field">
            <label className="field-label" htmlFor="create-labels">
              Labels
            </label>
            <input
              id="create-labels"
              className="input"
              value={draft.labels}
              placeholder="comma, separated"
              onChange={(event) => setDraft({ ...draft, labels: event.target.value })}
            />
          </div>

          {/* Agile vocabulary appears only where agile is switched on. */}
          {agile && (
            <>
              <div className="field">
                <label className="field-label" htmlFor="create-sprint">
                  Sprint
                </label>
                <select
                  id="create-sprint"
                  className="select"
                  value={draft.sprintId}
                  onChange={(event) => setDraft({ ...draft, sprintId: event.target.value })}
                >
                  <option value="">Backlog</option>
                  {(sprints ?? [])
                    .filter((sprint) => sprint.state !== 'closed')
                    .map((sprint) => (
                      <option key={sprint.id} value={sprint.id}>
                        {sprint.name}
                      </option>
                    ))}
                </select>
              </div>

              <div className="field">
                <label className="field-label" htmlFor="create-points">
                  Story points
                </label>
                <input
                  id="create-points"
                  className="input"
                  type="number"
                  min={0}
                  step={0.5}
                  value={draft.storyPoints}
                  onChange={(event) => setDraft({ ...draft, storyPoints: event.target.value })}
                />
              </div>
            </>
          )}
        </div>
      </form>
    </Modal>
  );
}

function restoreDraft(
  defaults: { projectId?: string; sprintId?: string | null },
  lastContext: { projectId?: string; typeId?: string; sprintId?: string | null },
): Draft {
  let saved: Partial<Draft> = {};
  try {
    saved = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? '{}') as Partial<Draft>;
  } catch {
    saved = {};
  }
  return {
    ...EMPTY,
    ...saved,
    projectId: defaults.projectId ?? saved.projectId ?? lastContext.projectId ?? '',
    typeId: saved.typeId ?? lastContext.typeId ?? '',
    sprintId: defaults.sprintId ?? saved.sprintId ?? lastContext.sprintId ?? '',
  };
}
