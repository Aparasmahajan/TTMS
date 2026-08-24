'use client';

import { Suspense } from 'react';
import { usePathname } from 'next/navigation';
import { IssueDetail } from '@/components/issue/IssueDetail';
import { SkeletonRows } from '@/components/primitives';
import { isCurrentIssueRoute } from '@/lib/client/browse-route';

/**
 * The client half of the canonical issue route.
 *
 * `issueKey` is a **prop**, not `useParams()`, and that is the whole point (§1.8).
 * `useParams` reads a context the router keeps for the current URL, so every copy of this
 * screen — including the one the intercepting route left behind in the `children` slot —
 * sees the same, newest key and no copy can tell it is the stale one. A prop is fixed when
 * that slot was last rendered, so the leftover copy still knows which issue it was for, and
 * `usePathname()` tells it the URL has moved on.
 */
export function BrowseIssueScreen({ issueKey }: { issueKey: string }) {
  const pathname = usePathname();
  if (!isCurrentIssueRoute(pathname, issueKey)) return null;

  return (
    <div className="main-scroll">
      <Suspense fallback={<div className="page"><SkeletonRows rows={8} columns={2} /></div>}>
        <IssueDetail issueKey={issueKey} />
      </Suspense>
    </div>
  );
}
