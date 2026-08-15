'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AuditEntry, User } from '@ttms/shared';
import { apiGet, apiGetWithMeta } from '@/lib/client/api';
import { usePermissions } from '@/lib/client/hooks';
import { DeniedState, EmptyState, SkeletonRows, formatRelative } from '@/components/primitives';

interface AuditRow extends AuditEntry {
  actor_name: string;
}

const ENTITIES = ['issue', 'project', 'sprint', 'user', 'role', 'tenant'];

export default function AuditPage() {
  const permissions = usePermissions(null);
  const [entity, setEntity] = useState('');
  const [actorId, setActorId] = useState('');
  const [field, setField] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const params = new URLSearchParams();
  if (entity) params.set('entity', entity);
  if (actorId) params.set('actorId', actorId);
  if (field) params.set('field', field);
  if (from) params.set('from', new Date(`${from}T00:00:00.000Z`).toISOString());
  if (to) params.set('to', new Date(`${to}T23:59:59.999Z`).toISOString());
  params.set('limit', '200');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['audit', params.toString()],
    queryFn: ({ signal }) => apiGetWithMeta<AuditRow[]>(`/admin/audit?${params.toString()}`, signal),
    enabled: permissions.can('admin.audit.view'),
  });

  const { data: users } = useQuery({
    queryKey: ['admin-users'],
    queryFn: ({ signal }) => apiGet<User[]>('/admin/users', signal),
    enabled: permissions.can('admin.users.manage'),
  });

  if (!permissions.can('admin.audit.view')) {
    return <DeniedState reason={permissions.reason('admin.audit.view')!} />;
  }

  const rows = data?.data ?? [];

  return (
    <>
      <div className="toolbar" style={{ border: 'var(--hairline) solid var(--line)', marginBottom: 'var(--space-5)' }}>
        <select className="select" style={{ width: 120 }} value={entity} onChange={(event) => setEntity(event.target.value)} aria-label="Entity">
          <option value="">All entities</option>
          {ENTITIES.map((candidate) => (
            <option key={candidate} value={candidate}>
              {candidate}
            </option>
          ))}
        </select>

        <select className="select" style={{ width: 170 }} value={actorId} onChange={(event) => setActorId(event.target.value)} aria-label="Actor">
          <option value="">Anyone</option>
          {(users ?? []).map((user) => (
            <option key={user.id} value={user.id}>
              {user.display_name}
            </option>
          ))}
        </select>

        <input
          className="input"
          style={{ width: 130 }}
          placeholder="Field"
          value={field}
          onChange={(event) => setField(event.target.value)}
          aria-label="Field"
        />

        <label className="meta" htmlFor="audit-from">
          From
        </label>
        <input id="audit-from" className="input" style={{ width: 140 }} type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
        <label className="meta" htmlFor="audit-to">
          To
        </label>
        <input id="audit-to" className="input" style={{ width: 140 }} type="date" value={to} onChange={(event) => setTo(event.target.value)} />

        <div className="spacer" />
        <span className="meta">{Number(data?.meta?.total ?? 0)} entries</span>
        <a className="btn btn-sm" href={`/api/v1/admin/audit?${params.toString()}&format=csv`} download>
          Export CSV
        </a>
      </div>

      <div className="panel">
        {isLoading && <SkeletonRows rows={14} columns={6} />}
        {isError && <EmptyState title="Could not load the audit log" body="Try narrowing the date range." />}
        {!isLoading && rows.length === 0 && (
          <EmptyState title="Nothing recorded" body="No audit entries match these filters." />
        )}
        {rows.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 130 }}>When</th>
                <th style={{ width: 150 }}>Actor</th>
                <th style={{ width: 90 }}>Entity</th>
                <th style={{ width: 130 }}>Action</th>
                <th style={{ width: 130 }}>Field</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className="meta" title={row.at}>
                    {formatRelative(row.at)}
                  </td>
                  <td>{row.actor_name}</td>
                  <td className="meta">{row.entity}</td>
                  <td>{row.action}</td>
                  <td className="mono meta">{row.field || '—'}</td>
                  <td className="wrap-anywhere">
                    {row.field ? (
                      <>
                        <span className="muted">{row.old_value || 'empty'}</span> → <strong>{row.new_value || 'empty'}</strong>
                      </>
                    ) : (
                      <span className="meta">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <p className="meta" style={{ marginTop: 'var(--space-5)' }}>
        Every mutation writes here with its before and after. The activity feed on an issue reads the same rows.
      </p>
    </>
  );
}
