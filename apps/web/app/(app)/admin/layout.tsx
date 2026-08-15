'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useMe } from '@/lib/client/hooks';
import { DeniedState } from '@/components/primitives';

const TABS = [
  { href: '/admin/users', label: 'Users' },
  { href: '/admin/roles', label: 'Roles' },
  { href: '/admin/audit', label: 'Audit log' },
  { href: '/admin/organisation', label: 'Organisation' },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { data: me } = useMe();

  const permitted = new Set(me?.orgPermissions ?? []);
  const canReachAnything =
    permitted.has('admin.users.manage') ||
    permitted.has('admin.roles.manage') ||
    permitted.has('admin.audit.view') ||
    permitted.has('admin.tenant.edit');

  if (me && !canReachAnything) {
    return (
      <div className="page">
        <DeniedState reason="Administration requires one of admin.users.manage, admin.roles.manage, admin.audit.view or admin.tenant.edit." />
      </div>
    );
  }

  return (
    <div className="main-scroll">
      <div className="page-wide">
        <h1 style={{ marginBottom: 'var(--space-5)' }}>Administration</h1>
        <div className="tabs" role="tablist">
          {TABS.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              role="tab"
              aria-selected={pathname === tab.href}
              className={pathname === tab.href ? 'tab tab-active' : 'tab'}
            >
              {tab.label}
            </Link>
          ))}
        </div>
        <div style={{ paddingTop: 'var(--space-6)' }}>{children}</div>
      </div>
    </div>
  );
}
