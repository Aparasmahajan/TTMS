/**
 * An in-process serial queue: concurrency 1, FIFO, never reordered.
 *
 * THIS ASSUMES A SINGLE NODE PROCESS. Phase one must be deployed to one long-running
 * instance with autoscaling disabled — not to a serverless platform that spawns
 * concurrent invocations, each with its own copy of this queue and its own idea of what
 * the workbook contains. Horizontal scaling is a phase-two (Postgres) concern.
 */

export interface QueueStats {
  depth: number;
  running: boolean;
  processed: number;
  maxWaitMs: number;
}

interface QueueItem<T> {
  label: string;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  enqueuedAt: number;
}

export class SerialQueue {
  private readonly items: QueueItem<never>[] = [];
  private running = false;
  private processed = 0;
  private maxWaitMs = 0;
  private lastWaitMs = 0;

  /** Milliseconds the most recently started job spent waiting — logged per request. */
  get lastWait(): number {
    return this.lastWaitMs;
  }

  stats(): QueueStats {
    return {
      depth: this.items.length,
      running: this.running,
      processed: this.processed,
      maxWaitMs: this.maxWaitMs,
    };
  }

  add<T>(label: string, run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.items.push({
        label,
        run,
        resolve,
        reject,
        enqueuedAt: Date.now(),
      } as unknown as QueueItem<never>);
      void this.drain();
    });
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const item = this.items.shift();
        if (!item) break;
        const waited = Date.now() - item.enqueuedAt;
        this.lastWaitMs = waited;
        if (waited > this.maxWaitMs) this.maxWaitMs = waited;
        try {
          const value = await item.run();
          item.resolve(value as never);
        } catch (error) {
          item.reject(error);
        } finally {
          this.processed++;
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Resolves once every job queued at the time of the call has finished. */
  async idle(): Promise<void> {
    await this.add('idle-barrier', async () => undefined);
  }
}
