import { describe, expect, it } from 'vitest';
import { isCurrentIssueRoute } from './browse-route';

/**
 * The guard that keeps the canonical issue route from rendering a second, stale copy of
 * the issue screen underneath the intercepted modal (§1.8). The end-to-end proof is in
 * `e2e/issue.spec.ts` — "stepping to another issue leaves exactly one issue screen
 * mounted" — which is the test that would have caught the defect. These pin the decision
 * itself, including the cases a browser is an expensive way to reach.
 */
describe('isCurrentIssueRoute', () => {
  it('renders the copy the URL names', () => {
    expect(isCurrentIssueRoute('/browse/OPS-4', 'OPS-4')).toBe(true);
  });

  it('hides a copy the URL has moved on from — the §1.8 case', () => {
    expect(isCurrentIssueRoute('/browse/OPS-6', 'OPS-5')).toBe(false);
  });

  it('compares the two ends decoded, so an encoded pathname still matches its segment', () => {
    expect(isCurrentIssueRoute('/browse/PROJ%201-2', 'PROJ 1-2')).toBe(true);
    expect(isCurrentIssueRoute('/browse/PROJ%201-2', 'PROJ%201-2')).toBe(true);
  });

  it('does not confuse two keys that differ only in encoding', () => {
    expect(isCurrentIssueRoute('/browse/PROJ%201-2', 'PROJ 1-3')).toBe(false);
  });

  it('hides the copy while the URL is somewhere else entirely', () => {
    expect(isCurrentIssueRoute('/issues', 'OPS-4')).toBe(false);
    expect(isCurrentIssueRoute('/projects/OPS/board', 'OPS-4')).toBe(false);
    expect(isCurrentIssueRoute('/browsers/OPS-4', 'OPS-4')).toBe(false);
  });

  it('does not match a deeper path that merely starts with the key', () => {
    expect(isCurrentIssueRoute('/browse/OPS-4/comments', 'OPS-4')).toBe(false);
  });

  it('treats a null pathname as not current rather than throwing', () => {
    expect(isCurrentIssueRoute(null, 'OPS-4')).toBe(false);
  });

  it('compares malformed encoding as written instead of throwing inside a render', () => {
    expect(isCurrentIssueRoute('/browse/100%', '100%')).toBe(true);
    expect(isCurrentIssueRoute('/browse/100%', 'OPS-4')).toBe(false);
  });
});
