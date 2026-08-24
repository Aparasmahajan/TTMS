import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type Config } from '../config.js';
import { ExcelRepositories } from '../repos/excel/repositories.js';
import { SqlRepositories, type SqlClient } from '../repos/sql/repositories.js';
import type { Repositories } from '../repos/types.js';
import { createServices, type Services } from '../runtime.js';
import { LocalXlsxDriver } from '../workbook/local-xlsx-driver.js';
import { MemoryDriver } from '../workbook/memory-driver.js';
import { WorkbookStore } from '../workbook/store.js';

/**
 * The lanes the conformance suite runs over.
 *
 * §15 asks for one repository suite that passes identically on Excel and Postgres. That
 * is only meaningful if the *same* assertions run against both, so the assertions live in
 * conformance.test.ts and everything that differs between the two stores lives here.
 *
 * Three lanes:
 *
 *   excel  — the workbook adapter over a real .xlsx file, so the file round trip is in
 *            the loop and a value that survives in memory but not on disk is caught.
 *   memory — the same adapter over the memory driver, which is what the rest of the
 *            suite uses; it is here so a failure can be attributed to the file rather
 *            than to the repositories.
 *   sql    — the Postgres adapter. Against a live server when DATABASE_URL is set, and
 *            otherwise against pg-mem, which parses and executes the same statements in
 *            process. See the note on the sql lane below for what that does and does not
 *            prove.
 */

export interface OpenAdapter {
  repos: Repositories;
  services: Services;
  config: Config;
  close(): Promise<void>;
}

export interface Lane {
  name: string;
  /** What the lane is running against, printed by the suite so a run is self-describing. */
  detail: string;
  open(): Promise<OpenAdapter>;
}

function testConfig(): Config {
  return { ...loadConfig({ JWT_SECRET: 'test-secret-value-0123456789' }), bcryptCost: 4 };
}

function wrap(repos: Repositories, config: Config, close: () => Promise<void>): OpenAdapter {
  return { repos, services: createServices(repos, config), config, close };
}

async function openMemoryExcel(): Promise<OpenAdapter> {
  const config = testConfig();
  const store = new WorkbookStore({ driver: new MemoryDriver(), watchExternalChanges: false });
  await store.boot();
  return wrap(new ExcelRepositories(store), config, () => store.shutdown());
}

async function openFileExcel(): Promise<OpenAdapter> {
  const config = testConfig();
  const dir = await mkdtemp(path.join(tmpdir(), 'ttms-conformance-'));
  const store = new WorkbookStore({
    driver: new LocalXlsxDriver({
      filePath: path.join(dir, 'conformance.xlsx'),
      backupDir: path.join(dir, 'backups'),
      maxBackups: 2,
    }),
    watchExternalChanges: false,
  });
  await store.boot();
  return wrap(new ExcelRepositories(store), config, async () => {
    await store.shutdown();
    await rm(dir, { recursive: true, force: true });
  });
}

const SCHEMA_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '../repos/sql/schema.sql');

/**
 * schema.sql split into statements. Naive on purpose — the file has no dollar-quoted
 * bodies, no semicolons inside strings and no functions, and a test below fails if it
 * ever grows one, rather than this silently mis-splitting.
 */
export async function schemaStatements(): Promise<string[]> {
  const sql = await readFile(SCHEMA_PATH, 'utf8');
  if (sql.includes('$$')) {
    throw new Error('schema.sql now contains a dollar-quoted body; this splitter cannot handle it');
  }
  return sql
    .split(/;\s*\r?\n/)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
}

/**
 * pg-mem stands in for a server when there is not one.
 *
 * What it proves: every statement the adapter issues is valid SQL against the real DDL,
 * the column lists line up, the WHERE clauses select what they claim to, and a Postgres
 * row decodes back into the same domain object the workbook produces.
 *
 * What it does not prove: isolation, locking, or anything else that needs two connections
 * at once — its pg adapter does not implement BEGIN/ROLLBACK, so the rollback below is a
 * snapshot restore. Point DATABASE_URL at a real server to check those; the same lane
 * then runs against it unchanged.
 */
