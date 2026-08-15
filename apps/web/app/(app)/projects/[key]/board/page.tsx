'use client';

import { useEffect } from 'react';
import { useParams } from 'next/navigation';
import { BoardView } from '@/components/board/BoardView';
import { useProjectByKey } from '@/lib/client/project';
import { useUiStore } from '@/lib/client/stores';
import { EmptyState, SkeletonCards } from '@/components/primitives';

export default function BoardPage() {
  const params = useParams<{ key: string }>();
  const projectKey = params.key;
  const { data: project, isLoading } = useProjectByKey(projectKey);
  const setLastView = useUiStore((state) => state.setLastView);

  useEffect(() => {
    setLastView(projectKey, 'board');
  }, [projectKey, setLastView]);

  if (isLoading) {
    return (
      <div className="board">
        <div className="board-column">
          <div className="board-column-scroll">
            <SkeletonCards />
          </div>
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="page">
        <EmptyState title="Project not found" body={`No project with key ${projectKey} is visible to you.`} />
      </div>
    );
  }

  return (
    <>
      {project.archived && (
        <div className="banner banner-info">
          {project.key} is archived. It is readable by direct link, but nothing here can be changed.
        </div>
      )}
      <BoardView projectKey={project.key} projectId={project.id} />
    </>
  );
}
