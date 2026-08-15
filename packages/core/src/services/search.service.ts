import { applyQuery, type IssueQuery, type IssueView } from '@ttms/shared';
import type { Repositories } from '../repos/types.js';
import type { Actor } from './access.service.js';
import type { IssueService } from './issue.service.js';

/**
 * Search and querying.
 *
 * Phase one implements global search as a prefix + substring scan over the in-memory
 * cache. That is honest for a pilot and dishonest at scale: at the database migration
 * this becomes a real index (the Postgres DDL already carries the GIN full-text index
 * that replaces it).
 */
export class SearchService {
  constructor(
    private readonly repos: Repositories,
    private readonly issues: IssueService,
  ) {}

  /** Runs a parsed query over everything the actor may see, with cursor pagination. */
  async query(
    actor: Actor,
    query: IssueQuery,
    options: { cursor?: string | null; limit?: number } = {},
  ): Promise<{ items: IssueView[]; nextCursor: string | null; total: number }> {
    const limit = options.limit ?? 50;
    const offset = decodeOffset(options.cursor);

    const visible = await this.issues.listVisible(actor);
    const sprintNames = new Map<string, string>();
    for (const projectId of new Set(visible.map((i) => i.project_id))) {
      for (const sprint of await this.repos.sprints.listForProject(actor.tenantId, projectId)) {
        sprintNames.set(sprint.id, sprint.name);
      }
    }

    const matched = applyQuery(visible, query, {
      currentUserId: actor.userId,
      sprintNames,
    });

    const page = matched.slice(offset, offset + limit);
    return {
      items: page,
      nextCursor: offset + limit < matched.length ? encodeOffset(offset + limit) : null,
      total: matched.length,
    };
  }

  /** Type-ahead over issue key, summary and description, scoped to the tenant. */
  async typeahead(actor: Actor, term: string, limit = 12) {
    const needle = term.trim().toLowerCase();
    if (needle.length === 0) return { issues: [], projects: [], people: [] };

    const [visible, projects, users] = await Promise.all([
      this.issues.listVisible(actor),
      this.repos.projects.list(actor.tenantId),
      this.repos.users.list(actor.tenantId),
    ]);

    // An exact key match always wins, then prefix matches, then substrings.
    const scored = visible
      .map((issue) => ({ issue, score: scoreIssue(issue, needle) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.issue.key.localeCompare(b.issue.key))
      .slice(0, limit)
      .map((entry) => entry.issue);

    return {
      issues: scored,
      projects: projects
        .filter((p) => p.key.toLowerCase().includes(needle) || p.name.toLowerCase().includes(needle))
        .slice(0, 5),
      people: users
        .filter(
          (u) =>
            u.status !== 'deactivated' &&
            (u.display_name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle)),
        )
        .slice(0, 5),
    };
  }
}

function scoreIssue(issue: IssueView, needle: string): number {
  const key = issue.key.toLowerCase();
  if (key === needle) return 100;
  if (key.startsWith(needle)) return 80;
  const summary = issue.summary.toLowerCase();
  if (summary.startsWith(needle)) return 60;
  if (summary.includes(needle)) return 40;
  if (issue.description.toLowerCase().includes(needle)) return 20;
  if (issue.alias_keys.some((alias) => alias.toLowerCase() === needle)) return 90;
  return 0;
}

function encodeOffset(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

function decodeOffset(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const value = Number(Buffer.from(cursor, 'base64url').toString('utf8').replace(/^o:/, ''));
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}
