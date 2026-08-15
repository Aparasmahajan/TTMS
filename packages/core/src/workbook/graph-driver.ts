import type { RawSheets, StorageDriver, StorageSnapshot } from './driver.js';
import type { Config } from '../config.js';
import { logger } from '../logger.js';

/**
 * Microsoft Graph workbook driver, for a file that lives in SharePoint/OneDrive so
 * finance and ops can open it themselves.
 *
 * Interface-complete; the Graph calls are not wired up in this build. The retry policy
 * below is the one the throttling edge case requires: exponential backoff with jitter
 * and a request budget, because Graph answers 429 long before the workbook is large.
 */
export class GraphWorkbookDriver implements StorageDriver {
  readonly kind = 'graph' as const;
  private budget: RequestBudget;

  constructor(private readonly config: Config) {
    this.budget = new RequestBudget(600, 60_000);
    if (!config.graph.driveItemId) {
      logger.warn('STORAGE_DRIVER=graph but GRAPH_DRIVE_ITEM_ID is unset');
    }
  }

  private notImplemented(): never {
    throw new Error(
      'The Microsoft Graph driver is not implemented in this build. Set STORAGE_DRIVER=local_xlsx.',
    );
  }

  async readAll(): Promise<StorageSnapshot> {
    this.notImplemented();
  }

  async writeAll(_sheets: RawSheets): Promise<StorageSnapshot> {
    this.notImplemented();
  }

  async currentVersion(): Promise<string> {
    this.notImplemented();
  }

  async isLocked(): Promise<boolean> {
    return false;
  }

  /** Exposed so the retry policy can be unit-tested before the transport exists. */
  async withThrottleRetry<T>(operation: () => Promise<T>, attempt = 0): Promise<T> {
    if (!this.budget.take()) {
      throw new Error('Graph request budget exhausted; refusing to add load');
    }
    try {
      return await operation();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 429 && status !== 503) throw error;
      if (attempt >= 5) throw error;
      const base = 500 * 2 ** attempt;
      const jitter = Math.random() * base * 0.5;
      await new Promise((resolve) => setTimeout(resolve, base + jitter));
      return this.withThrottleRetry(operation, attempt + 1);
    }
  }
}

export class RequestBudget {
  private used = 0;
  private windowStart = Date.now();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  take(): boolean {
    const now = Date.now();
    if (now - this.windowStart > this.windowMs) {
      this.windowStart = now;
      this.used = 0;
    }
    if (this.used >= this.limit) return false;
    this.used++;
    return true;
  }
}
