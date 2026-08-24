import { describe, expect, it } from 'vitest';
import {
  WorkbookCorruptError,
  WorkbookLockedError,
  type RawSheets,
  type StorageDriver,
  type StorageSnapshot,
} from '../workbook/driver.js';
import { emptySheets } from '../workbook/local-xlsx-driver.js';
import { MemoryDriver } from '../workbook/memory-driver.js';
import { WorkbookStore } from '../workbook/store.js';

/**
 * The two failures that take the whole product down, from §10 (pending §3.10).
 *
 * Both are policy decisions living in `store.ts`, and both were written and then never
 * exercised: a corrupt or truncated workbook has to refuse to start rather than serve half
 * a database, and a workbook locked by desktop Excel has to keep accepting writes, say so
 * on screen, and land them when the lock goes — not lose them and not spin forever.
 *
 * A driver double is the right level here. What is under test is what the *store* does
 * when the file layer fails, and a real corrupt `.xlsx` would only prove that `xlsx`
 * throws.
 */

/** A driver whose failures are scripted, standing in for a file that is having a bad day. */
class ScriptedDriver implements StorageDriver {
  readonly kind = 'memory' as const;
  private sheets: RawSheets = emptySheets();
  private version = 0;

  /** How many more readAll calls should report a corrupt file. */
  corruptReads = 0;
  /** How many more writeAll calls should report the file as locked. */
  lockedWrites = 0;
  /** What restoreLatestBackup answers; null means there is no readable backup. */
  backupName: string | null = 'pre-seed-2026-08-17.xlsx';
  restoreCalls = 0;
  writeCalls = 0;

  /**
   * Optional on the interface, and assigned per instance rather than declared on the
   * prototype — the store decides what to do by asking whether the driver *has* it, and a
   * prototype method cannot be taken away from one instance.
   */
  restoreLatestBackup?: () => Promise<string | null>;

  constructor(canRestore = true) {
    if (canRestore) {
      this.restoreLatestBackup = async () => {
        this.restoreCalls += 1;
        return this.backupName;
      };
    }
  }

  async readAll(): Promise<StorageSnapshot> {
    if (this.corruptReads > 0) {
      this.corruptReads -= 1;
      throw new WorkbookCorruptError('End of central directory record not found');
    }
    return { sheets: structuredClone(this.sheets), version: String(this.version) };
  }

  async writeAll(sheets: RawSheets): Promise<StorageSnapshot> {
    if (this.lockedWrites > 0) {
      this.lockedWrites -= 1;
      throw new WorkbookLockedError('ttms.xlsx is open in Excel');
    }
    this.writeCalls += 1;
    this.sheets = structuredClone(sheets);
    this.version += 1;
    return { sheets: this.sheets, version: String(this.version) };
  }

  async currentVersion(): Promise<string> {
    return String(this.version);
  }

  async isLocked(): Promise<boolean> {
    return this.lockedWrites > 0;
  }

}

function storeFor(driver: StorageDriver): WorkbookStore {
  return new WorkbookStore({ driver, watchExternalChanges: false });
}

describe('a corrupt or truncated workbook', () => {
  it('restores the newest good backup and carries on', async () => {
    const driver = new ScriptedDriver();
    driver.corruptReads = 1; // the first read fails; the restored file reads fine

    const store = storeFor(driver);
    await store.boot();

    expect(driver.restoreCalls).toBe(1);
    expect(store.status().readOnly).toBe(false);
    await store.shutdown();
  });

  it('refuses to start when there is no readable backup, rather than serving half a database', async () => {
    const driver = new ScriptedDriver();
    driver.corruptReads = 1;
    driver.backupName = null;

    const failure = await storeFor(driver).boot().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkbookCorruptError);
    expect((failure as Error).message).toMatch(/refusing to start/i);
    // And it says what the underlying problem was, rather than only that it gave up.
    expect((failure as WorkbookCorruptError).cause).toBeInstanceOf(WorkbookCorruptError);
  });

  it('does not swallow the corruption when the driver cannot restore anything', async () => {
    const driver = new ScriptedDriver(false);
    driver.corruptReads = 1;

    // A driver with no backup facility — the Graph driver, for one — must surface the
    // original error rather than a message about a restore that was never attempted.
    await expect(storeFor(driver).boot()).rejects.toThrow(/central directory/i);
  });

  it('gives up if the restored backup is corrupt too', async () => {
    const driver = new ScriptedDriver();
    driver.corruptReads = 2; // the file and the backup

    await expect(storeFor(driver).boot()).rejects.toThrow(WorkbookCorruptError);
    expect(driver.restoreCalls).toBe(1);
  });
});

describe('a workbook locked by desktop Excel', () => {
  it('reports itself read-only while the lock lasts and writable again once it goes', async () => {
    const driver = new ScriptedDriver();
    const store = storeFor(driver);
    await store.boot();

    // Two failed attempts, then the lock goes. The retry is exponential from 250ms, so
    // this takes under a second.
    driver.lockedWrites = 2;

    const write = store.mutate('test.write', (tx) => {
      tx.insert('Tenants', {
        name: 'Acme',
        slug: 'acme',
        plan: 'pilot',
        logo_url: '',
        default_role_id: '',
        status: 'active',
      });
      return 'done';
    });

    // While it is retrying, the banner has something true to say.
    await waitFor(() => store.status().readOnly);
    expect(store.status().reason).toMatch(/open in Excel/i);

    await expect(write).resolves.toBe('done');

    // And the change is not lost: it landed once the file was free, and the banner cleared.
    expect(store.status().readOnly).toBe(false);
    expect(store.status().reason).toBeNull();
    expect(driver.writeCalls).toBeGreaterThan(0);
    await store.shutdown();
  });

  it('holds the change in memory meanwhile, so a read still sees it', async () => {
    const driver = new ScriptedDriver();
    const store = storeFor(driver);
    await store.boot();

    driver.lockedWrites = 2;
    const write = store.mutate('test.write', (tx) => {
      tx.insert('Tenants', {
        name: 'Held',
        slug: 'held',
        plan: 'pilot',
        logo_url: '',
        default_role_id: '',
        status: 'active',
      });
      return true;
    });

    await waitFor(() => store.status().readOnly);
    // The cache is authoritative for the process, so the row is readable before the file
    // has it. "Queued, not lost" is the promise the banner makes.
    expect(store.table('Tenants').rows.some((row) => row.slug === 'held')).toBe(true);

    await write;
    await store.shutdown();
  });
});

describe('the ordinary path, for contrast', () => {
  it('is never read-only when nothing is wrong', async () => {
    const store = storeFor(new MemoryDriver());
    await store.boot();
    expect(store.status()).toMatchObject({ readOnly: false, reason: null });
    await store.shutdown();
  });
});

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('condition never became true');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
