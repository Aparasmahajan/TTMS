import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import * as XLSX from 'xlsx';
import {
  HeaderMismatchError,
  WorkbookCorruptError,
  WorkbookLockedError,
  type RawRow,
  type RawSheets,
  type StorageDriver,
  type StorageSnapshot,
} from './driver.js';
import { columnsFor, isAuditSheetName, SHEETS, SHEET_NAMES } from './schema.js';
import { logger } from '../logger.js';

export interface LocalXlsxOptions {
  filePath: string;
  backupDir?: string;
  maxBackups?: number;
}

/**
 * Server-local workbook. One process owns the file exclusively.
 *
 * Flush is never in place: write data.tmp.xlsx, fsync, rename over data.xlsx. A disk
 * that fills mid-flush therefore leaves the previous file intact.
 */
export class LocalXlsxDriver implements StorageDriver {
  readonly kind = 'local_xlsx' as const;
  private readonly filePath: string;
  private readonly backupDir: string;
  private readonly maxBackups: number;

  constructor(options: LocalXlsxOptions) {
    this.filePath = path.resolve(options.filePath);
    this.backupDir = path.resolve(options.backupDir ?? path.join(path.dirname(this.filePath), 'backups'));
    this.maxBackups = options.maxBackups ?? 20;
  }

  get location(): string {
    return this.filePath;
  }

  async exists(): Promise<boolean> {
    try {
      await fsp.access(this.filePath);
      return true;
    } catch {
      return false;
    }
  }

  async currentVersion(): Promise<string> {
    try {
      const stat = await fsp.stat(this.filePath);
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return 'absent';
    }
  }

  /** Desktop Excel leaves a ~$name.xlsx owner file next to the workbook while it is open. */
  async isLocked(): Promise<boolean> {
    const lockFile = path.join(path.dirname(this.filePath), `~$${path.basename(this.filePath)}`);
    try {
      await fsp.access(lockFile);
      return true;
    } catch {
      return false;
    }
  }

  async readAll(): Promise<StorageSnapshot> {
    let buffer: Buffer;
    try {
      buffer = await fsp.readFile(this.filePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        return { sheets: emptySheets(), version: 'absent' };
      }
      if (err.code === 'EBUSY' || err.code === 'EPERM') throw new WorkbookLockedError();
      throw error;
    }

    if (buffer.length === 0) {
      throw new WorkbookCorruptError(`Workbook ${this.filePath} is empty (truncated?)`);
    }

    let workbook: XLSX.WorkBook;
    try {
      workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false, raw: true });
    } catch (error) {
      throw new WorkbookCorruptError(`Workbook ${this.filePath} could not be parsed`, error);
    }

    const sheets: RawSheets = {};
    for (const sheetName of workbook.SheetNames) {
      const isKnown = sheetName in SHEETS || isAuditSheetName(sheetName);
      if (!isKnown) {
        logger.warn({ sheet: sheetName }, 'Ignoring unknown sheet in workbook');
        continue;
      }
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) continue;
      sheets[sheetName] = readSheetRows(sheetName, sheet);
    }

    for (const required of SHEET_NAMES) {
      if (!sheets[required]) sheets[required] = [];
    }

    return { sheets, version: await this.currentVersion() };
  }

  async writeAll(sheets: RawSheets): Promise<StorageSnapshot> {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });
    await fsp.mkdir(this.backupDir, { recursive: true });

    const workbook = XLSX.utils.book_new();
    for (const [sheetName, rows] of Object.entries(sheets)) {
      const columns = columnsFor(sheetName).map((c) => c.name);
      const aoa: unknown[][] = [columns];
      for (const row of rows) {
        aoa.push(columns.map((column) => row[column] ?? ''));
      }
      const sheet = XLSX.utils.aoa_to_sheet(aoa);
      forceTextFormat(sheet, aoa.length, columns.length);
      XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
    }

    const out = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }) as Buffer;

    const tmpPath = `${this.filePath}.tmp`;
    const handle = await fsp.open(tmpPath, 'w');
    try {
      await handle.writeFile(out);
      await handle.sync();
    } finally {
      await handle.close();
    }

    await this.backupCurrent();

    try {
      await fsp.rename(tmpPath, this.filePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
      if (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES') {
        throw new WorkbookLockedError(
          'The workbook is locked — it is probably open in Excel. Writes are queued and will retry.',
        );
      }
      throw error;
    }

    await this.pruneBackups();
    return { sheets, version: await this.currentVersion() };
  }

  private async backupCurrent(): Promise<void> {
    if (!(await this.exists())) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(this.backupDir, `${path.basename(this.filePath, '.xlsx')}-${stamp}.xlsx`);
    try {
      await fsp.copyFile(this.filePath, target);
    } catch (error) {
      logger.warn({ error }, 'Backup copy failed; continuing with the flush');
    }
  }

  private async pruneBackups(): Promise<void> {
    const backups = await this.listBackups();
    for (const stale of backups.slice(this.maxBackups)) {
      await fsp.rm(stale, { force: true }).catch(() => undefined);
    }
  }

  /** Newest first. */
  private async listBackups(): Promise<string[]> {
    let entries: string[];
    try {
      entries = await fsp.readdir(this.backupDir);
    } catch {
      return [];
    }
    return entries
      .filter((f) => f.endsWith('.xlsx'))
      .sort()
      .reverse()
      .map((f) => path.join(this.backupDir, f));
  }

  async restoreLatestBackup(): Promise<string | null> {
    for (const backup of await this.listBackups()) {
      try {
        const buffer = await fsp.readFile(backup);
        XLSX.read(buffer, { type: 'buffer' });
        await fsp.copyFile(backup, this.filePath);
        logger.warn({ backup }, 'Restored workbook from backup');
        return backup;
      } catch {
        logger.warn({ backup }, 'Backup is unreadable, trying the next one');
      }
    }
    return null;
  }
}

/**
 * Headers are validated by name, never by position — a user is free to reorder columns,
 * but a missing one fails loudly rather than silently shifting every field.
 */
function readSheetRows(sheetName: string, sheet: XLSX.WorkSheet): RawRow[] {
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' });
  const headerRow = matrix[0];
  if (!headerRow) return [];

  const headers = headerRow.map((h) => String(h ?? '').trim());
  const expected = columnsFor(sheetName).map((c) => c.name);
  const missing = expected.filter((name) => !headers.includes(name));
  if (missing.length > 0) throw new HeaderMismatchError(sheetName, missing);

  const rows: RawRow[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r];
    if (!line) continue;
    const row: RawRow = {};
    let blank = true;
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c]!;
      if (header === '') continue;
      const value = line[c];
      row[header] = value ?? '';
      if (value !== undefined && value !== null && value !== '') blank = false;
    }
    // Blank rows left behind by a user are skipped rather than becoming ghost records.
    if (blank) continue;
    rows.push(row);
  }
  return rows;
}

/** Every cell is written as text so Excel never re-interprets a key, date or label. */
function forceTextFormat(sheet: XLSX.WorkSheet, rowCount: number, columnCount: number): void {
  for (let r = 0; r < rowCount; r++) {
    for (let c = 0; c < columnCount; c++) {
      const address = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[address] as XLSX.CellObject | undefined;
      if (!cell) continue;
      cell.t = 's';
      cell.z = '@';
      if (cell.v !== undefined && cell.v !== null) cell.v = String(cell.v);
    }
  }
}

export function emptySheets(): RawSheets {
  const sheets: RawSheets = {};
  for (const name of SHEET_NAMES) sheets[name] = [];
  return sheets;
}

export function fileExistsSync(filePath: string): boolean {
  return fs.existsSync(filePath);
}
