import { defineConfig, devices } from '@playwright/test';
import { e2eWorkbook } from './e2e/workbook';

/**
 * End-to-end configuration (§2 Testing, §14.9).
 *
 * The suite runs against a **production build** on its own port, over its own workbook —
 * `data/e2e.xlsx`, re-seeded before every run — so it can create, transition and delete
 * freely without touching the workbook someone is developing against.
 *
 * Two things are deliberate and worth keeping:
 *
 * - **`workers: 1`.** Not a limitation of the tests: the whole architecture is one
 *   process owning one file through one write queue (see the README's single-writer
 *   constraint). Running the suite in parallel across workers would still hit one server,
 *   but the specs mutate shared seeded data, so serial is what keeps them independent.
 *   The parallelism that *matters* is inside `api-concurrency.spec.ts`, which fires 50
 *   simultaneous writes at the running server on purpose.
 * - **`reuseExistingServer` off in CI, on locally.** A stale dev server on the port would
 *   otherwise silently serve the wrong build. The other side of that convenience: a server left
 *   behind by an interrupted run is adopted silently, so check `netstat -ano | findstr :3100`
 *   before concluding the specs are at fault.
 *
 * `E2E_WORKBOOK` moves the workbook off `data/`, which matters on a synced disk — see
 * ./e2e/workbook.ts.
 */

const PORT = Number(process.env.E2E_PORT ?? 3100);
const { workbookPath, backupDir } = e2eWorkbook();

export default defineConfig({
  testDir: './e2e',
  // The §14.10 mock proof has its own configuration — it needs Prism and a dev server pointed
  // at it, so run under this one it would drive the wrong base URL and fail for the wrong
  // reason. `npm run test:mock`.
  testIgnore: /prism-mock\.spec\.ts/,
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],

  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  projects: [
    // Signs in once and saves the session; every other project starts authenticated.
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], storageState: 'e2e/.auth/admin.json' },
      dependencies: ['setup'],
      // Both exclusions have to be listed *here*: a project's `testIgnore` replaces the
      // top-level one rather than adding to it, which is how prism-mock.spec.ts kept running
      // under this configuration — and failing, because it needs the mock on 4010.
      testIgnore: [/auth\.setup\.ts/, /prism-mock\.spec\.ts/],
    },
  ],

  webServer: {
    // The build is a prerequisite, not part of the run: `npm run build` first.
    command: 'npm start',
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PORT: String(PORT),
      NODE_ENV: 'production',
      WORKBOOK_PATH: workbookPath,
      BACKUP_DIR: backupDir,
      JWT_SECRET: 'e2e-secret-not-for-production-0123456789',
    },
  },
});
