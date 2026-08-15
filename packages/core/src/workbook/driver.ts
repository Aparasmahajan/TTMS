/** A raw row keyed by header name. Values are whatever the file gave us. */
export type RawRow = Record<string, unknown>;

export type RawSheets = Record<string, RawRow[]>;

export interface StorageSnapshot {
  sheets: RawSheets;
  /** mtime for a local file, eTag for Graph — used to detect external edits. */
  version: string;
}

/**
 * The storage driver is the lowest layer: it moves rows in and out of a file and knows
 * nothing about tenants, permissions or issues. `STORAGE_DRIVER=local_xlsx|graph`
 * chooses the implementation.
 */
export interface StorageDriver {
  readonly kind: 'local_xlsx' | 'graph' | 'memory';
  /** Reads every sheet. Throws WorkbookCorruptError if the file cannot be parsed. */
  readAll(): Promise<StorageSnapshot>;
  /** Replaces the whole workbook atomically. */
  writeAll(sheets: RawSheets): Promise<StorageSnapshot>;
  /** Cheap check for an external edit; returns the current version marker. */
  currentVersion(): Promise<string>;
  /** True when something else holds the file open for writing (desktop Excel). */
  isLocked(): Promise<boolean>;
  /** Restores the newest good backup. Returns the backup used, or null when none exists. */
  restoreLatestBackup?(): Promise<string | null>;
}

export class WorkbookCorruptError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = 'WorkbookCorruptError';
  }
}

export class WorkbookLockedError extends Error {
  constructor(message = 'The workbook is open in another application') {
    super(message);
    this.name = 'WorkbookLockedError';
  }
}

export class HeaderMismatchError extends Error {
  constructor(readonly sheet: string, readonly missing: string[]) {
    super(`Sheet "${sheet}" is missing required column(s): ${missing.join(', ')}`);
    this.name = 'HeaderMismatchError';
  }
}
