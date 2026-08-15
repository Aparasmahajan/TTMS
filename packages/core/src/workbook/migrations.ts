import type { WorkbookCache } from './cache.js';
import type { Tx } from './store.js';
import { SCHEMA_VERSION } from './schema.js';

/**
 * _Meta.schema_version drives an ordered list of migrations that add columns or sheets
 * and backfill defaults. They run on boot, after a backup, and a failure refuses the boot.
 *
 * Columns themselves are added by the schema definition — a row decoded from an older
 * file simply gets the column default. A migration exists for anything that needs a
 * backfill or a data reshape.
 */

export interface Migration {
  version: number;
  name: string;
  up: (tx: Tx, cache: WorkbookCache) => void;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial',
    up: () => {
      // The empty workbook is already at version 1; nothing to backfill.
    },
  },
  {
    version: 2,
    name: 'issues-alias-keys',
    up: (tx) => {
      // Issues moved between projects keep their old key so existing links resolve.
      for (const issue of tx.table('Issues').rows) {
        if (!Array.isArray(issue.alias_keys)) {
          tx.update('Issues', issue.id, { alias_keys: [] });
        }
      }
    },
  },
  {
    version: 3,
    name: 'saved-filters-starred-by',
    up: (tx) => {
      for (const filter of tx.table('SavedFilters').rows) {
        if (!Array.isArray(filter.starred_by)) {
          tx.update('SavedFilters', filter.id, { starred_by: [] });
        }
      }
    },
  },
];

export function readSchemaVersion(cache: WorkbookCache): number {
  const row = cache.table('_Meta').rows.find((r) => r.key === 'schema_version');
  if (!row) return 0;
  const value = Number(row.value);
  return Number.isFinite(value) ? value : 0;
}

/** Returns the names of the migrations that were applied. */
export function runMigrations(tx: Tx, cache: WorkbookCache): string[] {
  const current = readSchemaVersion(cache);
  if (current > SCHEMA_VERSION) {
    throw new Error(
      `Workbook schema version ${current} is newer than this build understands (${SCHEMA_VERSION}). Refusing to start.`,
    );
  }

  const applied: string[] = [];
  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    migration.up(tx, cache);
    applied.push(`${migration.version}:${migration.name}`);
    appendHistory(tx, migration);
  }

  if (applied.length > 0 || current === 0) {
    setMeta(tx, 'schema_version', String(SCHEMA_VERSION));
  }
  return applied;
}

function setMeta(tx: Tx, key: string, value: string): void {
  const table = tx.table('_Meta');
  const existing = table.rows.find((r) => r.key === key);
  if (existing) tx.update('_Meta', existing.id, { value });
  else tx.insert('_Meta', { id: key, key, value });
}

function appendHistory(tx: Tx, migration: Migration): void {
  const table = tx.table('_Meta');
  const key = 'migration_history';
  const existing = table.rows.find((r) => r.key === key);
  const entry = `${new Date().toISOString()} ${migration.version}:${migration.name}`;
  if (existing) {
    const history = String(existing.value ?? '');
    tx.update('_Meta', existing.id, { value: history ? `${history}|${entry}` : entry });
  } else {
    tx.insert('_Meta', { id: key, key, value: entry });
  }
}
