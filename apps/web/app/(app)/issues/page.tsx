'use client';

import { Suspense } from 'react';
import { IssueListView } from '@/components/list/IssueListView';
import { SkeletonRows } from '@/components/primitives';

/** Every issue the signed-in user may see, across projects. */
export default function AllIssuesPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={12} columns={6} />}>
      <IssueListView />
    </Suspense>
  );
}
