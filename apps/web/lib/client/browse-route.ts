/**
 * One question, asked by the canonical issue route: is this render still the one the URL
 * is pointing at?
 *
 * `/browse/[key]` is served twice over — once as a page in the `children` slot, once
 * intercepted into the `@modal` slot (`app/(app)/@modal/(.)browse/[key]`). A soft
 * navigation between two issues fills the modal and leaves `children` on the copy it was
 * matched for, because the router only re-renders the slot the interception claimed. That
 * leftover copy is stale, and rendering it means two mounted issue screens: two fetches,
 * two sets of document keyboard bindings, and one keystroke becoming two writes racing
 * each other into a 409 (pending §1.8).
 *
 * The segment a render was matched for and the pathname the browser is actually showing
 * answer it between them, synchronously and with no cross-slot bookkeeping.
 */
export function isCurrentIssueRoute(pathname: string | null, issueKey: string): boolean {
  if (!pathname || !pathname.startsWith('/browse/')) return false;
  const named = pathname.slice('/browse/'.length);
  if (named.includes('/')) return false;
  // The pathname is percent-encoded; the segment may or may not be. Both are decoded
  // before they are compared, because a key is user-chosen text and `PROJ 1-2` is legal.
  return safeDecode(named) === safeDecode(issueKey);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A lone `%` is not valid percent-encoding. Compare it as written rather than throwing
    // inside a render.
    return value;
  }
}
