// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { clearDraft, draftKey, listDrafts, readDraft, usePersistentDraft, writeDraft } from './drafts';

/**
 * Unsaved text across a lost session (§10, "Session and client": *refresh failure — preserve
 * unsaved form state, prompt re-login, restore on return*).
 *
 * The prompt and the return were already there: a 401 the client cannot refresh sends the
 * shell to `/login?next=…` and back. What was missing is the middle clause — everything typed
 * into an inline editor lived in `useState` and did not survive the trip. These tests are
 * about the rule that makes leaving the store on safe: **a draft is forgotten the moment the
 * server agrees with it**, so only genuinely unsaved text is ever restored.
 */

beforeEach(() => {
  localStorage.clear();
});

describe('the store', () => {
  it('round-trips a value', () => {
    writeDraft('OPS-1:summary', 'Half a thought');
    expect(readDraft('OPS-1:summary')).toBe('Half a thought');
  });

  it('answers null for a key nobody wrote', () => {
    expect(readDraft('OPS-1:summary')).toBeNull();
  });

  it('forgets a draft nobody came back for in a week', () => {
    const key = draftKey('OPS-1', 'summary');
    localStorage.setItem(
      `ttms.draft.${key}`,
      JSON.stringify({ value: 'Ancient', at: Date.now() - 8 * 24 * 60 * 60 * 1000 }),
    );
    expect(readDraft(key)).toBeNull();
    // And it cleans up after itself rather than answering null forever.
    expect(localStorage.getItem(`ttms.draft.${key}`)).toBeNull();
  });

  it('survives a corrupt entry rather than throwing into a render', () => {
    localStorage.setItem('ttms.draft.OPS-1:summary', 'not json');
    expect(readDraft('OPS-1:summary')).toBeNull();
  });

  it('keeps drafts of different fields and different issues apart', () => {
    writeDraft(draftKey('OPS-1', 'summary'), 'One summary');
    writeDraft(draftKey('OPS-1', 'comment'), 'One comment');
    writeDraft(draftKey('OPS-2', 'comment'), 'Two comment');

    expect(readDraft(draftKey('OPS-1', 'summary'))).toBe('One summary');
    expect(readDraft(draftKey('OPS-1', 'comment'))).toBe('One comment');
    expect(readDraft(draftKey('OPS-2', 'comment'))).toBe('Two comment');
    expect(listDrafts()).toHaveLength(3);
  });

  it('ignores everything in localStorage that is not a draft', () => {
    localStorage.setItem('ttms.recentIssues', '[]');
    localStorage.setItem('ttms.createDraft', '{}');
    writeDraft('OPS-1:summary', 'Mine');
    expect(listDrafts().map((entry) => entry.key)).toEqual(['OPS-1:summary']);
  });
});

