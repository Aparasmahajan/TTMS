import { BrowseIssueScreen } from '@/components/issue/BrowseIssueScreen';

/**
 * The canonical issue route. The board opens the same component as an intercepted modal;
 * a refresh lands here, which is what makes the modal state survive one.
 *
 * A server component, so the key reaches the screen as a prop taken from this render's
 * segment rather than from the router's view of the current URL. That distinction is the
 * fix for §1.8: this route is also intercepted into the `@modal` slot, so a soft navigation
 * between two issues fills the modal and leaves this slot mounted on the previous one. Only
 * a per-render value lets that leftover copy notice it is stale and render nothing — see
 * `components/issue/BrowseIssueScreen.tsx` and `lib/client/browse-route.ts`.
 */
export default function BrowseIssuePage({ params }: { params: { key: string } }) {
  return <BrowseIssueScreen issueKey={decodeURIComponent(params.key)} />;
}
