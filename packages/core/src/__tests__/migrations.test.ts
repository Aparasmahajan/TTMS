import { describe, expect, it } from 'vitest';
import { emptySheets } from '../workbook/local-xlsx-driver.js';
import { MemoryDriver } from '../workbook/memory-driver.js';
import { MIGRATIONS, readSchemaVersion } from '../workbook/migrations.js';
import { SCHEMA_VERSION } from '../workbook/schema.js';
import { WorkbookStore } from '../workbook/store.js';
import type { RawSheets } from '../workbook/driver.js';

/**
 * Boot migrations (§5.7). The rules under test: they run in version order, they run on
 * boot before anything else touches the data, a workbook written by a newer build is
 * refused rather than downgraded, and a second boot is a no-op.
 */

function sheetsAtVersion(version: number, extra: Partial<RawSheets> = {}): RawSheets {
  return {
    ...emptySheets(),
    _Meta: [{ id: 'schema_version', key: 'schema_version', value: String(version) }],
    ...extra,
  };
}

async function boot(sheets: RawSheets) {
  const driver = new MemoryDriver(sheets);
  const store = new WorkbookStore({ driver, watchExternalChanges: false });
  await store.boot();
  return { driver, store };
}

describe('the migration list itself', () => {
  it('is ordered, gapless and ends at the version this build claims', () => {
    const versions = MIGRATIONS.map((migration) => migration.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions[versions.length - 1]).toBe(SCHEMA_VERSION);
    expect(versions[0]).toBe(1);
  });
});

describe('running them', () => {
  it('brings an empty workbook up to the current version and records the history', async () => {
    const { store } = await boot(emptySheets());

    expect(readSchemaVersion(store.cache)).toBe(SCHEMA_VERSION);
    const history = store.table('_Meta').rows.find((row) => row.key === 'migration_history');
    expect(String(history?.value)).toContain(`${SCHEMA_VERSION}:`);
    await store.shutdown();
  });

  it('applies only the migrations above the version on the file', async () => {
    // At version 2, only migration 3 has any work left to do.
    const { store } = await boot(sheetsAtVersion(2));
    const history = String(store.table('_Meta').rows.find((row) => row.key === 'migration_history')?.value ?? '');

    expect(history).toContain('3:saved-filters-starred-by');
    expect(history).not.toContain('2:issues-alias-keys');
    expect(readSchemaVersion(store.cache)).toBe(SCHEMA_VERSION);
    await store.shutdown();
  });

  it('backfills the columns its migrations exist for', async () => {
    const sheets = sheetsAtVersion(1, {
      // A row written by the older build: no alias_keys column at all.
      Issues: [
        {
          id: 'issue-1',
          tenant_id: 'tenant-1',
          project_id: 'project-1',
          key: 'OLD-1',
          type_id: 'type-1',
          summary: 'Written before alias keys existed',
          status_id: 'status-1',
          priority: 'medium',
          reporter_id: 'user-1',
          rank: 'm',
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const { store } = await boot(sheets);
    const issue = store.table('Issues').rows[0]!;
    expect(issue.alias_keys).toEqual([]);
    expect(issue.summary).toBe('Written before alias keys existed');
    await store.shutdown();
  });

  it('persists the new version, so a second boot applies nothing', async () => {
    const first = await boot(emptySheets());
    await first.store.shutdown();
    const writesAfterMigration = first.driver.writeCount;

    const second = new WorkbookStore({ driver: first.driver, watchExternalChanges: false });
    await second.boot();
    const history = String(second.table('_Meta').rows.find((row) => row.key === 'migration_history')?.value ?? '');

    // One entry per migration, not two: the second boot had nothing to do.
    expect(history.split('|')).toHaveLength(MIGRATIONS.length);
    expect(first.driver.writeCount).toBe(writesAfterMigration);
    await second.shutdown();
  });

  it('refuses to start on a workbook written by a newer build', async () => {
    const driver = new MemoryDriver(sheetsAtVersion(SCHEMA_VERSION + 1));
    const store = new WorkbookStore({ driver, watchExternalChanges: false });

    await expect(store.boot()).rejects.toThrow(/newer than this build understands/);
    // And it left the file exactly as it found it.
    expect(driver.writeCount).toBe(0);
    expect(driver.snapshot()._Meta?.[0]?.value).toBe(String(SCHEMA_VERSION + 1));
  });
});
