'use client';

import { Suspense } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { IssueDetail } from '@/components/issue/IssueDetail';
import { useDialog } from '@/lib/client/hooks';
import { Icon, SkeletonRows } from '@/components/primitives';

/**
 * The issue opened as a modal over whatever screen you came from, with the URL updated
 * to /browse/KEY. Refreshing that URL falls through to the full route, so nothing is
 * lost — the modal is a presentation choice, not where the state lives.
 */
export default function InterceptedIssueModal() {
  const router = useRouter();
  const params = useParams<{ key: string }>();
  const issueKey = decodeURIComponent(params.key);
  const ref = useDialog(true, () => router.back());

  return (
    <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && router.back()}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={`Issue ${issueKey}`} ref={ref}>
        <div className="modal-header">
          <span className="panel-title mono">{issueKey}</span>
          <div className="row">
            <a className="btn btn-sm" href={`/browse/${issueKey}`}>
              Open full page
            </a>
            <button className="btn btn-quiet btn-icon" onClick={() => router.back()} aria-label="Close">
              <Icon.Close />
            </button>
          </div>
        </div>
        <div className="modal-body">
          <Suspense fallback={<SkeletonRows rows={8} columns={2} />}>
            <IssueDetail issueKey={issueKey} compact />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
