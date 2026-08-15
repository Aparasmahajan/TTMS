import { logger } from '../../logger.js';
import type { Row, Table } from '../../workbook/cache.js';
import type { Tx, WorkbookStore } from '../../workbook/store.js';
import { TenantIsolationError, type RepoTx } from '../types.js';

/**
 * Shared plumbing for the Excel repositories. Everything above this layer sees plain
 * domain objects; the words "sheet" and "row" stop here.
 */

export function toWorkbookTx(tx: RepoTx): Tx {
  const handle = tx.handle as Tx | undefined;
  if (!handle || typeof handle.insert !== 'function') {
    throw new Error('This repository requires a transaction created by the Excel adapter');
  }
  return handle;
}

/** One-level deep copy, so a caller can never mutate the authoritative cache by accident. */
export function cloneRow<T extends Record<string, unknown>>(row: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = Array.isArray(value) ? [...value] : value !== null && typeof value === 'object' ? { ...value } : value;
  }
  return out as T;
}

export abstract class ExcelRepoBase {
  constructor(
    protected readonly store: WorkbookStore,
    protected readonly sheet: string,
    protected readonly entity: string,
  ) {}

  protected table(): Table {
    return this.store.table(this.sheet);
  }

  /**
   * Tenant isolation: filter by tenant_id, then assert that every returned row really
   * carries it. A mismatch throws and is logged as a security event.
   */
  protected assertTenant(row: Row, tenantId: string): Row {
    const actual = row.tenant_id as string | undefined;
    if (actual !== tenantId) {
      logger.security(
        { entity: this.entity, id: row.id, expected: tenantId, actual },
        'Cross-tenant row escaped a repository filter',
      );
      throw new TenantIsolationError(this.entity, String(row.id), tenantId, String(actual));
    }
    return row;
  }

  protected rowsForTenant(tenantId: string): Row[] {
    return this.table()
      .where('tenant_id', tenantId)
      .map((row) => this.assertTenant(row, tenantId));
  }

  protected rowById(tenantId: string, id: string): Row | null {
    const row = this.table().byId.get(id);
    if (!row) return null;
    if (row.tenant_id !== tenantId) {
      logger.security(
        { entity: this.entity, id, expected: tenantId, actual: row.tenant_id },
        'Cross-tenant lookup by id refused',
      );
      return null;
    }
    return row;
  }

  protected insertRow(tx: RepoTx, values: Record<string, unknown>): Row {
    return toWorkbookTx(tx).insert(this.sheet, values);
  }

  protected updateRow(tenantId: string, tx: RepoTx, id: string, patch: Record<string, unknown>): Row {
    const existing = this.rowById(tenantId, id);
    if (!existing) throw new TenantIsolationError(this.entity, id, tenantId, 'missing');
    // tenant_id is never patchable.
    const { tenant_id: _ignored, ...safe } = patch;
    return toWorkbookTx(tx).update(this.sheet, id, safe);
  }

  protected removeRow(tenantId: string, tx: RepoTx, id: string): void {
    const existing = this.rowById(tenantId, id);
    if (!existing) return;
    toWorkbookTx(tx).remove(this.sheet, id);
  }
}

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
