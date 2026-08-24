// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';

const apiGetWithMeta = vi.fn();
vi.mock('@/lib/client/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/api')>('@/lib/client/api');
  return { ...actual, apiGetWithMeta: (path: string) => apiGetWithMeta(path) };
});

import { StorageBanner } from './StorageBanner';
import { renderWithProviders } from '@/test/harness';

/**
 * The two storage conditions a pilot actually meets (§10, "Storage"): someone has the workbook
 * open in desktop Excel, and someone has edited it underneath the server.
 *
 * Both are normal, both are temporary, and both must be visible — a product that silently
 * stops writing is worse than one that says it has stopped. The store behaviour underneath is
 * covered by `packages/core/src/__tests__/storage-resilience.test.ts`; this is the half the
 * person looking at the screen experiences.
 */

function statusOf(storage: unknown) {
  return Promise.resolve({ data: {}, meta: storage === null ? {} : { storage } });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('nothing wrong', () => {
  it('renders nothing at all, rather than a reassuring bar', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({ readOnly: false, reason: null, externalReloadAt: null, queue: { depth: 0 } }),
    );
    const { container } = renderWithProviders(<StorageBanner />);

    await waitFor(() => expect(apiGetWithMeta).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing while the status is unknown', () => {
    apiGetWithMeta.mockReturnValue(new Promise(() => undefined));
    const { container } = renderWithProviders(<StorageBanner />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('the workbook is locked', () => {
  it('says it is read-only, why, and that the change is held', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({
        readOnly: true,
        reason: 'The workbook is locked — it is probably open in Excel.',
        externalReloadAt: null,
        queue: { depth: 0 },
      }),
    );
    renderWithProviders(<StorageBanner />);

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('Read-only, retrying.');
    // The reason comes from the store, not from a guess made here.
    expect(banner).toHaveTextContent('probably open in Excel');
    // And the promise it makes is the one the write queue actually keeps.
    expect(banner).toHaveTextContent('held and will be written');
  });

  it('shows how much is waiting once anything is', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({ readOnly: true, reason: null, externalReloadAt: null, queue: { depth: 3 } }),
    );
    renderWithProviders(<StorageBanner />);

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('3 queued');
  });

  it('falls back to a plain explanation when the store gives no reason', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({ readOnly: true, reason: null, externalReloadAt: null, queue: { depth: 0 } }),
    );
    renderWithProviders(<StorageBanner />);

    expect(await screen.findByRole('status')).toHaveTextContent('locked by another application');
  });
});

describe('the workbook changed underneath us', () => {
  it('warns, and says what to do about a save that was in flight', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({
        readOnly: false,
        reason: null,
        externalReloadAt: new Date().toISOString(),
        queue: { depth: 0 },
      }),
    );
    renderWithProviders(<StorageBanner />);

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('changed outside this application');
    expect(banner).toHaveTextContent('check for a conflict banner');
  });

  it('stops warning about a reload nobody needs to know about any more', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({
        readOnly: false,
        reason: null,
        // Two minutes ago: the warning is about a save that might be in flight now.
        externalReloadAt: new Date(Date.now() - 120_000).toISOString(),
        queue: { depth: 0 },
      }),
    );
    const { container } = renderWithProviders(<StorageBanner />);

    await waitFor(() => expect(apiGetWithMeta).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the lock rather than the reload when both are true', async () => {
    apiGetWithMeta.mockReturnValue(
      statusOf({
        readOnly: true,
        reason: 'Locked.',
        externalReloadAt: new Date().toISOString(),
        queue: { depth: 1 },
      }),
    );
    renderWithProviders(<StorageBanner />);

    // Being unable to write is the more urgent of the two.
    expect(await screen.findByRole('status')).toHaveTextContent('Read-only, retrying.');
  });
});
