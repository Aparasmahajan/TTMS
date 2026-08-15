import { randomUUID } from 'node:crypto';
import { logger } from '../logger.js';
import { WorkbookCache, assertRowStorable, type Row, type Table } from './cache.js';
import {
  WorkbookCorruptError,
  WorkbookLockedError,
  type RawSheets,
  type StorageDriver,
} from './driver.js';
import { SerialQueue, type QueueStats } from './queue.js';
import { runMigrations } from './migrations.js';
import { SCHEMA_VERSION } from './schema.js';

export const FLUSH_DEBOUNCE_MS = 300;
const FLUSH_ACK_TIMEOUT_MS = 15_000;
const LOCK_RETRY_BASE_MS = 250;
const LOCK_RETRY_MAX_MS = 10_000;
const EXTERNAL_CHECK_INTERVAL_MS = 5_000;

export class StorageReadOnlyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageReadOnlyError';
  }
}

export interface StorageStatus {
  readOnly: boolean;
  reason: string | null;
  pendingFlush: boolean;
  lastFlushAt: string | null;
  externalReloadAt: string | null;
  queue: QueueStats;
}

/**
 * A transaction handle. Every change is journalled so a validation failure part-way
 * through a job leaves memory exactly as it was.
 */
export interface Tx {
  table(name: string): Table;
  insert(name: string, row: Record<string, unknown>): Row;
  update(name: string, id: string, patch: Record<string, unknown>): Row;
  remove(name: string, id: string): Row | undefined;
  readonly now: string;
}

type JournalEntry =
  | { kind: 'insert'; table: string; id: string }
  | { kind: 'update'; table: string; id: string; previous: Record<string, unknown> }
  | { kind: 'remove'; table: string; row: Row; index: number };

export interface WorkbookStoreOptions {
  driver: StorageDriver;
  /** Disable the background external-edit poll (tests, scripts). */
  watchExternalChanges?: boolean;
  onExternalReload?: () => void;
}

export class WorkbookStore {
  readonly cache = new WorkbookCache();
  private readonly driver: StorageDriver;
  private readonly queue = new SerialQueue();

