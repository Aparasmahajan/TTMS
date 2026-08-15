'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MeResponse, Project } from '@ttms/shared';
import { ApiError, apiGet, apiGetWithMeta, apiPost } from '@/lib/client/api';
import { useDebounced } from '@/lib/client/hooks';
import { browseHref } from '@/lib/client/result-set';
import { toast, useTransientStore, useUiStore } from '@/lib/client/stores';
import { Avatar, Icon, TypeMarker } from '@/components/primitives';

export function TopBar({ me }: { me: MeResponse }) {
  const params = useParams<{ key?: string }>();
  const openCreate = useTransientStore((state) => state.openCreateModal);

  return (
    <header className="topbar">
      <Link href="/" className="product-mark">
        <Icon.Board size={16} />
        TTMS
      </Link>

      <ProjectSwitcher currentKey={params?.key} />
      <GlobalSearch />

      <div className="spacer" />

      <button className="btn btn-primary" onClick={() => openCreate({})} title="Create issue (c)">
        <Icon.Plus />
        Create
      </button>

      <NotificationBell />
      <AvatarMenu me={me} />
    </header>
  );
}

// ---------------------------------------------------------------------------

function ProjectSwitcher({ currentKey }: { currentKey?: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<Project[]>('/projects', signal),
  });
  const projects = data ?? [];
  const current = projects.find((project) => project.key === currentKey);

  return (
    <div style={{ position: 'relative' }}>
      <button className="btn" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu">
        {current ? `${current.key} · ${current.name}` : 'Projects'}
        <Icon.ChevronDown />
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', left: 0, minWidth: 260 }} role="menu">
            {projects.length === 0 && <div className="menu-item muted">No projects yet</div>}
            {projects.map((project) => (
              <Link
                key={project.id}
                className="menu-item"
                role="menuitem"
                href={`/projects/${project.key}/board`}
                onClick={() => setOpen(false)}
              >
                <span className="mono meta" style={{ minWidth: 42 }}>
                  {project.key}
                </span>
                <span className="truncate">{project.name}</span>
              </Link>
            ))}
            <div className="menu-separator" />
            <Link className="menu-item" href="/projects" onClick={() => setOpen(false)}>
              All projects…
            </Link>
          </div>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

interface SearchResults {
  issues: { id: string; key: string; summary: string; type_icon_key: string; type_name: string }[];
  projects: { id: string; key: string; name: string }[];
  people: { id: string; display_name: string; email: string }[];
}

const RECENT_KEY = 'ttms.recentIssues';

export function readRecentIssues(): { key: string; summary: string }[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as { key: string; summary: string }[];
  } catch {
    return [];
  }
}

export function rememberIssue(issue: { key: string; summary: string }): void {
  if (typeof localStorage === 'undefined') return;
  const existing = readRecentIssues().filter((entry) => entry.key !== issue.key);
  localStorage.setItem(RECENT_KEY, JSON.stringify([issue, ...existing].slice(0, 8)));
}

