import path from 'node:path';

/**
 * Where the end-to-end suite keeps its workbook.
 *
 * Defaults to `data/e2e.xlsx`, beside the one you develop against but separate from it, so the
 * suite can create, transition and delete freely. `E2E_WORKBOOK` moves it, and on some machines
 * that is the difference between a three-minute run and an unusable one: every mutation in this
 * product ends in a synchronous flush of the whole file, and if that file sits inside a synced
 * directory — OneDrive, Dropbox, a network share — each flush waits for the sync client. Seeding
 * alone took seven minutes that way.
 *
 *     E2E_WORKBOOK=%TEMP%\ttms-e2e.xlsx npm run test:e2e
 *
 * The backup directory follows the workbook, because the driver writes one backup per flush and
 * those are the same writes.
 */
export function e2eWorkbook(): { workbookPath: string; backupDir: string } {
  const fromEnv = process.env.E2E_WORKBOOK;
  const workbookPath = fromEnv
    ? path.resolve(fromEnv)
    : path.resolve(__dirname, '..', 'data/e2e.xlsx');

  return {
    workbookPath,
    backupDir: path.join(path.dirname(workbookPath), `${path.basename(workbookPath, '.xlsx')}-backups`),
  };
}
