import { describe, expect, it } from 'vitest';
import type { ColumnDef } from '../workbook/schema.js';
import {
  CHUNK_SIZE,
  CellTooLargeError,
  MAX_CELL_LENGTH,
  MAX_STORABLE_LENGTH,
  assertStorable,
  chunkValue,
  decodeCell,
  encodeCell,
  escapeFormula,
  excelSerialToIso,
  isOverflowMarker,
  overflowChunkCount,
  overflowMarker,
  unescapeFormula,
} from '../workbook/codec.js';

/**
 * Cell hygiene (§5.5) and the Excel quirks list (§10).
 *
 * These are the rules that keep a spreadsheet from quietly rewriting the data: a summary
 * beginning with `=` must not become a formula, a key like "007-1" must not come back as
 * a number, a date must not come back as a serial, and a comma inside a label must not
 * split it in two.
 */

const text: ColumnDef = { name: 'summary', kind: 'text', default: '' };
const nullableText: ColumnDef = { name: 'resolution', kind: 'text', default: null };
const json: ColumnDef = { name: 'labels', kind: 'json', default: [] };
const number: ColumnDef = { name: 'story_points', kind: 'number', default: null };
const bool: ColumnDef = { name: 'archived', kind: 'boolean', default: false };
const datetime: ColumnDef = { name: 'created_at', kind: 'datetime', default: null };
const date: ColumnDef = { name: 'due_date', kind: 'date', default: null };

describe('formula quoting', () => {
  it('quotes every leader Excel would evaluate, and nothing else', () => {
    for (const leader of ['=', '+', '-', '@']) {
      const value = `${leader}SUM(A1:A9)`;
      expect(escapeFormula(value)).toBe(`'${value}`);
      expect(unescapeFormula(escapeFormula(value))).toBe(value);
    }
    expect(escapeFormula('normal summary')).toBe('normal summary');
    expect(escapeFormula('')).toBe('');
  });

  it('doubles a leading apostrophe, which Excel would otherwise eat', () => {
    expect(escapeFormula("'quoted")).toBe("''quoted");
    expect(unescapeFormula("''quoted")).toBe("'quoted");
  });

  it('leaves an apostrophe that is part of the text alone', () => {
    // Not a quoting artefact: nothing may be stripped from "don't panic".
    expect(unescapeFormula("don't panic")).toBe("don't panic");
    expect(escapeFormula("don't panic")).toBe("don't panic");
  });

  it('round-trips through encode and decode', () => {
    for (const value of ['=1+1', '-5', '@mention', "'literal", 'plain']) {
      expect(decodeCell(encodeCell(value, text), text)).toBe(value);
    }
  });
});

describe('type coercion on the way back in', () => {
  it('keeps a key Excel turned numeric as text', () => {
    expect(decodeCell(71, { name: 'key', kind: 'text', default: '' })).toBe('71');
  });

  it('turns an Excel serial back into an ISO instant, and a date into a plain day', () => {
    // 45000 is 2023-03-15 in Excel's 1900 system.
    expect(excelSerialToIso(45_000, true)).toBe('2023-03-15');
    expect(decodeCell(45_000, date)).toBe('2023-03-15');
    expect(decodeCell(45_000, datetime)).toBe('2023-03-15T00:00:00.000Z');
  });

  it('falls back to the column default for a blank or unreadable cell', () => {
    expect(decodeCell('', text)).toBe('');
    expect(decodeCell('', number)).toBeNull();
    expect(decodeCell('not a number', number)).toBeNull();
    expect(decodeCell('', json)).toEqual([]);
    expect(decodeCell('{ broken', json)).toEqual([]);
    expect(decodeCell('', datetime)).toBeNull();
    expect(decodeCell('the fourth of July', datetime)).toBeNull();
    expect(decodeCell('04/07/2026', date)).toBeNull();
  });

  it('reads the booleans a person might have typed into the sheet', () => {
    for (const raw of [true, 'true', 'TRUE', '1', 'yes']) expect(decodeCell(raw, bool)).toBe(true);
    for (const raw of [false, 'false', '0', 'no', '']) expect(decodeCell(raw, bool)).toBe(false);
  });

  it('carries a list as JSON, so a comma inside a value is harmless', () => {
    const labels = ['needs, triage', 'urgent'];
    const encoded = encodeCell(labels, json);
    expect(decodeCell(encoded, json)).toEqual(labels);
  });

  it('gives each row its own copy of a default, never a shared one', () => {
    const first = decodeCell('', json) as string[];
    const second = decodeCell('', json) as string[];
    first.push('mutated');
    expect(second).toEqual([]);
  });

  it('writes null as an empty cell', () => {
    expect(encodeCell(null, nullableText)).toBe('');
    expect(encodeCell(undefined, text)).toBe('');
  });
});

