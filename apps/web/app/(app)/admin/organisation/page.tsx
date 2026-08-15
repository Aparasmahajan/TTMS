'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiPatch } from '@/lib/client/api';
import { useMe, usePermissions } from '@/lib/client/hooks';
import { toast } from '@/lib/client/stores';
import { DeniedState, GuardedButton, SkeletonRows } from '@/components/primitives';

export default function OrganisationPage() {
  const { data: me } = useMe();
  const permissions = usePermissions(null);
  const queryClient = useQueryClient();
  const [name, setName] = useState('');

  if (!me) return <SkeletonRows rows={4} columns={2} />;
  if (!permissions.can('admin.tenant.edit')) {
    return <DeniedState reason={permissions.reason('admin.tenant.edit')!} />;
  }

  return (
    <div className="panel" style={{ maxWidth: 560 }}>
      <div className="panel-body">
        <div className="field">
          <label className="field-label" htmlFor="tenant-name">
            Organisation name
          </label>
          <input
            id="tenant-name"
            className="input"
            defaultValue={me.tenant.name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="field">
          <span className="field-label">Slug</span>
          <code>{me.tenant.slug}</code>
          <span className="field-hint">The slug is fixed once the organisation exists.</span>
        </div>
        <div className="field">
          <span className="field-label">Plan</span>
          <span className="chip">{me.tenant.plan}</span>
        </div>

        <div className="row">
          <GuardedButton
            className="btn btn-primary"
            deniedReason={permissions.reason('admin.tenant.edit')}
            disabled={!name || name === me.tenant.name}
            onClick={async () => {
              await apiPatch('/admin/tenant', { name });
              toast('Organisation updated', 'success');
              void queryClient.invalidateQueries({ queryKey: ['me'] });
            }}
          >
            Save
          </GuardedButton>
          <a className="btn" href="/api/v1/admin/export" download>
            Export everything (JSON)
          </a>
        </div>
      </div>
    </div>
  );
}