  private dirty = false;
  private pendingFlush: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: unknown) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private flushInFlight: Promise<void> | null = null;

  private expectedVersion = 'absent';
  private readOnlyReason: string | null = null;
  private lastFlushAt: string | null = null;
  private externalReloadAt: string | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private booted = false;

  constructor(private readonly options: WorkbookStoreOptions) {
    this.driver = options.driver;
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  async boot(): Promise<void> {
    if (this.booted) return;
    await this.loadFromDisk({ allowRestore: true });

    const migrated = await this.queue.add('migrate', async () => {
      const tx = this.beginTx();
      try {
        const applied = runMigrations(tx, this.cache);
        tx.commit();
        return applied;
      } catch (error) {
        tx.rollback();
        // A failed migration must never leave a half-migrated workbook running.
        throw new Error(
          `Migration failed; refusing to start. The workbook is unchanged on disk. Cause: ${String(error)}`,
        );
      }
    });

    if (migrated.length > 0) {
      logger.info({ migrations: migrated, schemaVersion: SCHEMA_VERSION }, 'Applied workbook migrations');
      this.dirty = true;
      await this.flushNow();
    }

    if (this.options.watchExternalChanges !== false) this.startWatching();
    this.booted = true;
    logger.info({ rows: this.cache.stats(), driver: this.driver.kind }, 'Workbook loaded');
  }

  private async loadFromDisk(options: { allowRestore: boolean }): Promise<void> {
    try {
      const snapshot = await this.driver.readAll();
      this.cache.load(snapshot.sheets, snapshot.version);
      this.expectedVersion = snapshot.version;
    } catch (error) {
      if (error instanceof WorkbookCorruptError && options.allowRestore && this.driver.restoreLatestBackup) {
        logger.error({ error }, 'Workbook is corrupt or truncated — attempting to restore a backup');
        const backup = await this.driver.restoreLatestBackup();
        if (!backup) {
          throw new WorkbookCorruptError(
            'Workbook is corrupt and no readable backup exists. Refusing to start.',
            error,
          );
        }
        const snapshot = await this.driver.readAll();
        this.cache.load(snapshot.sheets, snapshot.version);
        this.expectedVersion = snapshot.version;
        return;
      }
      throw error;
    }
  }

  async shutdown(): Promise<void> {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    await this.queue.idle();
    if (this.pendingFlush || this.dirty) await this.flushNow();
    this.booted = false;
  }

  // -------------------------------------------------------------------------
  // Reads — straight from memory
  // -------------------------------------------------------------------------

  read<T>(fn: (cache: WorkbookCache) => T): T {
    return fn(this.cache);
  }

  table(name: string): Table {
    return this.cache.table(name);
  }

  // -------------------------------------------------------------------------
  // Writes — the only place the workbook is written
  // -------------------------------------------------------------------------

  /**
   * Runs `job` inside the serial queue: it reads current state, validates, mutates
   * memory, and the resulting flush is awaited before this promise resolves.
   */
  async mutate<T>(label: string, job: (tx: Tx) => T | Promise<T>): Promise<T> {
    const { result, flush } = await this.queue.add(label, async () => {
      await this.reloadIfChangedExternally();
      const tx = this.beginTx();
      let value: T;
      try {
        value = await job(tx);
        tx.commit();
      } catch (error) {
        tx.rollback();
        throw error;
      }
      this.dirty = true;
      return { result: value, flush: this.scheduleFlush() };
    });

    await this.awaitFlush(flush);
    return result;
  }

  /** Queue wait time of the most recent job, for request logging. */
  get lastQueueWaitMs(): number {
    return this.queue.lastWait;
  }

  private async awaitFlush(flush: Promise<void>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new StorageReadOnlyError(
              this.readOnlyReason ??
                'The workbook could not be written within the acknowledgement window. The change is held in memory and will be retried.',
            ),
          ),
        FLUSH_ACK_TIMEOUT_MS,
      );
    });
    try {
      await Promise.race([flush, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // -------------------------------------------------------------------------
  // Transactions
  // -------------------------------------------------------------------------

  private beginTx(): Tx & { commit(): void; rollback(): void } {
    const journal: JournalEntry[] = [];
    const cache = this.cache;
    const now = new Date().toISOString();

    return {
      now,
      table(name: string): Table {
        return cache.table(name);
      },
      insert(name: string, row: Record<string, unknown>): Row {
        assertRowStorable(name, row);
        const withId = { ...row, id: (row.id as string) ?? randomUUID() } as Row;
        cache.table(name).insert(withId);
        journal.push({ kind: 'insert', table: name, id: withId.id });
        return withId;
      },
      update(name: string, id: string, patch: Record<string, unknown>): Row {
        assertRowStorable(name, patch);
        const table = cache.table(name);
        const existing = table.byId.get(id);
        if (!existing) throw new Error(`${name}: no row with id ${id}`);
        const previous: Record<string, unknown> = {};
        for (const key of Object.keys(patch)) previous[key] = existing[key];
        journal.push({ kind: 'update', table: name, id, previous });
        return table.update(id, patch);
      },
      remove(name: string, id: string): Row | undefined {
        const table = cache.table(name);
        const index = table.rows.findIndex((r) => r.id === id);
        const row = table.remove(id);
        if (row) journal.push({ kind: 'remove', table: name, row, index });
        return row;
      },
      commit(): void {
        journal.length = 0;
      },
      rollback(): void {
        for (let i = journal.length - 1; i >= 0; i--) {
          const entry = journal[i]!;
          const table = cache.table(entry.table);
          if (entry.kind === 'insert') table.remove(entry.id);
          else if (entry.kind === 'update') table.update(entry.id, entry.previous);
          else table.insert(entry.row);
        }
        journal.length = 0;
      },
    };
  }

  // -------------------------------------------------------------------------
  // Flushing
  // -------------------------------------------------------------------------

  /**
   * Coalesces writes arriving within FLUSH_DEBOUNCE_MS into one file write. The caller
   * still waits for that write, so no API request is acknowledged before its flush lands.
   */
  private scheduleFlush(): Promise<void> {
    if (this.pendingFlush) return this.pendingFlush.promise;

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const timer = setTimeout(() => void this.runFlush(), FLUSH_DEBOUNCE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    this.pendingFlush = { promise, resolve, reject, timer };
    return promise;
  }

  /** Flushes immediately, bypassing the debounce (boot migrations, shutdown, tests). */
  async flushNow(): Promise<void> {
    if (!this.pendingFlush && !this.dirty) return;
    // scheduleFlush hands back the pending promise; hold it before runFlush clears the slot.
    const flush = this.scheduleFlush();
    await this.runFlush();
    await flush;
  }

  private async runFlush(): Promise<void> {
    const pending = this.pendingFlush;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingFlush = null;

    // Serialise flushes so two never race for the temp file.
    const previous = this.flushInFlight ?? Promise.resolve();
    const work = previous.catch(() => undefined).then(async () => {
      const sheets = this.cache.toRawSheets();
      this.dirty = false;
      try {
        await this.writeWithLockRetry(sheets);
        pending.resolve();
      } catch (error) {
        this.dirty = true;
        pending.reject(error);
      }
    });
    this.flushInFlight = work;
    await work;
  }

  /**
   * The workbook may be open in desktop Excel. Retry with exponential backoff and
   * surface a persistent read-only banner while it lasts.
   */
  private async writeWithLockRetry(sheets: RawSheets): Promise<void> {
    let delay = LOCK_RETRY_BASE_MS;
    for (;;) {
      try {
        const snapshot = await this.driver.writeAll(sheets);
        this.expectedVersion = snapshot.version;
        this.lastFlushAt = new Date().toISOString();
        if (this.readOnlyReason) {
          logger.info('Workbook is writable again');
          this.readOnlyReason = null;
        }
        return;
      } catch (error) {
        if (!(error instanceof WorkbookLockedError)) throw error;
        this.readOnlyReason = error.message;
        logger.warn({ delay }, 'Workbook locked — retrying flush');
        await sleep(delay + Math.random() * delay * 0.25);
        delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
      }
    }
  }

  // -------------------------------------------------------------------------
  // External edits
  // -------------------------------------------------------------------------

  private startWatching(): void {
    this.watchTimer = setInterval(() => {
      void this.queue.add('external-check', () => this.reloadIfChangedExternally());
    }, EXTERNAL_CHECK_INTERVAL_MS);
    if (typeof this.watchTimer.unref === 'function') this.watchTimer.unref();
  }

  /**
   * If the file changed underneath us, memory is stale: reload and warn loudly, because
   * optimistic writes already in flight may now conflict.
   */
  private async reloadIfChangedExternally(): Promise<void> {
    if (this.dirty || this.pendingFlush || this.flushInFlight) return;
    let version: string;
    try {
      version = await this.driver.currentVersion();
    } catch {
      return;
    }
    if (version === this.expectedVersion) return;

    logger.warn(
      { was: this.expectedVersion, now: version },
      'Workbook changed outside this process — reloading. In-flight optimistic writes may conflict.',
    );
    try {
      const snapshot = await this.driver.readAll();
      this.cache.load(snapshot.sheets, snapshot.version);
      this.expectedVersion = snapshot.version;
      this.externalReloadAt = new Date().toISOString();
      this.options.onExternalReload?.();
    } catch (error) {
      logger.error({ error }, 'Reload after external change failed; keeping the in-memory copy');
    }
  }

  status(): StorageStatus {
    return {
      readOnly: this.readOnlyReason !== null,
      reason: this.readOnlyReason,
      pendingFlush: this.pendingFlush !== null || this.dirty,
      lastFlushAt: this.lastFlushAt,
      externalReloadAt: this.externalReloadAt,
      queue: this.queue.stats(),
    };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
