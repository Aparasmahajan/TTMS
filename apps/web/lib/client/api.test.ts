// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  OfflineError,
  apiGet,
  apiPatch,
  apiPost,
  apiRequest,
  replayQueuedMutations,
} from './api';
import { clearQueue, describeMutation, isQueueable, readQueue } from './offline-queue';

/**
 * The client's view of the API (§10 "Session and client", pending §3.10).
 *
 * Three behaviours here were built and documented but never proved, and all three are the
 * kind that only misbehave on a bad day: the transparent token refresh (which must retry
 * *once*, not forever), the offline queue (which must replay in order and drop what the
 * server refuses), and the rule that a session call is never queued. A test that fails
 * when one of them regresses is the difference between "it says it does this" and "it
 * does this".
 */

interface Reply {
  status?: number;
  body?: unknown;
  json?: boolean;
}

/** A fetch stand-in that answers from a script and records what it was asked. */
function scriptedFetch(replies: Reply[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  let index = 0;

  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const reply = replies[Math.min(index, replies.length - 1)] ?? {};
    index += 1;
    const json = reply.json ?? true;
    return {
      ok: (reply.status ?? 200) < 400,
      status: reply.status ?? 200,
      headers: new Headers(json ? { 'content-type': 'application/json' } : { 'content-type': 'text/plain' }),
      json: async () => reply.body ?? { data: null },
      text: async () => String(reply.body ?? ''),
    } as unknown as Response;
  });

  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function setOnline(online: boolean) {
  Object.defineProperty(window.navigator, 'onLine', { value: online, configurable: true });
}

const envelope = (data: unknown) => ({ data });
const failure = (code: string, message: string) => ({ error: { code, message } });

beforeEach(async () => {
  localStorage.clear();
  clearQueue();
  setOnline(true);
  // `api.ts` keeps one in-flight refresh at module scope so several requests expiring at
  // once share it rather than racing, and releases it on a `setTimeout(0)`. That is the
  // right behaviour and it is also state that outlives a test, so one macrotask is let
  // through here — otherwise the next test's first 401 is answered by the previous test's
  // refresh and never calls the server at all.
  await new Promise((resolve) => setTimeout(resolve, 0));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the response envelope', () => {
  it('unwraps { data } and hands back what is inside it', async () => {
    scriptedFetch([{ body: envelope({ key: 'OPS-1' }) }]);
    await expect(apiGet<{ key: string }>('/issues/OPS-1')).resolves.toEqual({ key: 'OPS-1' });
  });

  it('turns { error } into an ApiError carrying the code, so callers can branch on it', async () => {
    scriptedFetch([{ status: 409, body: failure('conflict', 'Someone else changed this issue.') }]);

    const error = await apiPatch('/issues/OPS-1', { summary: 'x' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('conflict');
    expect((error as ApiError).status).toBe(409);
  });

  it('does not mistake a non-JSON body for an envelope', async () => {
    scriptedFetch([{ body: 'id,summary\n1,x', json: false }]);
    await expect(apiGet<string>('/admin/audit?format=csv')).resolves.toContain('id,summary');
  });
});

describe('the access token expiring mid-write', () => {
  it('refreshes and retries once, so the write lands without the user seeing anything', async () => {
    const { calls } = scriptedFetch([
      { status: 401, body: failure('unauthenticated', 'Token expired') },
      { status: 200, body: envelope(true) }, // the refresh
      { status: 200, body: envelope({ id: 'OPS-1' }) }, // the retry
    ]);

    await expect(apiPatch('/issues/OPS-1', { summary: 'edited' })).resolves.toEqual({ id: 'OPS-1' });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'PATCH /api/v1/issues/OPS-1',
      'POST /api/v1/auth/refresh',
      'PATCH /api/v1/issues/OPS-1',
    ]);
  });

  it('retries exactly once — a second 401 is reported, not refreshed again', async () => {
    const { calls } = scriptedFetch([
      { status: 401, body: failure('unauthenticated', 'Token expired') },
      { status: 200, body: envelope(true) },
      { status: 401, body: failure('unauthenticated', 'Still expired') },
    ]);

    await expect(apiPatch('/issues/OPS-1', { summary: 'edited' })).rejects.toThrow('Still expired');
    // Three calls, not an unbounded refresh loop.
    expect(calls).toHaveLength(3);
  });

  it('gives up without a retry when the refresh itself fails, so a dead session is not hidden', async () => {
    const { calls } = scriptedFetch([
      { status: 401, body: failure('unauthenticated', 'Token expired') },
      { status: 401, body: failure('unauthenticated', 'Refresh token revoked') },
    ]);

    await expect(apiPatch('/issues/OPS-1', { summary: 'edited' })).rejects.toThrow('Token expired');
    expect(calls).toHaveLength(2);
  });

  it('does not try to refresh the login call itself', async () => {
    const { calls } = scriptedFetch([{ status: 401, body: failure('unauthenticated', 'Wrong password') }]);

    await expect(
      apiRequest('/auth/login', { method: 'POST', body: {}, retryOnUnauthenticated: false }),
    ).rejects.toThrow('Wrong password');
    expect(calls).toHaveLength(1);
  });
});

