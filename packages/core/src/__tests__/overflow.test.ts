import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CellTooLargeError, MAX_CELL_LENGTH, isOverflowMarker, overflowChunkCount } from '../workbook/codec.js';
import { LocalXlsxDriver } from '../workbook/local-xlsx-driver.js';
import { MemoryDriver } from '../workbook/memory-driver.js';
import { WorkbookStore } from '../workbook/store.js';
import type { RawRow } from '../workbook/driver.js';

/**
 * Overflow chunking (§5.5).
 *
 * Excel stops at 32,767 characters in a cell, and the product has to hold a description
 * longer than that. These tests are written against the file the driver actually
 * receives, not against the cache, because the whole question is what ends up in the
 * spreadsheet: no cell over the ceiling, and the value back intact on the next boot.
 */

const TENANT = '11111111-1111-4111-8111-111111111111';

function issueRow(over: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    tenant_id: TENANT,
    project_id: '33333333-3333-4333-8333-333333333333',
    key: 'BIG-1',
    type_id: '44444444-4444-4444-8444-444444444444',
    summary: 'A very long description',
    description: '',
    status_id: '55555555-5555-4555-8555-555555555555',
    priority: 'medium',
    reporter_id: '66666666-6666-4666-8666-666666666666',
    labels: [],
    components: [],
    watchers: [],
    alias_keys: [],
    rank: 'm',
    created_at: '2026-08-15T00:00:00.000Z',
    updated_at: '2026-08-15T00:00:00.000Z',
    ...over,
  };
}

async function freshStore(): Promise<{ driver: MemoryDriver; store: WorkbookStore }> {
  const driver = new MemoryDriver();
  const store = new WorkbookStore({ driver, watchExternalChanges: false });
  await store.boot();
  return { driver, store };
}

/** Reboots a second store on the same driver — the real "does it come back" test. */
async function reboot(driver: MemoryDriver): Promise<WorkbookStore> {
  const store = new WorkbookStore({ driver, watchExternalChanges: false });
  await store.boot();
  return store;
}

function overflowRows(driver: MemoryDriver): RawRow[] {
  return driver.snapshot().Overflow ?? [];
}

describe('a value too long for a cell', () => {
  it('round-trips through the file intact', async () => {
    const description = 'x'.repeat(MAX_CELL_LENGTH * 2 + 500);
    const { driver, store } = await freshStore();

    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description })));
    await store.shutdown();

    const reopened = await reboot(driver);
    expect(reopened.table('Issues').rows[0]!.description).toBe(description);
    await reopened.shutdown();
  });

  it('leaves a marker in the cell and the text in the Overflow sheet', async () => {
    const description = 'y'.repeat(MAX_CELL_LENGTH * 3);
    const { driver, store } = await freshStore();

    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description })));
    await store.shutdown();

    const sheets = driver.snapshot();
    const cell = sheets.Issues![0]!.description;
    expect(isOverflowMarker(cell)).toBe(true);
    expect(overflowChunkCount(cell)).toBe(overflowRows(driver).length);

    // The point of the exercise: nothing Excel cannot hold.
    for (const sheet of Object.values(sheets)) {
      for (const row of sheet) {
        for (const value of Object.values(row)) {
          expect(String(value ?? '').length).toBeLessThanOrEqual(MAX_CELL_LENGTH);
        }
      }
    }
  });

  it('chunks a long JSON column too, not just prose', async () => {
    // Labels are stored as JSON in one cell, so a big enough list overflows as well.
    const labels = Array.from({ length: 4000 }, (_, index) => `label-${index}-${'z'.repeat(10)}`);
    const { driver, store } = await freshStore();

    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ labels })));
    await store.shutdown();

    expect(isOverflowMarker(driver.snapshot().Issues![0]!.labels)).toBe(true);

    const reopened = await reboot(driver);
    expect(reopened.table('Issues').rows[0]!.labels).toEqual(labels);
    await reopened.shutdown();
  });

  it('survives a formula leader and a quote across the chunk boundaries', async () => {
    // The split happens after escaping, so the escape must not be lost or double-applied.
    const description = `=SUM(A1:A9)${'q'.repeat(MAX_CELL_LENGTH * 2)}`;
    const { driver, store } = await freshStore();

    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description })));
    await store.shutdown();

    const reopened = await reboot(driver);
    expect(reopened.table('Issues').rows[0]!.description).toBe(description);
    await reopened.shutdown();
  });

  it('keeps two long fields on one row apart', async () => {
    const description = 'd'.repeat(MAX_CELL_LENGTH + 100);
    const summary = 's'.repeat(MAX_CELL_LENGTH + 100);
    const { driver, store } = await freshStore();

    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description, summary })));
    await store.shutdown();

    const reopened = await reboot(driver);
    const issue = reopened.table('Issues').rows[0]!;
    expect(issue.description).toBe(description);
    expect(issue.summary).toBe(summary);
    await reopened.shutdown();
  });
});

