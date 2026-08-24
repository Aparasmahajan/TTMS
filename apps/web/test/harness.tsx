import { afterEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, type RenderOptions, type RenderResult } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import '@testing-library/jest-dom/vitest';

// Testing Library only registers its own cleanup when Vitest globals are on, and they
// are not. Without this, each render stacks on the last and queries find two of things.
afterEach(cleanup);

/**
 * Component-test harness.
 *
 * Screens read server state through TanStack Query, so almost everything needs a client.
 * Retries are off and there is a fresh client per render, so one test cannot see
 * another's cache and a rejected query fails immediately instead of after three attempts.
 */

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  });
}

export function renderWithProviders(
  ui: ReactElement,
  options: RenderOptions & { queryClient?: QueryClient } = {},
): RenderResult & { queryClient: QueryClient } {
  const queryClient = options.queryClient ?? createTestQueryClient();

  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }

  return { ...render(ui, { wrapper: Wrapper, ...options }), queryClient };
}
