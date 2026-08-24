/**
 * Opaque page cursors. Both adapters use the same encoding, so a cursor handed out by
 * the workbook still resolves after the migration to Postgres and a client holding one
 * across the cut-over is not stranded.
 */

export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const value = Number(decoded.replace(/^o:/, ''));
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}
