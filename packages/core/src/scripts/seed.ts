import fs from 'node:fs/promises';
import { loadConfig } from '../config.js';
import { ExcelRepositories } from '../repos/excel/repositories.js';
import { LocalXlsxDriver } from '../workbook/local-xlsx-driver.js';
import { WorkbookStore } from '../workbook/store.js';
import { seedWorkbook, SEED_PASSWORD } from './seed-data.js';

/**
 * `npm run seed` — generates the demo workbook. Deterministic, so tests can rely on it.
 * Refuses to overwrite an existing workbook unless --force is passed.
 */
async function main(): Promise<void> {
  const force = process.argv.includes('--force');
  const config = loadConfig();

  const exists = await fs
    .access(config.workbookPath)
    .then(() => true)
    .catch(() => false);

  if (exists && !force) {
    console.error(
      `A workbook already exists at ${config.workbookPath}.\n` +
        'Pass --force to replace it (the previous file is copied into backups/ first).',
    );
    process.exit(1);
  }

  if (exists) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.mkdir(config.backupDir, { recursive: true });
    await fs.copyFile(config.workbookPath, `${config.backupDir}/pre-seed-${stamp}.xlsx`);
    await fs.rm(config.workbookPath, { force: true });
  }

  const store = new WorkbookStore({
    driver: new LocalXlsxDriver({
      filePath: config.workbookPath,
      backupDir: config.backupDir,
      maxBackups: config.maxBackups,
    }),
    watchExternalChanges: false,
  });
  await store.boot();

  const repos = new ExcelRepositories(store);
  const result = await seedWorkbook(repos);
  await store.shutdown();

  console.log(`\nSeeded ${config.workbookPath}`);
  console.log(`  tenants  ${result.tenants.length}`);
  console.log(`  issues   ${result.issueCount}`);
  console.log(`  comments ${result.commentCount}`);
  console.log('\nSign in with any of these (password: ' + SEED_PASSWORD + '):\n');
  for (const user of result.users.slice(0, 10)) {
    console.log(`  ${user.email.padEnd(42)} ${user.role.padEnd(14)} ${user.tenant}`);
  }
  console.log(
    '\nada.blomqvist@northwind.example exists in both organisations — sign in with it to see the tenant chooser.\n',
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
