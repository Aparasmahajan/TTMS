import type { ColumnDef } from './schema.js';

/**
 * Cell hygiene (spec 5.5) and the Excel quirks list (spec 10).
 *
 * Every column is written as text. A user string beginning with = + - @ is prefixed with
 * a single quote on write and stripped on read, so the workbook does not turn it into a
 * formula. Lists are JSON, never delimiter-joined, so a comma inside a label is harmless.
 * Values past the cell ceiling are chunked into the Overflow sheet by the caller.
 */

/** Excel's hard ceiling is 32,767 characters; we reserve a little headroom. */
export const MAX_CELL_LENGTH = 32_000;

const FORMULA_LEADERS = new Set(['=', '+', '-', '@']);

export function escapeFormula(value: string): string {
  if (value.length === 0) return value;
  const first = value[0]!;
  if (FORMULA_LEADERS.has(first)) return `'${value}`;
  // A leading apostrophe would be eaten on read, so double it.
  if (first === "'") return `'${value}`;
  return value;
}

export function unescapeFormula(value: string): string {
  if (value.startsWith("'")) {
    const rest = value.slice(1);
    const first = rest[0];
    if (first !== undefined && (FORMULA_LEADERS.has(first) || first === "'")) return rest;
  }
  return value;
}

/** Excel serial date -> ISO. Dates coerced to serial numbers are the classic quirk. */
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);

export function excelSerialToIso(serial: number, dateOnly: boolean): string {
  const ms = EXCEL_EPOCH_UTC + Math.round(serial * 86_400_000);
  const date = new Date(ms);
  return dateOnly ? date.toISOString().slice(0, 10) : date.toISOString();
}

export class CellTooLargeError extends Error {
  constructor(
    readonly field: string,
    readonly length: number,
    readonly limit: number = MAX_CELL_LENGTH,
  ) {
    super(`Value for "${field}" is ${length} characters, over the ${limit}-character limit`);
    this.name = 'CellTooLargeError';
  }
}

/**
 * Chunks are written into ordinary cells, and a chunk that happens to begin with `=`
 * gains a quote on the way in — so they are cut one character short of the ceiling to
 * leave room for it.
 */
export const CHUNK_SIZE = MAX_CELL_LENGTH - 1;

/** ~2 MB in a single field. Past this it is not a description, it is an attachment. */
export const MAX_OVERFLOW_CHUNKS = 64;

export function chunkValue(value: string, size: number = MAX_CELL_LENGTH): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += size) {
    chunks.push(value.slice(i, i + size));
  }
  return chunks;
}

/** Marker left in the cell when the real value lives in the Overflow sheet. */
export const OVERFLOW_MARKER = 'OVERFLOW';

export function isOverflowMarker(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(OVERFLOW_MARKER);
}

/**
 * The marker carries the number of chunks that make up the value, so a reader can tell a
 * complete reassembly from a truncated one rather than silently serving half a field.
 *
 * The control bytes around the word are the point: no summary a person types can collide
 * with this, so a cell holding a marker is never mistaken for content, and content is
 * never mistaken for a marker.
 */
export function overflowMarker(chunkCount: number): string {
  return `${OVERFLOW_MARKER}${chunkCount}`;
}

/** The declared chunk count, or null when this cell is not a marker. */
export function overflowChunkCount(value: unknown): number | null {
  if (!isOverflowMarker(value)) return null;
  const count = Number(String(value).slice(OVERFLOW_MARKER.length));
  return Number.isInteger(count) && count > 0 ? count : null;
}

/** Converts a raw cell (whatever the file gave us) into the typed domain value. */
export function decodeCell(raw: unknown, column: ColumnDef): unknown {
  const blank = raw === undefined || raw === null || raw === '';

  switch (column.kind) {
    case 'text': {
      // A column declaring `default: null` means a blank cell *is* null — the same rule
      // the number, datetime and date branches already follow. `?? ''` discarded that,
      // which turned every nullable id in the file into an empty string on the way back
      // in: an org-wide membership (project_id blank) stopped being org-wide, and with
      // it every `admin.*` permission. See `__tests__/org-permissions.test.ts`.
      if (blank) return column.default === undefined ? '' : column.default;
      if (typeof raw === 'string') return unescapeFormula(raw);
      // A key like "007-1" that Excel turned numeric still has to round-trip.
      return String(raw);
    }
    case 'number': {
      if (blank) return column.default ?? null;
      const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/^'/, ''));
      return Number.isFinite(num) ? num : (column.default ?? null);
    }
    case 'boolean': {
      if (blank) return column.default ?? false;
      if (typeof raw === 'boolean') return raw;
      const s = String(raw).trim().toLowerCase();
      return s === 'true' || s === '1' || s === 'yes';
    }
    case 'json': {
      if (blank) return structuredClone(column.default ?? []);
      if (typeof raw !== 'string') return structuredClone(column.default ?? []);
      try {
        return JSON.parse(unescapeFormula(raw));
      } catch {
        return structuredClone(column.default ?? []);
      }
    }
    case 'datetime': {
      if (blank) return column.default ?? null;
      if (typeof raw === 'number') return excelSerialToIso(raw, false);
      const s = unescapeFormula(String(raw));
      const parsed = new Date(s);
      return Number.isNaN(parsed.getTime()) ? (column.default ?? null) : parsed.toISOString();
    }
    case 'date': {
      if (blank) return column.default ?? null;
      if (typeof raw === 'number') return excelSerialToIso(raw, true);
      const s = unescapeFormula(String(raw)).slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : (column.default ?? null);
    }
  }
}

/** Converts a typed domain value into the string that is written to the cell. */
export function encodeCell(value: unknown, column: ColumnDef): string {
  if (value === undefined || value === null) return '';

  switch (column.kind) {
    case 'json':
      return escapeFormula(JSON.stringify(value));
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return Number.isFinite(Number(value)) ? String(value) : '';
    case 'datetime':
    case 'date':
      return String(value);
    case 'text':
    default:
      return escapeFormula(String(value));
  }
}

/**
 * The most one field can hold: the cell ceiling times the chunk limit, about 2 MB.
 * A value under this is stored, chunked into the Overflow sheet if it has to be.
 */
export const MAX_STORABLE_LENGTH = CHUNK_SIZE * MAX_OVERFLOW_CHUNKS;

/**
 * Rejects the pathological inputs the storage layer cannot represent.
 *
 * This runs at *write* time, inside the transaction, not at flush time — so an
 * impossible value is refused while the caller is still there to be told, instead of
 * failing later against a queue nobody is waiting on.
 */
export function assertStorable(value: unknown, column: ColumnDef): void {
  if (column.kind !== 'text' && column.kind !== 'json') return;
  const encoded = encodeCell(value, column);
  if (encoded.length > MAX_STORABLE_LENGTH) {
    throw new CellTooLargeError(column.name, encoded.length, MAX_STORABLE_LENGTH);
  }
}
