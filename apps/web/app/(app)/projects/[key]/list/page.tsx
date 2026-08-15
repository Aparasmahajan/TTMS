'use client';

import { Suspense, useEffect } from 'react';
import { useParams } from 'next/navigation';
import { IssueListView } from '@/components/list/IssueListView';
import { useProjectByKey } from '@/lib/client/project';
import { useUiStore } from '@/lib/client/stores';
import { EmptyState, SkeletonRows } from '@/components/primitives';

export default function ProjectListPage() {
  const params = useParams<{ key: string }>();
  const projectKey = params.key;
  const { data: project, isLoading } = useProjectByKey(projectKey);
  const setLastView = useUiStore((state) => state.setLastView);

  useEffect(() => setLastView(projectKey, 'list'), [projectKey, setLastView]);

  if (isLoading) return <SkeletonRows rows={12} columns={6} />;
  if (!project) {
    return (
      <div className="page">
        <EmptyState title="Project not found" body={`No project with key ${projectKey} is visible to you.`} />
      </div>
    );
  }

  return (
    <Suspense fallback={<SkeletonRows rows={12} columns={6} />}>
      <IssueListView projectKey={project.key} projectId={project.id} />
    </Suspense>
  );
}
