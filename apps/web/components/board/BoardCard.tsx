'use client';

import { forwardRef } from 'react';
import type { IssueView } from '@ttms/shared';
import { Avatar, Icon, PriorityMarker, TypeMarker } from '@/components/primitives';

export interface BoardCardProps {
  issue: IssueView;
  agile: boolean;
  dragging?: boolean;
  overlay?: boolean;
  focused?: boolean;
  onOpen?: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
  dragHandleProps?: Record<string, unknown>;
  style?: React.CSSProperties;
}

/**
 * Compact card: key, summary, type marker, priority marker, labels, points, assignee.
 * A very long one-word summary must wrap rather than widen the column.
 */
export const BoardCard = forwardRef<HTMLDivElement, BoardCardProps>(function BoardCard(
  { issue, agile, dragging, overlay, focused, onOpen, onContextMenu, dragHandleProps, style },
  ref,
) {
  const className = [
    'card',
    dragging ? 'card-dragging' : '',
    overlay ? 'card-overlay' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={ref}
      className={className}
      style={style}
      data-issue-id={issue.id}
      tabIndex={focused ? 0 : -1}
      role="button"
      aria-roledescription="Issue card, draggable"
      aria-label={`${issue.key}. ${issue.summary}. ${issue.status_name}. ${issue.assignee_name ?? 'Unassigned'}`}
      onDoubleClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onOpen?.();
        }
      }}
      onContextMenu={onContextMenu}
      {...dragHandleProps}
    >
      <div className="card-row">
        <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />
        <span className="card-key">{issue.key}</span>
        <div className="spacer" />
        <PriorityMarker priority={issue.priority} />
      </div>

      {/*
        `dir="auto"` on user text, not on the card: the key and the markers around it are
        always left-to-right, so a right-to-left summary has to isolate itself or the
        punctuation at its edges migrates into the neighbouring run.
      */}
      <div className="card-summary wrap-anywhere" dir="auto">
        {issue.summary}
      </div>

      {(issue.labels.length > 0 || issue.epic_key) && (
        <div className="card-row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
          {issue.epic_key && (
            <span className="chip" title={`Epic ${issue.epic_key}`}>
              <Icon.Diamond />
              {issue.epic_key}
            </span>
          )}
          {issue.labels.slice(0, 3).map((label) => (
            <span key={label} className="chip truncate" title={label} dir="auto">
              {label}
            </span>
          ))}
          {issue.labels.length > 3 && <span className="meta">+{issue.labels.length - 3}</span>}
        </div>
      )}

      <div className="card-row">
        {issue.subtask_count > 0 && (
          <span className="meta" title="Subtasks completed">
            {issue.subtask_done_count}/{issue.subtask_count} sub-tasks
          </span>
        )}
        {issue.comment_count > 0 && <span className="meta">{issue.comment_count} comments</span>}
        <div className="spacer" />
        {agile && issue.story_points !== null && (
          <span className="chip" title={`${issue.story_points} story points`}>
            {issue.story_points}
          </span>
        )}
        <Avatar name={issue.assignee_name} size="sm" />
      </div>
    </div>
  );
});
