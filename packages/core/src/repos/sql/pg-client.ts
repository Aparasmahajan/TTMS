import type { SqlClient } from './repositories.js';

/**
 * The `pg`-backed SqlClient.
 *
 * `pg` is imported dynamically and is an optional dependency, so phase one — which never
 * talks to a database — does not carry a native driver it will not use. Asking for
 * REPO_ADAPTER=sql without it installed fails with a sentence that says what to do,
 * rather than a module-not-found stack.
 */

/** The slice of node-postgres this adapter uses. Kept structural so `pg` stays optional. */
interface PgQueryResult {
  rows: Record<string, unknown>[];
}
interface PgConnection {
  query(text: string, params?: readonly unknown[]): Promise<PgQueryResult>;
  release(): void;
}
interface PgPool {
  query(text: string, params?: readonly unknown[]): Promise<PgQueryResult>;
  connect(): Promise<PgConnection>;
  end(): Promise<void>;
}

export interface PgClientOptions {
  connectionString: string;
  /** Matches the single-writer story the workbook had; raise it once that is behind us. */
  max?: number;
  connectionTimeoutMillis?: number;
  statementTimeoutMillis?: number;
}

export interface PoolBackedSqlClient extends SqlClient {
  /** Closes the pool. The runtime calls this on shutdown. */
  end(): Promise<void>;
}

/** A connection already checked out — every query on it runs inside the same transaction. */
function connectionClient(connection: PgConnection): SqlClient {
  return {
    async query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const result = await connection.query(text, params);
      return { rows: result.rows as T[] };
    },
    /**
     * Nested `transaction` inside a unit of work joins the one already open rather than
     * opening a second. Postgres would need a savepoint for a real nested unit, and
     * nothing in the services asks for one — the Excel adapter cannot nest either.
     */
    async transaction<T>(job: (client: SqlClient) => Promise<T>): Promise<T> {
      return job(connectionClient(connection));
    },
  };
}

export async function createPgClient(options: PgClientOptions): Promise<PoolBackedSqlClient> {
  let pg: { Pool: new (config: Record<string, unknown>) => PgPool };
  try {
    pg = (await import('pg')) as unknown as { Pool: new (config: Record<string, unknown>) => PgPool };
  } catch {
    throw new Error(
      'REPO_ADAPTER=sql needs the `pg` package, which is not installed. Run `npm install pg` ' +
        'in the repository root, or run with REPO_ADAPTER=excel.',
    );
  }

  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.max ?? 10,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 10_000,
    statement_timeout: options.statementTimeoutMillis ?? 30_000,
  });

  return {
    async query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const result = await pool.query(text, params);
      return { rows: result.rows as T[] };
    },

    async transaction<T>(job: (client: SqlClient) => Promise<T>): Promise<T> {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const value = await job(connectionClient(connection));
        await connection.query('COMMIT');
        return value;
      } catch (error) {
        // A rollback that itself fails must not replace the error that caused it.
        await connection.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    },

    end: () => pool.end(),
  };
}
