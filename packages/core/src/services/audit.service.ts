import type { AuditEntry } from '@ttms/shared';
import type { AuditFilter, Page, RepoTx, Repositories } from '../repos/types.js';

/**
 * Every mutation writes an audit row with the field-level before and after. The issue
 * activity feed and the admin audit screen both read from here — there is no second
 * history to keep in sync.
 */

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

function display(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Field-level diff of two records, limited to the fields worth recording. */
export function diffFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  fields: readonly string[],
): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of fields) {
    if (!(field in after)) continue;
    const from = before[field];
    const to = after[field];
    if (display(from) === display(to)) continue;
    changes.push({ field, from, to });
  }
  return changes;
}

export class AuditService {
  constructor(private readonly repos: Repositories) {}

  async record(
    tenantId: string,
    tx: RepoTx,
    input: {
      actorId: string | null;
      entity: string;
      entityId: string;
      action: string;
      changes?: FieldChange[];
    },
  ): Promise<void> {
    const changes = input.changes ?? [];
    if (changes.length === 0) {
      await this.repos.audit.append(tenantId, tx, {
        actor_id: input.actorId,
        entity: input.entity,
        entity_id: input.entityId,
        action: input.action,
        field: '',
        old_value: '',
        new_value: '',
        at: tx.now,
      });
      return;
    }
    for (const change of changes) {
      await this.repos.audit.append(tenantId, tx, {
        actor_id: input.actorId,
        entity: input.entity,
        entity_id: input.entityId,
        action: input.action,
        field: change.field,
        old_value: display(change.from),
        new_value: display(change.to),
        at: tx.now,
      });
    }
  }

  query(tenantId: string, filter: AuditFilter, cursor: string | null, limit: number): Promise<Page<AuditEntry>> {
    return this.repos.audit.query(tenantId, filter, cursor, limit);
  }

  listForIssue(tenantId: string, issueId: string): Promise<AuditEntry[]> {
    return this.repos.audit.listForEntity(tenantId, 'issue', issueId);
  }

  /** CSV export for the admin audit screen. */
  static toCsv(entries: readonly AuditEntry[], userNames: ReadonlyMap<string, string>): string {
    const header = ['at', 'actor', 'entity', 'entity_id', 'action', 'field', 'old_value', 'new_value'];
    const escape = (value: string): string =>
      /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
    const lines = [header.join(',')];
    for (const entry of entries) {
      lines.push(
        [
          entry.at,
          entry.actor_id ? (userNames.get(entry.actor_id) ?? entry.actor_id) : 'system',
          entry.entity,
          entry.entity_id,
          entry.action,
          entry.field,
          entry.old_value,
          entry.new_value,
        ]
          .map((v) => escape(String(v ?? '')))
          .join(','),
      );
    }
    return lines.join('\n');
  }
}