describe('a write attempted with no connection', () => {
  it('is queued rather than lost, and says so', async () => {
    scriptedFetch([]);
    setOnline(false);

    const error = await apiPatch('/issues/OPS-1', { summary: 'edited offline' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OfflineError);
    expect((error as OfflineError).queued).toBe(true);
    expect((error as OfflineError).message).toMatch(/queued/i);

    const queue = readQueue();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      method: 'PATCH',
      path: '/issues/OPS-1',
      body: { summary: 'edited offline' },
    });
  });

  it('never queues a session call, because replaying one twenty minutes later is wrong', async () => {
    scriptedFetch([]);
    setOnline(false);

    const error = await apiPost('/auth/login', { email: 'a@b.c' }).catch((caught: unknown) => caught);
    expect((error as OfflineError).queued).toBe(false);
    expect((error as OfflineError).message).not.toMatch(/queued/i);
    expect(readQueue()).toHaveLength(0);
    expect(isQueueable('/auth/refresh')).toBe(false);
    expect(isQueueable('/issues/OPS-1')).toBe(true);
  });

  it('leaves reads alone — a GET with no connection fails now rather than later', async () => {
    const { fetchMock } = scriptedFetch([{ body: envelope([]) }]);
    setOnline(false);

    await apiGet('/issues');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(readQueue()).toHaveLength(0);
  });

  it('survives the tab closing, because the queue is in localStorage and not in memory', async () => {
    scriptedFetch([]);
    setOnline(false);
    await apiPost('/issues/OPS-1/comments', { body: 'written on a train' }).catch(() => undefined);

    // What a fresh page load would read.
    const persisted = JSON.parse(localStorage.getItem('ttms.offlineQueue') ?? '[]') as unknown[];
    expect(persisted).toHaveLength(1);
  });
});

describe('replaying the queue on reconnect', () => {
  async function queueThree() {
    setOnline(false);
    await apiPatch('/issues/OPS-1', { summary: 'first' }).catch(() => undefined);
    await apiPatch('/issues/OPS-1', { summary: 'second' }).catch(() => undefined);
    await apiPost('/issues/OPS-2/comments', { body: 'third' }).catch(() => undefined);
    setOnline(true);
  }

  it('sends everything in the order it was made — two edits to one issue must not swap', async () => {
    scriptedFetch([]);
    await queueThree();

    const { calls } = scriptedFetch([{ body: envelope({}) }]);
    const report = await replayQueuedMutations();

    expect(report).toEqual({ sent: 3, failed: [] });
    expect(calls.map((call) => call.body)).toEqual([
      { summary: 'first' },
      { summary: 'second' },
      { body: 'third' },
    ]);
    expect(readQueue()).toHaveLength(0);
  });

  it('drops what the server refuses and names it, rather than retrying it forever', async () => {
    scriptedFetch([]);
    await queueThree();

    scriptedFetch([
      { body: envelope({}) },
      { status: 409, body: failure('conflict', 'Someone else changed this issue.') },
      { body: envelope({}) },
    ]);
    const report = await replayQueuedMutations();

    expect(report.sent).toBe(2);
    expect(report.failed).toEqual([
      { label: describeMutation('PATCH', '/issues/OPS-1'), message: 'Someone else changed this issue.' },
    ]);
    // Nothing is left behind to be replayed again on the next reconnect.
    expect(readQueue()).toHaveLength(0);
  });

  it('stops when the connection drops mid-drain and keeps the rest for next time', async () => {
    scriptedFetch([]);
    await queueThree();

    let sent = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        sent += 1;
        if (sent === 2) setOnline(false); // the connection goes as the second one lands
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => envelope({}),
          text: async () => '',
        } as unknown as Response;
      }),
    );

    const report = await replayQueuedMutations();

    expect(report.sent).toBe(2);
    expect(report.failed).toEqual([]);
    // The third is still there, still in order, waiting.
    const left = readQueue();
    expect(left).toHaveLength(1);
    expect(left[0]!.path).toBe('/issues/OPS-2/comments');
  });

  it('does not let a replay re-queue itself if the connection is gone before it is sent', async () => {
    scriptedFetch([]);
    setOnline(false);
    await apiPatch('/issues/OPS-1', { summary: 'first' }).catch(() => undefined);
    expect(readQueue()).toHaveLength(1);

    // Still offline: the drain refuses to start rather than appending a duplicate.
    const report = await replayQueuedMutations();
    expect(report).toEqual({ sent: 0, failed: [] });
    expect(readQueue()).toHaveLength(1);
  });
});

describe('what a queued write is called', () => {
  it('names the issue and the kind of change, because the banner has to be readable', () => {
    expect(describeMutation('POST', '/issues/OPS-4/transition')).toBe('transition of OPS-4');
    expect(describeMutation('POST', '/issues/OPS-4/comments')).toBe('comment on OPS-4');
    expect(describeMutation('POST', '/issues/OPS-4/rank')).toBe('move of OPS-4');
    expect(describeMutation('DELETE', '/issues/OPS-4')).toBe('deletion of OPS-4');
    expect(describeMutation('PATCH', '/issues/OPS-4')).toBe('change to OPS-4');
    expect(describeMutation('POST', '/issues')).toBe('new issue');
  });
});
