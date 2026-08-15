'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { Project } from '@ttms/shared';
import { apiGet } from '@/lib/client/api';
import { useDebounced, useDialog } from '@/lib/client/hooks';
import { useTransientStore, useUiStore } from '@/lib/client/stores';
import { Avatar, Icon, TypeMarker } from '@/components/primitives';

interface Command {
  id: string;
  label: string;
  hint?: string;
  glyph?: React.ReactNode;
  run: () => void;
}

interface SearchResults {
  issues: { id: string; key: string; summary: string; type_icon_key: string; type_name: string }[];
  projects: { id: string; key: string; name: string }[];
  people: { id: string; display_name: string; email: string }[];
}

/** Fuzzy search over issues, projects, people and actions. */
export function CommandPalette() {
  const router = useRouter();
  const close = () => useTransientStore.getState().setPaletteOpen(false);
  const openCreate = useTransientStore((state) => state.openCreateModal);
  const setTheme = useUiStore((state) => state.setTheme);
  const theme = useUiStore((state) => state.theme);

  const [term, setTerm] = useState('');
  const [index, setIndex] = useState(0);
  const debounced = useDebounced(term, 150);
  const ref = useDialog(true, close);

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<Project[]>('/projects', signal),
  });

  const { data: results } = useQuery({
    queryKey: ['palette-search', debounced],
    queryFn: ({ signal }) => apiGet<SearchResults>(`/search?q=${encodeURIComponent(debounced)}`, signal),
    enabled: debounced.trim().length > 0,
  });

  const commands = useMemo<Command[]>(() => {
    const actions: Command[] = [
      { id: 'create', label: 'Create issue', hint: 'c', glyph: <Icon.Plus />, run: () => { close(); openCreate({}); } },
      { id: 'issues', label: 'Go to all issues', glyph: <Icon.List />, run: () => { close(); router.push('/issues'); } },
      { id: 'projects', label: 'Go to projects', glyph: <Icon.Board />, run: () => { close(); router.push('/projects'); } },
      {
        id: 'theme',
        label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme',
        glyph: <Icon.Settings />,
        run: () => { setTheme(theme === 'dark' ? 'light' : 'dark'); close(); },
      },
      { id: 'admin', label: 'Go to administration', glyph: <Icon.Settings />, run: () => { close(); router.push('/admin/users'); } },
    ];

    const projectCommands: Command[] = (projects ?? []).map((project) => ({
      id: `project-${project.id}`,
      label: `${project.key} · ${project.name}`,
      hint: 'Board',
      glyph: <Icon.Board />,
      run: () => { close(); router.push(`/projects/${project.key}/board`); },
    }));

    const issueCommands: Command[] = (results?.issues ?? []).map((issue) => ({
      id: `issue-${issue.id}`,
      label: `${issue.key} ${issue.summary}`,
      glyph: <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />,
      run: () => { close(); router.push(`/browse/${issue.key}`); },
    }));

    const peopleCommands: Command[] = (results?.people ?? []).map((person) => ({
      id: `person-${person.id}`,
      label: `Issues assigned to ${person.display_name}`,
      glyph: <Avatar name={person.display_name} size="sm" />,
      run: () => {
        close();
        router.push(`/issues?q=${encodeURIComponent(`assignee = "${person.display_name}"`)}`);
      },
    }));

    return [...issueCommands, ...fuzzy(actions, term), ...fuzzy(projectCommands, term), ...peopleCommands].slice(0, 40);
  }, [projects, results, term, theme, router, openCreate, setTheme]);

  const active = commands[Math.min(index, commands.length - 1)];

  return (
    <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Command palette" ref={ref} style={{ maxWidth: 560 }}>
        <div style={{ padding: 'var(--space-4)', borderBottom: 'var(--hairline) solid var(--line)' }}>
          <input
            className="input"
            data-autofocus
            placeholder="Type a command, an issue key, a project or a person…"
            value={term}
            onChange={(event) => {
              setTerm(event.target.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setIndex((value) => Math.min(value + 1, commands.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setIndex((value) => Math.max(value - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                active?.run();
              }
            }}
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={active ? `palette-${active.id}` : undefined}
          />
        </div>

        <div className="modal-body" style={{ padding: 0 }} id="palette-list" role="listbox">
          {commands.length === 0 && <div className="menu-item muted">No matches</div>}
          {commands.map((command, position) => (
            <button
              key={command.id}
              id={`palette-${command.id}`}
              role="option"
              aria-selected={position === index}
              className={position === index ? 'menu-item menu-item-active' : 'menu-item'}
              onMouseEnter={() => setIndex(position)}
              onClick={command.run}
            >
              {command.glyph}
              <span className="truncate">{command.label}</span>
              {command.hint && <kbd style={{ marginLeft: 'auto' }}>{command.hint}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Subsequence match — "gtb" finds "Go to board". */
function fuzzy(commands: Command[], term: string): Command[] {
  const needle = term.trim().toLowerCase();
  if (needle.length === 0) return commands;
  return commands.filter((command) => {
    const haystack = command.label.toLowerCase();
    let cursor = 0;
    for (const char of needle) {
      cursor = haystack.indexOf(char, cursor);
      if (cursor === -1) return false;
      cursor++;
    }
    return true;
  });
}
