'use client';

import { useQuery } from '@tanstack/react-query';
import type { Project } from '@ttms/shared';
import { apiGet } from './api';

/**
 * Screens are addressed by project key (/projects/OPS/board) because that is what people
 * paste to each other; the API is addressed by id. This resolves one to the other.
 *
 * Keys are unique per tenant only, so this lookup is always tenant-scoped by the token.
 */
export function useProjectByKey(projectKey: string) {
  return useQuery({
    queryKey: ['projects', 'by-key', projectKey],
    queryFn: async ({ signal }) => {
      const projects = await apiGet<Project[]>('/projects?includeArchived=true', signal);
      return projects.find((project) => project.key.toUpperCase() === projectKey.toUpperCase()) ?? null;
    },
    staleTime: 60_000,
  });
}
