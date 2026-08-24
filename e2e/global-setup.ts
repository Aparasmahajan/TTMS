import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { e2eWorkbook } from './workbook';

/**
 * Re-seeds the suite's workbook before the run.
 *
 * The seeder is deterministic (fixed seed `20260101`), so every run starts from exactly
 * the same 180 issues, and a spec can assert on OPS-1 by name. It runs *before* the web
 * server starts, because the server loads the whole workbook into memory at boot.
 *
 * `E2E_WORKBOOK` moves the file; see ./workbook.ts for why that matters on a synced disk.
 */
export default function globalSetup(): void {
  const root = path.resolve(__dirname, '..');
  const { workbookPath, backupDir } = e2eWorkbook();

  /**
   * `E2E_SKIP_SEED=1` runs against the workbook as it stands.
   *
   * For one situation only: running the suite a file at a time, where seeding once and reusing
   * it is the difference between minutes and tens of minutes. The specs assume a freshly seeded
   * workbook — they assert on OPS-4 by name — so a chunked run has to start from a real seed and
   * accept that a chunk which fails halfway may leave the next one looking at changed data.
   * Never set it for a full run, and never in CI.
   */
  if (process.env.E2E_SKIP_SEED === '1') {
    console.log(`Reusing the existing workbook at ${workbookPath} (E2E_SKIP_SEED=1)`);
    return;
  }

  console.log(`Seeding the end-to-end workbook at ${workbookPath}`);

  execFileSync('npx', ['tsx', 'packages/core/src/scripts/seed.ts', '--force'], {
    cwd: root,
    shell: true,
    stdio: 'inherit',
    env: {
      ...process.env,
      WORKBOOK_PATH: workbookPath,
      BACKUP_DIR: backupDir,
      JWT_SECRET: 'e2e-secret-not-for-production-0123456789',
    },
  });
}
