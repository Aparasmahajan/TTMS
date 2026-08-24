'use client';

import { useQuery } from '@tanstack/react-query';
import type { IssueView, Status } from '@ttms/shared';
import { apiGet, apiGetWithMeta } from './api';

/**
 * Previous / next through the result set that opened an issue (§8.5).
 *
 * The reference is carried in the URL rather than in memory, because "all filter state
 * lives in the URL" (§8.6) and because the detail screen has to survive a refresh with
 * its position intact. What travels is a description of the *set*, not the set itself —
 * a 20,000-row list would not fit in a link, and the ordering has to be re-derivable
 * from the server anyway.
 *
 *   /browse/OPS-12?from=list&q=project %3D "OPS" order by updated desc
 *   /browse/OPS-12?from=board&project=<id>&sprint=<id>
 *   /browse/OPS-12?from=backlog&project=<id>
 *   /browse/OPS-12?from=search&q=login
 */

export type ResultSetRef =
  | { kind: 'list'; query: string }
  | { kind: 'board'; projectId: string; sprintId: string | null }
  | { kind: 'backlog'; projectId: string }
  | { kind: 'search'; term: string };

interface BoardShape {
  statuses: Status[];
  issues: IssueView[];
}

interface BacklogShape {
  sections: { issueIds: string[] }[];
  backlogIssueIds: string[];
  issues: IssueView[];
}

/** Builds the href for opening `issueKey` while remembering where it was opened from. */
export function browseHref(issueKey: string, from: ResultSetRef | null): string {
  const base = `/browse/${encodeURIComponent(issueKey)}`;
  if (!from) return base;
  const params = new URLSearchParams();
  switch (from.kind) {
    case 'list':
      params.set('from', 'list');
      if (from.query) params.set('q', from.query);
      break;
    case 'board':
      params.set('from', 'board');
      params.set('project', from.projectId);
      if (from.sprintId) params.set('sprint', from.sprintId);
      break;
    case 'backlog':
      params.set('from', 'backlog');
      params.set('project', from.projectId);
      break;
    case 'search':
      params.set('from', 'search');
      params.set('q', from.term);
      break;
  }
  return `${base}?${params.toString()}`;
}

export function parseResultSet(params: URLSearchParams | null): ResultSetRef | null {
  const kind = params?.get('from');
  if (!params || !kind) return null;
  if (kind === 'list') return { kind: 'list', query: params.get('q') ?? '' };
  if (kind === 'search') {
    const term = params.get('q') ?? '';
    return term ? { kind: 'search', term } : null;
  }
  if (kind === 'board') {
    const projectId = params.get('project');
    return projectId ? { kind: 'board', projectId, sprintId: params.get('sprint') } : null;
  }
  if (kind === 'backlog') {
    const projectId = params.get('project');
    return projectId ? { kind: 'backlog', projectId } : null;
  }
  return null;
}

/** Keeps the query string that produced the current view, for the links out of it. */
export function toSearchString(ref: ResultSetRef | null): string {
  const href = browseHref('x', ref);
  const index = href.indexOf('?');
  return index === -1 ? '' : href.slice(index);
}

/**
 * Re-derives the ordering the reference describes. Cheap in practice: the list and the
 * board are already in the query cache under the same keys their own screens use, so
 * stepping through does not re-fetch.
 */
export function useResultSetKeys(ref: ResultSetRef | null): { keys: string[]; isLoading: boolean } {
  const list = useQuery({
    queryKey: ['issues', ref?.kind === 'list' ? ref.query : '', false],
    queryFn: ({ signal }) =>
      apiGetWithMeta<IssueView[]>(
        `/issues?query=${encodeURIComponent(ref?.kind === 'list' ? ref.query : '')}&limit=200`,
        signal,
      ),
    enabled: ref?.kind === 'list',
  });

  const board = useQuery({
    queryKey: ['board', ref?.kind === 'board' ? ref.projectId : '', ref?.kind === 'board' ? ref.sprintId : null],
    queryFn: ({ signal }) =>
      apiGet<BoardShape>(
        `/boards/${ref?.kind === 'board' ? ref.projectId : ''}${
          ref?.kind === 'board' && ref.sprintId ? `?sprintId=${ref.sprintId}` : ''
        }`,
        signal,
      ),
    enabled: ref?.kind === 'board',
  });

  // Same key as the backlog screen's own query, so stepping through it costs nothing.
  const backlog = useQuery({
    queryKey: ['backlog', ref?.kind === 'backlog' ? ref.projectId : ''],
    queryFn: ({ signal }) =>
      apiGet<BacklogShape>(`/backlog/${ref?.kind === 'backlog' ? ref.projectId : ''}`, signal),
    enabled: ref?.kind === 'backlog',
  });

  // Same key and same URL as the top bar's own search, so stepping through the results
  // walks exactly the list that was on screen rather than a second, differently-sized one.
  const search = useQuery({
    queryKey: ['search', ref?.kind === 'search' ? ref.term : ''],
    queryFn: ({ signal }) =>
      apiGet<{ issues: IssueView[] }>(
        `/search?q=${encodeURIComponent(ref?.kind === 'search' ? ref.term : '')}`,
        signal,
      ),
    enabled: ref?.kind === 'search',
  });

  if (!ref) return { keys: [], isLoading: false };

  if (ref.kind === 'list') {
    return { keys: (list.data?.data ?? []).map((issue) => issue.key), isLoading: list.isLoading };
  }
  if (ref.kind === 'search') {
    return { keys: (search.data?.issues ?? []).map((issue) => issue.key), isLoading: search.isLoading };
  }
  if (ref.kind === 'backlog') {
    return { keys: backlogOrder(backlog.data), isLoading: backlog.isLoading };
  }
  return { keys: boardOrder(board.data), isLoading: board.isLoading };
}

/** Sprint sections in order, then the backlog — the order the screen stacks them in. */
function backlogOrder(data: BacklogShape | undefined): string[] {
  if (!data) return [];
  const keyById = new Map(data.issues.map((issue) => [issue.id, issue.key]));
  return [...data.sections.flatMap((section) => section.issueIds), ...data.backlogIssueIds]
    .map((id) => keyById.get(id))
    .filter((key): key is string => Boolean(key));
}

/** Column by column, top to bottom — the order the board reads in and the arrows walk. */
function boardOrder(data: BoardShape | undefined): string[] {
  if (!data) return [];
  const keys: string[] = [];
  for (const status of data.statuses) {
    const column = data.issues
      .filter((issue) => issue.status_id === status.id)
      .sort((a, b) => (a.rank < b.rank ? -1 : 1));
    for (const issue of column) keys.push(issue.key);
  }
  return keys;
}