describe('the storable ceiling', () => {
  /**
   * Past a single cell is not an error any more — it is chunked into the Overflow sheet
   * (see `overflow.test.ts`). What `assertStorable` guards is the limit past which even
   * chunking will not save it, and it runs inside the write transaction so the caller
   * hears about it rather than a flush failing later.
   */
  it('accepts a value far past one cell, because that is what Overflow is for', () => {
    expect(() => assertStorable('x'.repeat(MAX_CELL_LENGTH * 10), text)).not.toThrow();
    expect(() => assertStorable('x'.repeat(MAX_STORABLE_LENGTH), text)).not.toThrow();
  });

  it('refuses the value past the chunk limit', () => {
    expect(() => assertStorable('x'.repeat(MAX_STORABLE_LENGTH + 1), text)).toThrow(CellTooLargeError);
  });

  it('names the field, the length and the limit, so the caller can explain itself', () => {
    try {
      assertStorable('x'.repeat(MAX_STORABLE_LENGTH + 10), text);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(CellTooLargeError);
      expect((error as CellTooLargeError).field).toBe('summary');
      expect((error as CellTooLargeError).length).toBe(MAX_STORABLE_LENGTH + 10);
      expect((error as CellTooLargeError).limit).toBe(MAX_STORABLE_LENGTH);
    }
  });

  it('counts the encoded length, not the raw one — quoting adds a character', () => {
    const value = `=${'x'.repeat(MAX_STORABLE_LENGTH)}`;
    // The quote prefix makes it one past the limit on the way to the cells.
    expect(() => assertStorable(value, text)).toThrow(CellTooLargeError);
  });

  it('does not police numbers, booleans or dates, which cannot be long', () => {
    expect(() => assertStorable(123456789, number)).not.toThrow();
    expect(() => assertStorable(true, bool)).not.toThrow();
  });
});

describe('Overflow chunking', () => {
  it('splits at the ceiling and reassembles exactly', () => {
    const value = 'y'.repeat(MAX_CELL_LENGTH * 2 + 17);
    const chunks = chunkValue(value);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toHaveLength(MAX_CELL_LENGTH);
    expect(chunks[2]).toHaveLength(17);
    expect(chunks.join('')).toBe(value);
  });

  it('cuts one character short of the ceiling in practice, leaving room for a quote', () => {
    // A chunk beginning with `=` gains a quote when it is written into its own cell.
    const chunks = chunkValue('y'.repeat(CHUNK_SIZE * 2), CHUNK_SIZE);
    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) {
      expect(escapeFormula(chunk).length).toBeLessThanOrEqual(MAX_CELL_LENGTH);
    }
  });

  it('leaves a short value in one piece', () => {
    expect(chunkValue('short')).toEqual(['short']);
    expect(chunkValue('')).toEqual([]);
  });

  it('recognises the marker left behind in the cell, and carries the chunk count in it', () => {
    expect(isOverflowMarker(overflowMarker(3))).toBe(true);
    expect(overflowChunkCount(overflowMarker(3))).toBe(3);
    expect(isOverflowMarker('a normal summary')).toBe(false);
    expect(isOverflowMarker(null)).toBe(false);
    expect(isOverflowMarker(42)).toBe(false);
    expect(overflowChunkCount('a normal summary')).toBeNull();
  });

  it('cannot be spoofed by a value that merely mentions the word', () => {
    // The marker is wrapped in control bytes precisely so this is impossible.
    expect(isOverflowMarker('OVERFLOW')).toBe(false);
    expect(isOverflowMarker('OVERFLOW:3')).toBe(false);
    expect(isOverflowMarker('Production OVERFLOW incident')).toBe(false);
  });
});