function GlobalSearch() {
  const router = useRouter();
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const debounced = useDebounced(term, 180);
  const inputRef = useRef<HTMLInputElement>(null);

  const { data, isFetching } = useQuery({
    queryKey: ['search', debounced],
    queryFn: ({ signal }) => apiGet<SearchResults>(`/search?q=${encodeURIComponent(debounced)}`, signal),
    enabled: debounced.trim().length > 0,
  });

  useEffect(() => {
    const focusSearch = () => inputRef.current?.focus();
    window.addEventListener('ttms:focus-search', focusSearch);
    return () => window.removeEventListener('ttms:focus-search', focusSearch);
  }, []);

  const recent = readRecentIssues();
  const showRecents = open && term.trim().length === 0 && recent.length > 0;

  return (
    <div style={{ position: 'relative', width: 260 }}>
      <label className="visually-hidden" htmlFor="global-search">
        Search issues
      </label>
      <input
        id="global-search"
        ref={inputRef}
        className="input"
        placeholder="Search issues  /"
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setTerm('');
            inputRef.current?.blur();
          }
          if (event.key === 'Enter' && data?.issues[0]) {
            router.push(browseHref(data.issues[0].key, { kind: 'search', term: debounced }));
            setOpen(false);
          }
        }}
        role="combobox"
        aria-expanded={open}
        aria-controls="search-results"
        aria-autocomplete="list"
      />

      {(open && (data || showRecents)) && (
        <div className="popover" id="search-results" style={{ top: '100%', left: 0, right: 0 }} role="listbox">
          {showRecents && (
            <>
              <div className="sidebar-label">Recent</div>
              {recent.map((entry) => (
                <Link key={entry.key} className="menu-item" href={`/browse/${entry.key}`} role="option" aria-selected={false}>
                  <span className="mono meta">{entry.key}</span>
                  <span className="truncate">{entry.summary}</span>
                </Link>
              ))}
            </>
          )}

          {data && (
            <>
              {data.issues.length === 0 && !isFetching && <div className="menu-item muted">No matches</div>}
              {data.issues.map((issue) => (
                <Link
                  key={issue.id}
                  className="menu-item"
                  href={browseHref(issue.key, { kind: 'search', term: debounced })}
                  role="option"
                  aria-selected={false}
                >
                  <TypeMarker iconKey={issue.type_icon_key} name={issue.type_name} />
                  <span className="mono meta">{issue.key}</span>
                  <span className="truncate">{issue.summary}</span>
                </Link>
              ))}
              {data.projects.length > 0 && <div className="menu-separator" />}
              {data.projects.map((project) => (
                <Link key={project.id} className="menu-item" href={`/projects/${project.key}/board`} role="option" aria-selected={false}>
                  <Icon.Board />
                  <span className="truncate">
                    {project.key} · {project.name}
                  </span>
                </Link>
              ))}
              {data.people.length > 0 && <div className="menu-separator" />}
              {data.people.map((person) => (
                <Link
                  key={person.id}
                  className="menu-item"
                  href={`/issues?q=${encodeURIComponent(`assignee = "${person.display_name}"`)}`}
                  role="option"
                  aria-selected={false}
                >
                  <Avatar name={person.display_name} size="sm" />
                  <span className="truncate">{person.display_name}</span>
                </Link>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

interface NotificationRow {
  id: string;
  kind: string;
  issue_key: string | null;
  actor_name: string | null;
  payload: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
}

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();

  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => apiGetWithMeta<NotificationRow[]>('/notifications'),
    refetchInterval: 30_000,
  });

  const unread = Number(data?.meta?.unread ?? 0);
  const items = data?.data ?? [];

  async function markAll() {
    await apiPost('/notifications/read', { all: true });
    await queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }

  return (
    <div style={{ position: 'relative' }}>
      <button
        className="btn btn-quiet btn-icon"
        onClick={() => setOpen((value) => !value)}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
      >
        <Icon.Bell />
        {unread > 0 && (
          <span className="badge-count" style={{ position: 'absolute', top: -4, right: -4 }}>
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', right: 0, width: 340 }}>
            <div className="row" style={{ padding: 'var(--space-3) var(--space-5)' }}>
              <strong style={{ fontSize: 'var(--text-small)' }}>Notifications</strong>
              <div className="spacer" />
              <button className="btn btn-quiet btn-sm" onClick={markAll} disabled={unread === 0}>
                Mark all read
              </button>
            </div>
            <div className="menu-separator" />
            {items.length === 0 && <div className="menu-item muted">Nothing yet</div>}
            {items.map((item) => (
              <Link
                key={item.id}
                className="menu-item"
                href={item.issue_key ? `/browse/${item.issue_key}` : '#'}
                onClick={() => setOpen(false)}
                style={{ opacity: item.read_at ? 0.6 : 1, alignItems: 'flex-start' }}
              >
                <div className="col" style={{ gap: 2 }}>
                  <span style={{ fontSize: 'var(--text-small)' }}>
                    {describeNotification(item)}
                  </span>
                  <span className="meta">{new Date(item.created_at).toLocaleString()}</span>
                </div>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function describeNotification(item: NotificationRow): string {
  const who = item.actor_name ?? 'Someone';
  const key = item.issue_key ?? 'an issue';
  switch (item.kind) {
    case 'assigned':
      return `${who} assigned ${key} to you`;
    case 'mentioned':
      return `${who} mentioned you on ${key}`;
    case 'commented':
      return `${who} commented on ${key}`;
    case 'status_changed':
      return `${who} moved ${key} to ${String(item.payload.to ?? '')}`;
    case 'invited':
      return 'You were invited to this organisation';
    default:
      return `${who} updated ${key}`;
  }
}

// ---------------------------------------------------------------------------

function AvatarMenu({ me }: { me: MeResponse }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const queryClient = useQueryClient();
  const theme = useUiStore((state) => state.theme);
  const setTheme = useUiStore((state) => state.setTheme);
  const setShortcutsOpen = useTransientStore((state) => state.setShortcutsOpen);

  const canAdminister = me.orgPermissions.includes('admin.users.manage');

  async function switchTenant(tenantId: string) {
    // The server issues a token for the target organisation from the session we already
    // hold — no second sign-in (§8.1). The cache is then cleared entirely: not one row
    // from the previous organisation may survive the switch.
    try {
      const result = await apiPost<{ tenant: { name: string } }>('/auth/switch-tenant', { tenant_id: tenantId });
      queryClient.clear();
      setOpen(false);
      router.replace('/');
      router.refresh();
      toast(`Now in ${result.tenant.name}`, 'success');
    } catch (error) {
      toast(error instanceof ApiError ? error.message : 'Could not switch organisation', 'error');
    }
  }

  async function signOut() {
    await apiPost('/auth/logout');
    queryClient.clear();
    router.replace('/login');
  }

  return (
    <div style={{ position: 'relative' }}>
      <button className="btn btn-quiet btn-icon" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-haspopup="menu">
        <Avatar name={me.user.display_name} />
      </button>

      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0 }} onClick={() => setOpen(false)} aria-hidden />
          <div className="popover" style={{ top: '100%', right: 0, minWidth: 240 }} role="menu">
            <div style={{ padding: 'var(--space-4) var(--space-5)' }}>
              <div style={{ fontSize: 'var(--text-small)' }}>{me.user.display_name}</div>
              <div className="meta">{me.user.email}</div>
              <div className="meta">{me.tenant.name}</div>
            </div>
            <div className="menu-separator" />

            {me.tenants.length > 1 && (
              <>
                <div className="sidebar-label">Switch organisation</div>
                {me.tenants.map((tenant) => (
                  <button
                    key={tenant.id}
                    className="menu-item"
                    role="menuitem"
                    disabled={tenant.id === me.tenant.id}
                    onClick={() => switchTenant(tenant.id)}
                  >
                    {tenant.id === me.tenant.id ? <Icon.Check /> : <span style={{ width: 12 }} />}
                    {tenant.name}
                  </button>
                ))}
                <div className="menu-separator" />
              </>
            )}

            {canAdminister && (
              <Link className="menu-item" role="menuitem" href="/admin/users" onClick={() => setOpen(false)}>
                Administration
              </Link>
            )}
            <button className="menu-item" role="menuitem" onClick={() => { setShortcutsOpen(true); setOpen(false); }}>
              Keyboard shortcuts <kbd style={{ marginLeft: 'auto' }}>?</kbd>
            </button>
            <button className="menu-item" role="menuitem" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
              {theme === 'dark' ? 'Light theme' : 'Dark theme'}
            </button>
            <div className="menu-separator" />
            <button className="menu-item" role="menuitem" onClick={signOut}>
              Sign out
            </button>
          </div>
        </>
      )}
    </div>
  );
}
