'use client';

import { useQuery } from '@tanstack/react-query';
import { apiGetWithMeta } from '@/lib/client/api';
import { Icon } from '@/components/primitives';

interface StorageStatus {
  readOnly: boolean;
  reason: string | null;
  externalReloadAt: string | null;
  queue: { depth: number };
}

/**
 * The workbook can be locked by someone having it open in desktop Excel, or edited
 * underneath the server. Both are normal in a pilot and both must be visible rather than
 * silently degrading.
 */
export function StorageBanner() {
  const { data } = useQuery({
    queryKey: ['storage-status'],
    queryFn: async () => {
      const result = await apiGetWithMeta<unknown>('/me');
      return (result.meta?.storage ?? null) as StorageStatus | null;
    },
    refetchInterval: 15_000,
    staleTime: 10_000,
  });

  if (!data) return null;

  if (data.readOnly) {
    return (
      <div className="banner" role="status">
        <Icon.Warning />
        <span>
          <strong>Read-only, retrying.</strong> {data.reason ?? 'The workbook is locked by another application.'}{' '}
          Your changes are held and will be written as soon as it is released.
        </span>
        {data.queue.depth > 0 && <span className="meta">{data.queue.depth} queued</span>}
      </div>
    );
  }

  if (data.externalReloadAt && Date.now() - Date.parse(data.externalReloadAt) < 60_000) {
    return (
      <div className="banner" role="status">
        <Icon.Warning />
        The workbook was changed outside this application and has been reloaded. If you were mid-edit, save
        again and check for a conflict banner.
      </div>
    );
  }

  return null;
}
