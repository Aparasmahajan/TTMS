import { describe, expect, it } from 'vitest';
import { browseHref, parseResultSet, toSearchString, type ResultSetRef } from './result-set';

/**
 * Previous/next through the originating result set (§8.5).
 *
 * The reference travels in the URL, so the only thing that can break it is the two ends
 * disagreeing: a screen writes `from=backlog` and the detail screen reads something else,
 * and the control silently disappears — which is exactly how the backlog went without one
 * until now. A round trip per kind is the whole contract.
 */

const REFS: ResultSetRef[] = [
  { kind: 'list', query: 'project = "OPS" AND status IN ("Open") ORDER BY updated DESC' },
  { kind: 'board', projectId: '2cd5fb90-7667-44b1-9465-3d73942f191c', sprintId: 'c4d6eb12-83aa-4c20-b6fa-437379630902' },
  { kind: 'board', projectId: '2cd5fb90-7667-44b1-9465-3d73942f191c', sprintId: null },
  { kind: 'backlog', projectId: '2cd5fb90-7667-44b1-9465-3d73942f191c' },
  { kind: 'search', term: 'login' },
];

function paramsOf(href: string): URLSearchParams {
  return new URLSearchParams(href.slice(href.indexOf('?') + 1));
}

describe('the result-set reference', () => {
  it.each(REFS.map((ref) => [ref.kind + ('sprintId' in ref && !ref.sprintId ? ' (no sprint)' : ''), ref] as const))(
    'survives the trip through a URL: %s',
    (_name, ref) => {
      expect(parseResultSet(paramsOf(browseHref('OPS-12', ref)))).toEqual(ref);
    },
  );

  it('keeps the issue key encoded, because a key is what lands in the path', () => {
    expect(browseHref('OPS-12', null)).toBe('/browse/OPS-12');
    expect(browseHref('A B', null)).toBe('/browse/A%20B');
  });

  it('reads no reference at all rather than an empty one', () => {
    expect(parseResultSet(null)).toBeNull();
    expect(parseResultSet(new URLSearchParams())).toBeNull();
    // A board or backlog without its project cannot be re-derived, so it is not a set.
    expect(parseResultSet(new URLSearchParams('from=board'))).toBeNull();
    expect(parseResultSet(new URLSearchParams('from=backlog'))).toBeNull();
    expect(parseResultSet(new URLSearchParams('from=search'))).toBeNull();
    expect(parseResultSet(new URLSearchParams('from=elsewhere'))).toBeNull();
  });

  it('carries the same query string onward, so stepping through does not lose the set', () => {
    for (const ref of REFS) {
      expect(parseResultSet(new URLSearchParams(toSearchString(ref)))).toEqual(ref);
    }
    expect(toSearchString(null)).toBe('');
  });

  it('treats an empty list query as the whole list rather than as no reference', () => {
    // The list screen with no filter is still a result set — it is every issue, in order.
    expect(parseResultSet(paramsOf(browseHref('OPS-1', { kind: 'list', query: '' })))).toEqual({
      kind: 'list',
      query: '',
    });
  });
});
