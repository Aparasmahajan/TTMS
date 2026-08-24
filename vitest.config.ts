import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  // The app's tsconfig leaves JSX to Next; the test runner has to be told directly.
  esbuild: { jsx: 'automatic' },
  resolve: {
    // Array form, and order matters: the workspace packages must be matched before the
    // bare `@/` alias the web app uses for its own files.
    alias: [
      { find: '@ttms/shared', replacement: path.resolve(__dirname, 'packages/shared/src/index.ts') },
      { find: '@ttms/core', replacement: path.resolve(__dirname, 'packages/core/src/index.ts') },
      { find: /^@\//, replacement: `${path.resolve(__dirname, 'apps/web')}/` },
    ],
  },
  test: {
    /**
     * Node by default, because most of the suite is the workbook and the pure modules.
     * Component tests opt into a DOM with `// @vitest-environment jsdom` at the top of
     * the file — the environment is a property of the test, not of the whole run.
     */
    environment: 'node',
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts', 'apps/**/*.test.tsx'],
    exclude: ['**/node_modules/**', '**/.next/**', 'e2e/**'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
  },
});
