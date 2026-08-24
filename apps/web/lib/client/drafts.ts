'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Unsaved text, kept where a lost session cannot take it (§10, "Session and client").
 *
 * The brief asks that a refresh failure preserve unsaved form state, prompt for a re-login,
 * and restore the state on return. The prompt and the return already work — a 401 the client
 * cannot refresh sends the shell to `/login?next=…` and back — but everything typed into an
 * inline editor lived in `useState`, so the round trip through the login screen took it with
 * it. The same applies to a tab that crashes, an accidental reload, and a laptop lid.
 *
 * The create modal solved this for itself with a localStorage draft. This is the general
 * version, and the rule it follows is the one that makes it safe to leave on:
 *
 *   a draft is forgotten the moment the server agrees with it.
 *
 * So a landed save clears its own draft, a reverted edit clears it, and only genuinely
 * unsaved text survives a reload. Nothing here decides *when* to save — that stays with the
 * blur and the mutation that already own it.
 */

const PREFIX = 'ttms.draft.';

/** A draft nobody has come back for in a week is noise, not work. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredDraft {
  value: string;
  at: number;
}

export function draftKey(scope: string, field: string): string {
  return `${scope}:${field}`;
}

export function readDraft(key: string): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    if (typeof parsed?.value !== 'string') return null;
    if (Date.now() - (parsed.at ?? 0) > MAX_AGE_MS) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    return parsed.value;
  } catch {
    return null;
  }
}

export function writeDraft(key: string, value: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify({ value, at: Date.now() } satisfies StoredDraft));
  } catch {
    // A full or blocked store must not break typing. The draft is a courtesy, not the record.
  }
}

export function clearDraft(key: string): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // As above.
  }
}

/** Every draft currently held, for the "unsaved work" notice. */
export function listDrafts(): { key: string; value: string }[] {
  if (typeof localStorage === 'undefined') return [];
  const out: { key: string; value: string }[] = [];
  for (let index = 0; index < localStorage.length; index++) {
    const storageKey = localStorage.key(index);
    if (!storageKey?.startsWith(PREFIX)) continue;
    const value = readDraft(storageKey.slice(PREFIX.length));
    if (value !== null) out.push({ key: storageKey.slice(PREFIX.length), value });
  }
  return out;
}

/**
 * A text value that survives a reload until the server agrees with it.
 *
 * `key` may be null — the caller does not always know what it is editing yet — in which case
 * this behaves exactly like `useState` seeded from the server.
 */
export function usePersistentDraft(
  key: string | null,
  serverValue: string,
): { value: string; set: (value: string) => void; reset: () => void; restored: boolean } {
  const [value, setValue] = useState(() => (key ? readDraft(key) ?? serverValue : serverValue));
  const [restored, setRestored] = useState(() => (key ? readDraft(key) !== null : false));
  const previousServerValue = useRef(serverValue);

  // A save landing, or another tab changing the row, arrives here as a new server value.
  useEffect(() => {
    if (previousServerValue.current === serverValue) return;
    previousServerValue.current = serverValue;

    const stored = key ? readDraft(key) : null;
    if (stored === null || stored === serverValue) {
      // Either nothing was pending, or what was pending is now what the server holds.
      if (key) clearDraft(key);
      setValue(serverValue);
      setRestored(false);
      return;
    }
    // Unsaved text and a moved server value: keep the text. Losing what someone typed to
    // show them what someone else typed is the trade this whole module exists to refuse —
    // and the 409 conflict banner is what surfaces the collision.
  }, [serverValue, key]);

  const set = useCallback(
    (next: string) => {
      setValue(next);
      setRestored(false);
      if (!key) return;
      if (next === serverValue) clearDraft(key);
      else writeDraft(key, next);
    },
    [key, serverValue],
  );

  const reset = useCallback(() => {
    setValue(serverValue);
    setRestored(false);
    if (key) clearDraft(key);
  }, [key, serverValue]);

  return { value, set, reset, restored };
}
