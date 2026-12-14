import { defineConfig, devices } from '@playwright/test'

// Playwright clears its output at startup. Keep the projection and authority
// invocations separate so the second cannot erase the first one's failed retry.
const suite = process.env.BUDDS_E2E_REAL_ADAPTIVE_CANVAS === 'true' ? 'authority' : 'learn'

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  // One Playwright worker per disposable local Convex stack prevents concurrent
  // SQLite/V8 query-latency spikes that cross the 1s local Convex timeout.
  // CI runs projection and authority suites on independent runners in parallel.
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  outputDir: `test-results/${suite}`,
  reporter: process.env.CI
    ? [['list'], ['html', { outputFolder: `playwright-report/${suite}`, open: 'never' }], ['json', { outputFile: `test-results/${suite}/results.json` }], ['./e2e/helpers/stack-diagnostics-reporter.ts']]
    : [['list'], ['./e2e/helpers/stack-diagnostics-reporter.ts']],
  use: { baseURL: process.env.BUDDS_E2E_BASE_URL ?? 'http://127.0.0.1:3102', trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  // Includes a complete build of the disposable application, before any test.
  // Replace the shell wrapper with node on POSIX so Playwright's SIGTERM waits
  // for scripts/e2e-stack.mjs cleanup (diagnostics flush + worktree removal).
  webServer: {
    command: process.platform === 'win32' ? 'node scripts/e2e-stack.mjs' : 'exec node scripts/e2e-stack.mjs',
    url: 'http://127.0.0.1:3102',
    timeout: 300_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 120_000 },
  },
})