describe('the Overflow sheet is derived, not maintained', () => {
  it('drops the chunks when the value shrinks again', async () => {
    const { driver, store } = await freshStore();
    const row = await store.mutate('insert', (tx) =>
      tx.insert('Issues', issueRow({ description: 'x'.repeat(MAX_CELL_LENGTH * 2) })),
    );
    expect(overflowRows(driver).length).toBeGreaterThan(0);

    await store.mutate('shrink', (tx) => tx.update('Issues', row.id, { description: 'short again' }));
    await store.shutdown();

    expect(overflowRows(driver)).toHaveLength(0);
    expect(driver.snapshot().Issues![0]!.description).toBe('short again');
  });

  it('drops the chunks when the row is deleted, leaving no orphans', async () => {
    const { driver, store } = await freshStore();
    const row = await store.mutate('insert', (tx) =>
      tx.insert('Issues', issueRow({ description: 'x'.repeat(MAX_CELL_LENGTH * 2) })),
    );
    expect(overflowRows(driver).length).toBeGreaterThan(0);

    await store.mutate('delete', (tx) => tx.remove('Issues', row.id));
    await store.shutdown();

    expect(overflowRows(driver)).toHaveLength(0);
  });

  it('writes chunk rows that carry the tenant, entity and field they belong to', async () => {
    const { driver, store } = await freshStore();
    await store.mutate('insert', (tx) =>
      tx.insert('Issues', issueRow({ description: 'x'.repeat(MAX_CELL_LENGTH * 2) })),
    );
    await store.shutdown();

    const chunks = overflowRows(driver);
    expect(chunks.length).toBe(3);
    for (const [index, chunk] of chunks.entries()) {
      expect(chunk.tenant_id).toBe(TENANT);
      expect(chunk.entity).toBe('Issues');
      expect(chunk.entity_id).toBe('22222222-2222-4222-8222-222222222222');
      expect(chunk.field).toBe('description');
      expect(String(chunk.chunk_index)).toBe(String(index));
    }
  });
});

describe('when the file has been damaged', () => {
  it('reassembles what is left rather than refusing to boot', async () => {
    const { driver, store } = await freshStore();
    await store.mutate('insert', (tx) =>
      tx.insert('Issues', issueRow({ description: 'x'.repeat(MAX_CELL_LENGTH * 2) })),
    );
    await store.shutdown();

    // Someone deleted a row from the Overflow sheet in Excel.
    const damaged = driver.snapshot();
    damaged.Overflow = damaged.Overflow!.slice(0, 1);
    await driver.writeAll(damaged);

    const reopened = await reboot(driver);
    const description = String(reopened.table('Issues').rows[0]!.description);
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThan(MAX_CELL_LENGTH * 2);
    await reopened.shutdown();
  });

  it('sorts chunks by chunk_index, not by row order', async () => {
    const { driver, store } = await freshStore();
    const description = `${'a'.repeat(MAX_CELL_LENGTH)}${'b'.repeat(MAX_CELL_LENGTH)}${'c'.repeat(100)}`;
    await store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description })));
    await store.shutdown();

    const shuffled = driver.snapshot();
    shuffled.Overflow = [...shuffled.Overflow!].reverse();
    await driver.writeAll(shuffled);

    const reopened = await reboot(driver);
    expect(reopened.table('Issues').rows[0]!.description).toBe(description);
    await reopened.shutdown();
  });
});

describe('through a real .xlsx file', () => {
  /**
   * Everything above runs on the memory driver. This one writes an actual spreadsheet
   * and reads it back, because the feature rests on two things only the real writer can
   * confirm: that a 32,000-character cell survives the format, and that the control
   * bytes in the marker are not stripped or mangled on the way through.
   */
  it('keeps a long description, a formula leader and a long JSON column', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ttms-overflow-'));
    const options = { filePath: path.join(dir, 'ttms.xlsx'), backupDir: path.join(dir, 'backups'), maxBackups: 3 };

    const description = `=formula${'A'.repeat(MAX_CELL_LENGTH)}B${'C'.repeat(MAX_CELL_LENGTH)}tail`;
    const labels = Array.from({ length: 3000 }, (_, index) => `label-${index}`);

    const first = new WorkbookStore({ driver: new LocalXlsxDriver(options), watchExternalChanges: false });
    await first.boot();
    const row = await first.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description, labels })));
    await first.shutdown();

    // A second store, opening the file cold.
    const second = new WorkbookStore({ driver: new LocalXlsxDriver(options), watchExternalChanges: false });
    await second.boot();
    const reloaded = second.table('Issues').byId.get(row.id)!;

    expect(reloaded.description).toBe(description);
    expect(reloaded.labels).toEqual(labels);
    expect(second.table('Overflow').rows.length).toBeGreaterThan(0);
    await second.shutdown();

    await rm(dir, { recursive: true, force: true });
  });
});

describe('the remaining ceiling', () => {
  it('refuses a value past the chunk limit rather than writing an unusable file', async () => {
    const { store } = await freshStore();
    // MAX_OVERFLOW_CHUNKS is 64; this is comfortably past it.
    const description = 'x'.repeat(MAX_CELL_LENGTH * 70);

    await expect(
      store.mutate('insert', (tx) => tx.insert('Issues', issueRow({ description }))),
    ).rejects.toThrow(CellTooLargeError);
  });
});
