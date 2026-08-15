'use client';

import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { User } from '@ttms/shared';
import { apiGet } from '@/lib/client/api';
import { Avatar, Icon, Modal, SkeletonRows } from '@/components/primitives';

/**
 * The `a` picker (§9). One component behind the shortcut on both the board and the issue
 * screen, so "assign" behaves identically wherever it is reached from.
 *
 * It is a dialog rather than a bare popover because it is opened from the keyboard: the
 * modal primitive already traps focus, closes on Esc and restores focus to the card.
 */
export function AssigneePicker({
  projectId,
  title,
  currentAssigneeId,
  onPick,
  onClose,
}: {
  projectId: string;
  /** What is being assigned — the issue key, so the dialog says what it will change. */
  title: string;
  currentAssigneeId: string | null;
  onPick: (userId: string | null) => void;
  onClose: () => void;
}) {
  const [filter, setFilter] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['project-members', projectId],
    queryFn: ({ signal }) => apiGet<{ user: User }[]>(`/projects/${projectId}/members`, signal),
  });

  const people = useMemo(() => {
    // Deactivated members keep their authorship but must not collect new work.
    const members = (data ?? []).map(({ user }) => user).filter((user) => user.status !== 'deactivated');
    const needle = filter.trim().toLowerCase();
    if (!needle) return members;
    return members.filter(
      (user) =>
        user.display_name.toLowerCase().includes(needle) || user.email.toLowerCase().includes(needle),
    );
  }, [data, filter]);

  return (
    <Modal title={`Assign ${title}`} onClose={onClose} labelledBy="assignee-picker-title">
      <label className="visually-hidden" htmlFor="assignee-filter">
        Filter people
      </label>
      <input
        id="assignee-filter"
        className="input"
        data-autofocus
        placeholder="Type a name"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        onKeyDown={(event) => {
          // Enter with exactly one match assigns it without reaching for the mouse.
          if (event.key === 'Enter' && people.length === 1) {
            event.preventDefault();
            onPick(people[0]!.id);
          }
        }}
      />

      <div style={{ marginTop: 'var(--space-4)', maxHeight: 280, overflowY: 'auto' }}>
        <button className="menu-item" onClick={() => onPick(null)}>
          <Avatar name={null} size="sm" />
          Unassigned
          {currentAssigneeId === null && <Icon.Check label="Current assignee" />}
        </button>

        {isLoading && <SkeletonRows rows={5} columns={1} />}

        {!isLoading && people.length === 0 && (
          <p className="meta" style={{ padding: 'var(--space-4) var(--space-5)' }}>
            Nobody on this project matches “{filter}”.
          </p>
        )}

        {people.map((user) => (
          <button key={user.id} className="menu-item" onClick={() => onPick(user.id)}>
            <Avatar name={user.display_name} size="sm" />
            <span className="truncate">{user.display_name}</span>
            <span className="spacer" />
            {currentAssigneeId === user.id && <Icon.Check label="Current assignee" />}
          </button>
        ))}
      </div>
    </Modal>
  );
}
