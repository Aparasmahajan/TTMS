import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

/**
 * The phase-two proof (§14.10): the front end, unchanged, against a Prism mock of
 * `contracts/openapi.yaml`.
 *
 *     npm run test:mock
 *
 * Separate from `playwright.config.ts` on purpose. This config needs the network (Prism is
 * fetched with npx, not vendored), it runs a dev server rather than the production build
 * the main suite serves, and it must not be part of the commit gate — a contract mock going
 * unreachable is not a reason to fail someone's commit.
 *
 * Three things make the proof mean something:
 *
 * - **No application code changes.** The only difference from a normal run is the value of
 *   `API_BASE_URL`, which is what §14.10 asks: one variable, pointed elsewhere.
 * - **The mock is generated from the frozen contract**, not hand-written, so what the front
 *   end is talking to is exactly what the document promises — and what the Java service
 *   will be generated from.
 * - **The bearer token is the contract's own scheme.** Prism enforces the spec's
 *   `bearerAuth`, and a mock has no login to issue a real session, so the browser context
 *   presents a token the way any client of the Java service would. Nothing about the app
 *   is stubbed to make this pass.
 *
 * Prism serves the operations at the root rather than under `/api/v1`, because the server
 * entry in the document is a relative URL. That is why `API_BASE_URL` here has no path.
 */

const APP_PORT = Number(process.env.MOCK_APP_PORT ?? 3200);
const MOCK_PORT = Number(process.env.MOCK_API_PORT ?? 4010);
const MOCK_URL = `http://127.0.0.1:${MOCK_PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: /prism-mock\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],

  use: {
    baseURL: `http://127.0.0.1:${APP_PORT}`,
    // Prism enforces the document's bearerAuth scheme; a mock issues no session of its own.
    extraHTTPHeaders: { authorization: 'Bearer mock-session-token' },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],

  webServer: [
    {
      command: `npx --yes @stoplight/prism-cli@5 mock contracts/openapi.yaml -p ${MOCK_PORT} --cors`,
      url: `${MOCK_URL}/me`,
      reuseExistingServer: true,
      timeout: 180_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      // A dev server, not `npm start`: the base URL is a build-time inline, and rebuilding
      // the production bundle for this proof would overwrite the one the main suite serves.
      command: `npx next dev -p ${APP_PORT}`,
      cwd: path.resolve(__dirname, 'apps/web'),
      url: `http://127.0.0.1:${APP_PORT}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        API_BASE_URL: MOCK_URL,
        WORKBOOK_PATH: path.resolve(__dirname, 'data/mock-proof.xlsx'),
        BACKUP_DIR: path.resolve(__dirname, 'data/mock-proof-backups'),
        JWT_SECRET: 'mock-proof-secret-not-for-production-0123456789',
      },
    },
  ],
});