async function memorySqlClient(): Promise<{ client: SqlClient; close: () => Promise<void> }> {
  const { newDb, DataType } = await import('pg-mem');
  const db = newDb();
  db.registerExtension('pgcrypto', () => undefined);
  db.public.registerFunction({
    name: 'gen_random_uuid',
    returns: DataType.uuid,
    implementation: () => randomUUID(),
    impure: true,
  });

  for (const statement of await schemaStatements()) {
    // The full-text index needs to_tsvector, which pg-mem has no implementation for. It
    // is a performance structure; nothing the adapter does reads through it.
    if (/USING gin/i.test(statement)) continue;
    db.public.none(`${statement};`);
  }

  const { Pool } = db.adapters.createPg() as { Pool: new () => { query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } };
  const pool = new Pool();

  // Transactions are serialised: a snapshot restore would otherwise undo a sibling
  // transaction's writes as well as its own. A real server takes row locks instead,
  // which is what the live lane exercises.
  let tail: Promise<unknown> = Promise.resolve();

  const client: SqlClient = {
    async query<T = Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const result = await pool.query(text, params);
      return { rows: result.rows as T[] };
    },
    transaction<T>(job: (inner: SqlClient) => Promise<T>): Promise<T> {
      const run = tail.then(async () => {
        const snapshot = db.backup();
        try {
          return await job(client);
        } catch (error) {
          snapshot.restore();
          throw error;
        }
      });
      tail = run.catch(() => undefined);
      return run;
    },
  };

  return { client, close: () => pool.end() };
}

async function liveSqlClient(url: string): Promise<{ client: SqlClient; close: () => Promise<void> }> {
  const { createPgClient } = await import('../repos/sql/pg-client.js');
  const client = await createPgClient({ connectionString: url });
  // A fresh schema per run, so the suite never inherits another run's rows.
  await client.query('DROP SCHEMA IF EXISTS public CASCADE');
  await client.query('CREATE SCHEMA public');
  for (const statement of await schemaStatements()) {
    await client.query(statement);
  }
  return { client, close: () => client.end() };
}

export const LIVE_DATABASE_URL = process.env.CONFORMANCE_DATABASE_URL ?? process.env.DATABASE_URL;

async function openSql(): Promise<OpenAdapter> {
  const config = testConfig();
  const { client, close } = LIVE_DATABASE_URL ? await liveSqlClient(LIVE_DATABASE_URL) : await memorySqlClient();
  return wrap(new SqlRepositories(client), config, close);
}

/**
 * The .xlsx lane is opt-in. Every write on it waits for the debounced flush to land, so
 * one pass costs about two seconds per test where the other lanes cost a tenth of that,
 * and the pre-commit hook runs this suite. It is the same repository code as the memory
 * lane with a file underneath, and what the file itself does to a value is already
 * covered by overflow.test.ts and codec.test.ts — so it earns its keep before a release
 * rather than before every commit:
 *
 *     CONFORMANCE_XLSX=1 npm run test
 */
export const XLSX_LANE_ENABLED = process.env.CONFORMANCE_XLSX === '1';

export const LANES: Lane[] = [
  { name: 'memory', detail: 'ExcelRepositories over MemoryDriver', open: openMemoryExcel },
  ...(XLSX_LANE_ENABLED
    ? [{ name: 'excel', detail: 'ExcelRepositories over LocalXlsxDriver (real .xlsx)', open: openFileExcel }]
    : []),
  {
    name: 'sql',
    detail: LIVE_DATABASE_URL ? `SqlRepositories over ${redact(LIVE_DATABASE_URL)}` : 'SqlRepositories over pg-mem',
    open: openSql,
  },
];

function redact(url: string): string {
  return url.replace(/\/\/[^@]*@/, '//***@');
}
