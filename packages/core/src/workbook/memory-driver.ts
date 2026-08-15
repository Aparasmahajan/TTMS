import { emptySheets } from './local-xlsx-driver.js';
import type { RawSheets, StorageDriver, StorageSnapshot } from './driver.js';

/**
 * An in-memory driver used by the repository test suite, so the same suite can run
 * against Excel, memory and (phase two) Postgres without touching a real file.
 */
export class MemoryDriver implements StorageDriver {
  readonly kind = 'memory' as const;
  private sheets: RawSheets;
  private version = 0;
  /** Set by tests to simulate desktop Excel holding the file. */
  locked = false;
  writeCount = 0;

  constructor(initial?: RawSheets) {
    this.sheets = initial ? structuredClone(initial) : emptySheets();
  }

  async readAll(): Promise<StorageSnapshot> {
    return { sheets: structuredClone(this.sheets), version: String(this.version) };
  }

  async writeAll(sheets: RawSheets): Promise<StorageSnapshot> {
    this.sheets = structuredClone(sheets);
    this.version++;
    this.writeCount++;
    return { sheets: this.sheets, version: String(this.version) };
  }

  async currentVersion(): Promise<string> {
    return String(this.version);
  }

  async isLocked(): Promise<boolean> {
    return this.locked;
  }

  /** Test helper: what is actually persisted, as opposed to what is in the cache. */
  snapshot(): RawSheets {
    return structuredClone(this.sheets);
  }
}
