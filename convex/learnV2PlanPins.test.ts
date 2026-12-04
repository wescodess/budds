// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

test('all plan pin creation and activation routes use the shared writer', () => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const callers: Record<string, number> = {}
  const writers: Record<string, number> = {}
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) continue
    const path = join(entry.parentPath, entry.name)
    const file = relative(root, path).split(sep).join('/')
    const source = readFileSync(path, 'utf8')
    const writes = source.match(/\.insert\(['"]learnPlanWorkPins['"]/g)?.length ?? 0
    if (writes) writers[file] = writes
    if (file === 'lib/learnV2PlanPins.ts') continue
    const calls = source.match(/\b(?:insertLearnPinnedAssessment|retainLearnAssessmentPlanPin)\s*\(/g)?.length ?? 0
    if (calls) callers[file] = calls
  }
  expect(writers).toEqual({ 'lib/learnV2PlanPins.ts': 1 })
  expect(callers).toEqual({
    'lib/learnV2Measurement.ts': 1,
    'lib/learnV2MeasurementDueWork.ts': 2,
    'lib/learnV2LegacyCarries.ts': 1,
    'lib/learnV2SessionApplication.ts': 1,
    'lib/learnV2DelayedDelivery.ts': 2,
    'lib/learnV2AssessmentDelivery.ts': 1,
  })
})