describe('usePersistentDraft', () => {
  it('starts from the server value when there is no draft', () => {
    const { result } = renderHook(() => usePersistentDraft('OPS-1:summary', 'Saved summary'));
    expect(result.current.value).toBe('Saved summary');
    expect(result.current.restored).toBe(false);
  });

  it('restores a stored draft and says that it did', () => {
    writeDraft('OPS-1:summary', 'What I was typing');
    const { result } = renderHook(() => usePersistentDraft('OPS-1:summary', 'Saved summary'));

    expect(result.current.value).toBe('What I was typing');
    // The notice matters: silently showing text the server does not have would be worse than
    // losing it, because the next blur would save something the person did not just write.
    expect(result.current.restored).toBe(true);
  });

  it('persists every keystroke, so a crash mid-sentence loses nothing', () => {
    const { result } = renderHook(() => usePersistentDraft('OPS-1:summary', 'Saved'));

    act(() => result.current.set('Sav'));
    act(() => result.current.set('Saved and'));
    expect(readDraft('OPS-1:summary')).toBe('Saved and');
  });

  it('forgets the draft when the text is typed back to the server value', () => {
    const { result } = renderHook(() => usePersistentDraft('OPS-1:summary', 'Saved'));

    act(() => result.current.set('Saved edited'));
    expect(readDraft('OPS-1:summary')).toBe('Saved edited');

    act(() => result.current.set('Saved'));
    expect(readDraft('OPS-1:summary')).toBeNull();
  });

  it('forgets the draft when the save lands', () => {
    let serverValue = 'Before';
    const { result, rerender } = renderHook(() => usePersistentDraft('OPS-1:summary', serverValue));

    act(() => result.current.set('After'));
    expect(readDraft('OPS-1:summary')).toBe('After');

    // The mutation succeeded and the query refetched: the server now says what was typed.
    serverValue = 'After';
    rerender();

    expect(readDraft('OPS-1:summary')).toBeNull();
    expect(result.current.value).toBe('After');
    expect(result.current.restored).toBe(false);
  });

  it('keeps unsaved text when the server value moves underneath it', () => {
    let serverValue = 'Before';
    const { result, rerender } = renderHook(() => usePersistentDraft('OPS-1:summary', serverValue));

    act(() => result.current.set('Mine, unsaved'));

    // Another tab, or another person, changed the row.
    serverValue = 'Theirs';
    rerender();

    // The typing wins. Losing what someone wrote in order to show them what someone else
    // wrote is the trade this module exists to refuse; the 409 banner surfaces the collision.
    expect(result.current.value).toBe('Mine, unsaved');
    expect(readDraft('OPS-1:summary')).toBe('Mine, unsaved');
  });

  it('takes the new server value when nothing was pending', () => {
    let serverValue = 'Before';
    const { result, rerender } = renderHook(() => usePersistentDraft('OPS-1:summary', serverValue));

    serverValue = 'Changed elsewhere';
    rerender();

    expect(result.current.value).toBe('Changed elsewhere');
  });

  it('discards on reset, and stops offering the restore', () => {
    writeDraft('OPS-1:summary', 'Abandoned');
    const { result } = renderHook(() => usePersistentDraft('OPS-1:summary', 'Saved'));
    expect(result.current.restored).toBe(true);

    act(() => result.current.reset());

    expect(result.current.value).toBe('Saved');
    expect(result.current.restored).toBe(false);
    expect(readDraft('OPS-1:summary')).toBeNull();
  });

  it('behaves like plain state when there is no key to store under', () => {
    const { result } = renderHook(() => usePersistentDraft(null, 'Saved'));

    act(() => result.current.set('Typed'));
    expect(result.current.value).toBe('Typed');
    expect(listDrafts()).toEqual([]);
  });
});

describe('the round trip a lost session actually makes', () => {
  it('restores what was typed after the login screen and back', () => {
    // Typing, on the issue screen.
    const first = renderHook(() => usePersistentDraft(draftKey('OPS-7', 'comment'), ''));
    act(() => first.result.current.set('A comment I will lose my session over'));
    first.unmount();

    // The refresh failed, the shell sent us to /login?next=/browse/OPS-7, we signed in, and
    // the screen mounted again. Only localStorage survived that.
    const second = renderHook(() => usePersistentDraft(draftKey('OPS-7', 'comment'), ''));

    expect(second.result.current.value).toBe('A comment I will lose my session over');
    expect(second.result.current.restored).toBe(true);
  });

  it('does not resurrect a comment that was posted before the session died', () => {
    const key = draftKey('OPS-7', 'comment');
    const first = renderHook(() => usePersistentDraft(key, ''));
    act(() => first.result.current.set('Posted'));
    act(() => first.result.current.reset()); // what onSuccess does
    first.unmount();

    const second = renderHook(() => usePersistentDraft(key, ''));
    expect(second.result.current.value).toBe('');
    expect(second.result.current.restored).toBe(false);
  });

  it('keeps two issues’ comments apart across the same round trip', () => {
    const one = renderHook(() => usePersistentDraft(draftKey('OPS-1', 'comment'), ''));
    const two = renderHook(() => usePersistentDraft(draftKey('OPS-2', 'comment'), ''));
    act(() => one.result.current.set('For one'));
    act(() => two.result.current.set('For two'));
    one.unmount();
    two.unmount();

    expect(renderHook(() => usePersistentDraft(draftKey('OPS-1', 'comment'), '')).result.current.value).toBe(
      'For one',
    );
    expect(renderHook(() => usePersistentDraft(draftKey('OPS-2', 'comment'), '')).result.current.value).toBe(
      'For two',
    );
  });

  it('clears cleanly, so a signed-out machine holds nothing', () => {
    writeDraft(draftKey('OPS-1', 'comment'), 'Something');
    clearDraft(draftKey('OPS-1', 'comment'));
    expect(listDrafts()).toEqual([]);
  });
});
