import { IssueQuerySchema, type IssueQuery, type SavedFilter } from '@ttms/shared';
import { forbidden, notFound, validationFailed } from '../errors.js';
import type { Repositories } from '../repos/types.js';
import type { AccessService, Actor } from './access.service.js';

export class FilterService {
  constructor(
    private readonly repos: Repositories,
    private readonly access: AccessService,
  ) {}

  list(actor: Actor): Promise<SavedFilter[]> {
    return this.repos.savedFilters.listVisibleTo(actor.tenantId, actor.userId);
  }

  async create(
    actor: Actor,
    input: { name: string; project_id: string | null; query: IssueQuery; columns: string[]; shared: boolean },
  ): Promise<SavedFilter> {
    await this.access.require(actor, input.project_id, 'filter.save');
    if (input.shared) await this.access.require(actor, input.project_id, 'filter.share');

    const parsed = IssueQuerySchema.safeParse(input.query);
    if (!parsed.success) throw validationFailed('That query is not valid', parsed.error.flatten());

    return this.repos.transaction('filter.create', (tx) =>
      this.repos.savedFilters.create(actor.tenantId, tx, {
        owner_id: actor.userId,
        project_id: input.project_id,
        name: input.name,
        query: parsed.data,
        columns: input.columns,
        shared: input.shared,
        starred_by: [],
      }),
    );
  }

  async update(actor: Actor, filterId: string, patch: Partial<SavedFilter>): Promise<SavedFilter> {
    const filter = await this.mine(actor, filterId);
    if (patch.shared && !filter.shared) {
      await this.access.require(actor, filter.project_id, 'filter.share');
    }
    return this.repos.transaction('filter.update', (tx) =>
      this.repos.savedFilters.update(actor.tenantId, tx, filterId, patch),
    );
  }

  async star(actor: Actor, filterId: string, starred: boolean): Promise<SavedFilter> {
    const filter = await this.repos.savedFilters.findById(actor.tenantId, filterId);
    if (!filter) throw notFound('Filter not found');
    if (!filter.shared && filter.owner_id !== actor.userId) throw notFound('Filter not found');

    const starredBy = new Set(filter.starred_by);
    if (starred) starredBy.add(actor.userId);
    else starredBy.delete(actor.userId);

    return this.repos.transaction('filter.star', (tx) =>
      this.repos.savedFilters.update(actor.tenantId, tx, filterId, { starred_by: [...starredBy] }),
    );
  }

  async delete(actor: Actor, filterId: string): Promise<void> {
    await this.mine(actor, filterId);
    await this.repos.transaction('filter.delete', (tx) =>
      this.repos.savedFilters.delete(actor.tenantId, tx, filterId),
    );
  }

  private async mine(actor: Actor, filterId: string): Promise<SavedFilter> {
    const filter = await this.repos.savedFilters.findById(actor.tenantId, filterId);
    if (!filter) throw notFound('Filter not found');
    if (filter.owner_id !== actor.userId) {
      throw forbidden('Only the owner of a filter can change it. Duplicate it to make your own version.');
    }
    return filter;
  }
}
