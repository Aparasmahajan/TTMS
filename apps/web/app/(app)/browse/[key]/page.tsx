'use client';

import { Suspense } from 'react';
import { useParams } from 'next/navigation';
import { IssueDetail } from '@/components/issue/IssueDetail';
import { SkeletonRows } from '@/components/primitives';

/**
 * The canonical issue route. The board opens the same component as an intercepted modal;
 * a refresh lands here, which is what makes the modal state survive one.
 *
 * The detail screen reads the `from` parameter to step through the result set it was
 * opened from, so it needs a Suspense boundary around the search params.
 */
export default function BrowseIssuePage() {
  const params = useParams<{ key: string }>();
  return (
    <div className="main-scroll">
      <Suspense fallback={<div className="page"><SkeletonRows rows={8} columns={2} /></div>}>
        <IssueDetail issueKey={decodeURIComponent(params.key)} />
      </Suspense>
    </div>
  );
}
