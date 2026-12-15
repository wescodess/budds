import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '#shared': fileURLToPath(new URL('./shared', import.meta.url)),
    },
  },
  test: {
    globalSetup: ['tests/support/ordinary-parity-setup.ts'],
    setupFiles: ['tests/support/adaptive-activation-configuration.ts'],
    include: ['convex/**/*.test.ts', 'server/**/*.test.ts', 'shared/**/*.test.ts', 'tests/sw-rights-exclusion.test.ts', 'tests/unit/**/*.test.ts', 'scripts/check-ignored-audit-advisories.test.mjs', 'scripts/design-capture.test.ts', 'scripts/design-ratchet.test.mjs', 'scripts/learn-v2-scorer-harness.test.ts', 'scripts/learn-v2-scorer-corpus.test.ts', 'scripts/learn-v2-measurement-report.test.ts'],
    environmentMatchGlobs: [
      ['convex/**', 'edge-runtime'],
      ['server/**', 'node'],
      ['shared/**', 'node'],
      ['tests/sw-rights-exclusion.test.ts', 'node'],
      ['tests/unit/**', 'node'],
      ['scripts/check-ignored-audit-advisories.test.mjs', 'node'],
      ['scripts/design-ratchet.test.mjs', 'node'],
    ],
  },
})
