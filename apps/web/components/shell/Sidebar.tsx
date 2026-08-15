'use client';

import Link from 'next/link';
import { usePathname, useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import type { MeResponse, Project } from '@ttms/shared';
import { apiGet } from '@/lib/client/api';
import { useUiStore } from '@/lib/client/stores';
import { Icon } from '@/components/primitives';

const VIEWS = [
  { slug: 'board', label: 'Board', icon: Icon.Board, agileOnly: false },
  { slug: 'backlog', label: 'Backlog', icon: Icon.Backlog, agileOnly: true },
  { slug: 'list', label: 'List', icon: Icon.List, agileOnly: false },
  { slug: 'reports', label: 'Reports', icon: Icon.Chart, agileOnly: true },
  { slug: 'settings', label: 'Settings', icon: Icon.Settings, agileOnly: false },
];

/**
 * The current project's views plus starred projects. Sidebar state and the last view
 * visited per project both persist, so returning to a project lands where you left it.
 */
export function Sidebar({ me }: { me: MeResponse }) {
  const pathname = usePathname();
  const params = useParams<{ key?: string }>();
  const collapsed = useUiStore((state) => state.sidebarCollapsed);
  const toggle = useUiStore((state) => state.toggleSidebar);
  const starred = useUiStore((state) => state.starredProjects);
  const lastViews = useUiStore((state) => state.lastViewByProject);

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => apiGet<Project[]>('/projects', signal),
  });

  const currentKey = params?.key;
  const current = projects?.find((project) => project.key === currentKey);
  const agile = current?.features.agile ?? false;

  return (
    <nav className={collapsed ? 'sidebar sidebar-collapsed' : 'sidebar'} aria-label="Primary">
      {current && (
        <div className="sidebar-section">
          {!collapsed && (
            <div className="sidebar-label" title={current.name}>
              {current.key} · {current.name}
              {current.archived && ' (archived)'}
            </div>
          )}
          {VIEWS.filter((view) => !view.agileOnly || agile).map((view) => {
            const href = `/projects/${current.key}/${view.slug}`;
            const active = pathname?.startsWith(href);
            const Glyph = view.icon;
            return (
              <Link
                key={view.slug}
                href={href}
                className={active ? 'nav-item nav-item-active' : 'nav-item'}
                aria-current={active ? 'page' : undefined}
                title={view.label}
              >
                <Glyph />
                {!collapsed && view.label}
              </Link>
            );
          })}
        </div>
      )}

      <div className="sidebar-section">
        {!collapsed && <div className="sidebar-label">Starred</div>}
        {starred.length === 0 && !collapsed && (
          <div className="nav-item muted" style={{ cursor: 'default' }}>
            <span className="meta">Star a project to pin it here</span>
          </div>
        )}
        {starred.map((key) => {
          const project = projects?.find((candidate) => candidate.key === key);
          if (!project) return null;
          const view = lastViews[key] ?? 'board';
          return (
            <Link key={key} href={`/projects/${key}/${view}`} className="nav-item" title={project.name}>
              <Icon.Star filled />
              {!collapsed && (
                <span className="truncate">
                  {project.key} · {project.name}
                </span>
              )}
            </Link>
          );
        })}
      </div>

      <div className="sidebar-section">
        <Link href="/issues" className={pathname === '/issues' ? 'nav-item nav-item-active' : 'nav-item'}>
          <Icon.List />
          {!collapsed && 'All issues'}
        </Link>
        <Link href="/projects" className={pathname === '/projects' ? 'nav-item nav-item-active' : 'nav-item'}>
          <Icon.Board />
          {!collapsed && 'Projects'}
        </Link>
        {me.orgPermissions.includes('admin.users.manage') && (
          <Link href="/admin/users" className={pathname?.startsWith('/admin') ? 'nav-item nav-item-active' : 'nav-item'}>
            <Icon.Settings />
            {!collapsed && 'Administration'}
          </Link>
        )}
      </div>

      <div className="spacer" />
      <button className="nav-item" onClick={toggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
        {collapsed ? <Icon.ChevronRight /> : <Icon.ChevronLeft />}
        {!collapsed && <span className="meta">Collapse</span>}
      </button>
    </nav>
  );
}
