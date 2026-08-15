import { loadConfig } from '../config.js';
import { LocalXlsxDriver } from '../workbook/local-xlsx-driver.js';
import { WorkbookStore } from '../workbook/store.js';
import { formatDoctorReport, runDoctor } from './doctor-checks.js';

/** `npm run doctor` — scans the workbook and reports violations. Exit 1 on any error. */
async function main(): Promise<void> {
  const config = loadConfig();
  const store = new WorkbookStore({
    driver: new LocalXlsxDriver({
      filePath: config.workbookPath,
      backupDir: config.backupDir,
      maxBackups: config.maxBackups,
    }),
    watchExternalChanges: false,
  });

  await store.boot();
  const report = runDoctor(store);
  await store.shutdown();

  console.log(formatDoctorReport(report));
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  }
  process.exit(report.ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
