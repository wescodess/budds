import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, test } from 'vitest'
import {
  LEARN_V2_BETA_UNIT_DEDICATED,
  LEARN_V2_BETA_UNIT_EXCLUDES,
  LEARN_V2_BETA_UNIT_PARTITIONS,
  POST_SEAL_TEST_FILE,
  TODAY_POINTERS_SLICES,
  TODAY_POINTERS_TEST_FILE,
  getTodayPointersSlice,
  matchTodayPointersSlices,
  resolveLearnV2BetaUnitPartitions,
  resolveLearnV2BetaUnitScope,
} from '../scripts/ci-test-partitions.mjs'
import {
  ordinaryParitySuites,
  ordinaryRegistrationSuite,
} from '../tests/support/ordinary-parity-inventory'

const execFileAsync = promisify(execFile)
const ROOT = resolve(import.meta.dirname, '..')
const WORKFLOW_PATH = join(ROOT, '.github/workflows/test.yml')
const VITEST_CLI = join(ROOT, 'node_modules/vitest/vitest.mjs')

interface VitestListedCase {
  file: string
  name: string
}

interface WorkflowJobBlock {
  id: string
  body: string
  name: string | null
  ifCondition: string | null
  needs: string[]
}

function parseWorkflowJobs(yamlText: string): Map<string, WorkflowJobBlock> {
  const lines = yamlText.split(/\r?\n/u)
  const jobsStart = lines.findIndex(line => /^jobs:\s*$/u.test(line))
  if (jobsStart === -1) throw new Error('Could not locate top-level jobs: block in workflow')

  const jobStarts: Array<{ id: string, line: number }> = []
  for (let i = jobsStart + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\S/u.test(line) && !line.startsWith('#')) break
    const match = /^ {2}([a-z0-9-]+):[ \t]*$/u.exec(line)
    if (match) jobStarts.push({ id: match[1]!, line: i })
  }

  const jobs = new Map<string, WorkflowJobBlock>()
  for (let idx = 0; idx < jobStarts.length; idx++) {
    const { id, line: startLine } = jobStarts[idx]!
    const endLine = idx + 1 < jobStarts.length ? jobStarts[idx + 1]!.line : lines.length
    const body = lines.slice(startLine + 1, endLine).join('\n')
    const nameMatch = /^ {4}name:[ \t]*(.+?)[ \t]*$/mu.exec(body)
    const ifMatch = /^ {4}if:[ \t]*(.+?)[ \t]*$/mu.exec(body)

    const needs: string[] = []
    const inlineNeeds = /^ {4}needs:[ \t]*(\S[^\n]*?)[ \t]*$/mu.exec(body)
    if (inlineNeeds) {
      const raw = inlineNeeds[1]!.trim()
      if (raw.startsWith('[') && raw.endsWith(']')) {
        needs.push(...raw.slice(1, -1).split(',').map(item => item.trim()).filter(Boolean))
      } else if (raw.length > 0) {
        needs.push(raw)
      }
    } else {
      const blockNeeds = /^ {4}needs:[ \t]*\n((?: {6}- [a-z0-9-]+[ \t]*\n?)+)/mu.exec(body)
      if (blockNeeds) {
        for (const itemLine of blockNeeds[1]!.split('\n')) {
          const itemMatch = /^[ \t]*-[ \t]*([a-z0-9-]+)[ \t]*$/u.exec(itemLine)
          if (itemMatch) needs.push(itemMatch[1]!)
        }
      }
    }

    jobs.set(id, {
      id,
      body,
      name: nameMatch ? nameMatch[1]! : null,
      ifCondition: ifMatch ? ifMatch[1]! : null,
      needs,
    })
  }

  return jobs
}

function multisetCounts(items: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1)
  }
  return counts
}

async function listVitestCases(file: string, pattern?: string): Promise<VitestListedCase[]> {
  const dir = await mkdtemp(join(tmpdir(), 'budds-vitest-list-'))
  const outPath = join(dir, 'cases.json')
  try {
    const args = [VITEST_CLI, 'list', '--json', outPath, file]
    if (pattern) args.push('-t', pattern)
    await execFileAsync(process.execPath, args, {
      cwd: ROOT,
      maxBuffer: 8 * 1024 * 1024,
    })
    return JSON.parse(await readFile(outPath, 'utf8')) as VitestListedCase[]
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('Today Pointers 3-slice manifest completeness', () => {
  test('every discovered Today Pointers test case (>=813) matches exactly one slice under Vitest -t without splitting describe blocks', async () => {
    const [allCases, slice0] = await Promise.all([
      listVitestCases(TODAY_POINTERS_TEST_FILE),
      listVitestCases(TODAY_POINTERS_TEST_FILE, TODAY_POINTERS_SLICES[0]!.pattern),
    ])
    const [slice1, slice2] = await Promise.all([
      listVitestCases(TODAY_POINTERS_TEST_FILE, TODAY_POINTERS_SLICES[1]!.pattern),
      listVitestCases(TODAY_POINTERS_TEST_FILE, TODAY_POINTERS_SLICES[2]!.pattern),
    ])
    const sliceLists = [slice0, slice1, slice2]

    expect(allCases.length).toBeGreaterThanOrEqual(813)

    const allNames = allCases.map(item => item.name)
    const regexPartition = matchTodayPointersSlices(allNames)
    expect(regexPartition.dropped).toEqual([])
    expect(regexPartition.duplicated).toEqual([])

    // Verify real Vitest `-t` output matches the manifest regex partition identically.
    TODAY_POINTERS_SLICES.forEach((slice, index) => {
      const vitestNames = sliceLists[index]!.map(item => item.name)
      expect(vitestNames.length).toBeGreaterThan(0)
      expect(multisetCounts(vitestNames)).toEqual(multisetCounts(regexPartition.bySlice[slice.id]!))
    })

    // Multiset completeness across the 3 real Vitest slices: zero drops, zero cross-slice duplicates.
    const combinedVitestNames = sliceLists.flat().map(item => item.name)
    expect(combinedVitestNames.length).toBe(allNames.length)
    expect(multisetCounts(combinedVitestNames)).toEqual(multisetCounts(allNames))

    // Every `describe` block's child tests must land in the exact same slice so
    // shared `beforeAll` fixtures are never split across parallel runners.
    const suiteToSlices = new Map<string, Set<string>>()
    TODAY_POINTERS_SLICES.forEach((slice, index) => {
      for (const item of sliceLists[index]!) {
        if (!item.name.includes(' > ')) continue
        const suiteName = item.name.slice(0, item.name.lastIndexOf(' > '))
        const seen = suiteToSlices.get(suiteName) ?? new Set<string>()
        seen.add(slice.id)
        suiteToSlices.set(suiteName, seen)
      }
    })
    expect(suiteToSlices.size).toBeGreaterThan(0)
    for (const [suiteName, slices] of suiteToSlices) {
      expect(slices.size, `describe block "${suiteName}" split across slices: ${[...slices].join(', ')}`).toBe(1)
    }
  }, 120_000)

  test('any newly added Today Pointers test name matches exactly one slice', () => {
    const syntheticCases = [
      'all expiry routes preserve new scenario with new change',
      'all expiry routes preserved without trailing space',
      'Today startable implies start and delivery for a new case',
      'Today startable implies start without trailing and',
      'A new uppercase test name',
      'Zebra test name',
      'a new lowercase test starting with a',
      'beta new test starting with b',
      'canvas new test starting with c',
      'delayed new test starting with d',
      'expiry new test starting with e',
      'four new tests starting with f',
      'zero new test starting with z',
      '0 numeric leading test',
      '99 numeric leading test',
      '$interpolated test title',
      '\'quoted\' test title',
      '_underscored test title',
      'über unicode test title',
      'nested describe block > child test one',
      'Nested Describe Block > child test two',
      '',
    ]

    const result = matchTodayPointersSlices(syntheticCases)
    expect(result.dropped).toEqual([])
    expect(result.duplicated).toEqual([])
    expect(Object.values(result.bySlice).reduce((sum, list) => sum + list.length, 0)).toBe(syntheticCases.length)

    // Lookup helper rejects unknown slice IDs loudly.
    expect(() => getTodayPointersSlice('unknown-slice')).toThrow(/Unknown Today Pointers slice/u)
  })
})

describe('Learn V2 beta gate partition and ordinary-parity inventory completeness', () => {
  test('duration partitions separate learnV2Separation and learnV2Measurement.e2e with zero drops or duplicates', () => {
    const scope = resolveLearnV2BetaUnitScope(ROOT)
    const { expectedFiles, excludedFiles, partitions } = resolveLearnV2BetaUnitPartitions(ROOT)

    expect(excludedFiles).toEqual([TODAY_POINTERS_TEST_FILE, POST_SEAL_TEST_FILE])
    expect(scope).toContain(TODAY_POINTERS_TEST_FILE)
    expect(scope).toContain(POST_SEAL_TEST_FILE)

    // Heavy suites must land on different parallel runners.
    expect(partitions.separation).toContain('convex/learnV2Separation.test.ts')
    expect(partitions.measurement).toContain('convex/learnV2Measurement.e2e.test.ts')
    expect(partitions.separation).not.toContain('convex/learnV2Measurement.e2e.test.ts')
    expect(partitions.measurement).not.toContain('convex/learnV2Separation.test.ts')
    expect(partitions.core).not.toContain('convex/learnV2Separation.test.ts')
    expect(partitions.core).not.toContain('convex/learnV2Measurement.e2e.test.ts')

    // Exact 1-to-1 coverage of all Learn V2 beta unit files.
    const assigned = LEARN_V2_BETA_UNIT_PARTITIONS.flatMap(name => partitions[name]!)
    expect(assigned.length).toBe(expectedFiles.length)
    expect(new Set(assigned).size).toBe(expectedFiles.length)
    expect([...assigned].sort()).toEqual([...expectedFiles].sort())

    // Every dedicated entry exists on disk.
    for (const files of Object.values(LEARN_V2_BETA_UNIT_DEDICATED)) {
      for (const file of files) {
        expect(existsSync(join(ROOT, file)), `missing ${file}`).toBe(true)
      }
    }
  })

  test('aggregate ordinary-parity inventory covers tests/support/ordinary-parity-setup.ts:24-33 across beta partitions and unit shards', () => {
    const setupSource = readFileSync(join(ROOT, 'tests/support/ordinary-parity-setup.ts'), 'utf8')
    expect(setupSource).toContain('if (project.config.testNamePattern) return')
    expect(setupSource).toContain('if (results.has(ordinaryRegistrationSuite) && !sharded)')

    const allParitySuites = [...ordinaryParitySuites.keys()]
    expect(allParitySuites).toContain(ordinaryRegistrationSuite)
    expect(allParitySuites.length).toBeGreaterThanOrEqual(8)

    // Every ordinary-parity suite must exist on disk and match vitest.config.ts includes (`convex/**`, `server/**`, or `shared/**`).
    const vitestConfig = readFileSync(join(ROOT, 'vitest.config.ts'), 'utf8')
    expect(vitestConfig).toContain('\'convex/**/*.test.ts\'')
    expect(vitestConfig).toContain('\'server/**/*.test.ts\'')
    expect(vitestConfig).toContain('\'shared/**/*.test.ts\'')
    for (const suite of allParitySuites) {
      expect(existsSync(join(ROOT, suite)), `ordinary-parity suite missing on disk: ${suite}`).toBe(true)
      expect(/^(convex|server|shared)\/.*\.test\.ts$/u.test(suite), `unexpected parity suite path: ${suite}`).toBe(true)
    }

    // No ordinary-parity suite may be excluded from `test-unit` or from `learn-v2-beta` long-contract excludes.
    for (const excluded of LEARN_V2_BETA_UNIT_EXCLUDES) {
      expect(ordinaryParitySuites.has(excluded), `excluded long-contract file is in ordinaryParitySuites: ${excluded}`).toBe(false)
    }

    // Every Learn V2 beta-scoped ordinary-parity suite must belong to exactly one beta unit partition.
    const betaScope = new Set(resolveLearnV2BetaUnitScope(ROOT))
    const { partitions } = resolveLearnV2BetaUnitPartitions(ROOT)
    const betaParitySuites = allParitySuites.filter(suite => betaScope.has(suite))
    expect(betaParitySuites.length).toBeGreaterThanOrEqual(4)

    for (const suite of betaParitySuites) {
      const owners = LEARN_V2_BETA_UNIT_PARTITIONS.filter(name => partitions[name]!.includes(suite))
      expect(owners, `ordinary-parity suite ${suite} must belong to exactly one beta unit partition`).toHaveLength(1)
    }

    // Verify `.github/workflows/test.yml` never excludes any ordinary-parity suite from `test-unit`,
    // runs all 4 unit shards, and never passes `-t` / `testNamePattern` to `test-unit` or `learn-v2-beta-unit`.
    const workflowText = readFileSync(WORKFLOW_PATH, 'utf8')
    const jobs = parseWorkflowJobs(workflowText)

    const testUnit = jobs.get('test-unit')!
    expect(testUnit).toBeDefined()
    expect(testUnit.body).toMatch(/shard:\s*\[1,\s*2,\s*3,\s*4\]/u)
    expect(testUnit.body).toContain('--shard=${{ matrix.shard }}/4')
    expect(testUnit.body).not.toMatch(/\s-t\s|--testNamePattern/u)
    for (const suite of allParitySuites) {
      const basename = suite.split('/').pop()!
      expect(testUnit.body, `test-unit must not exclude ordinary-parity suite ${suite}`).not.toContain(basename)
    }

    const betaUnit = jobs.get('learn-v2-beta-unit')!
    expect(betaUnit).toBeDefined()
    expect(betaUnit.body).not.toMatch(/\s-t\s|--testNamePattern|--shard/u)
  })
})

describe('Balanced CI workflow topology and aggregate gates', () => {
  test('independent test/build/beta/long-contract/browser jobs do not serialize on needs: quality', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const parallelRootJobs = [
      'security',
      'quality',
      'test-unit',
      'test',
      'build',
      'learn-v2-beta-unit',
      'learn-v2-beta-component',
      'learn-v2-beta-parity',
      'learn-v2-post-seal',
      'learn-v2-today-pointers-shards',
      'learn-v2-calendar',
      'learn-v2-browser-matrix',
      'learn-v2-browser',
    ]

    for (const jobId of parallelRootJobs) {
      const job = jobs.get(jobId)
      expect(job, `missing workflow job "${jobId}"`).toBeDefined()
      expect(job!.needs, `job "${jobId}" must not depend on quality`).not.toContain('quality')
    }
  })

  test('Today Pointers shards preserve --maxWorkers=1, manifest parity, and stable aggregate check name', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const shards = jobs.get('learn-v2-today-pointers-shards')!
    expect(shards).toBeDefined()
    expect(shards.body).toContain('fail-fast: false')
    expect(shards.body).toContain('node scripts/ci-test-partitions.mjs today-pointers-pattern')
    expect(shards.body).toContain('--maxWorkers=1')
    expect(shards.body).toContain(TODAY_POINTERS_TEST_FILE)

    const workflowSlices = [...shards.body.matchAll(/slice:\s*([a-z0-9-]+)/gu)].map(match => match[1]!)
    expect(workflowSlices).toEqual(TODAY_POINTERS_SLICES.map(slice => slice.id))

    const aggregate = jobs.get('learn-v2-today-pointers')!
    expect(aggregate).toBeDefined()
    expect(aggregate.name).toBe('Learn V2 long contracts (Today Pointers)')
    expect(aggregate.ifCondition).toBe('always()')
    expect(aggregate.needs).toEqual(['learn-v2-today-pointers-shards'])
    expect(aggregate.body).toContain('test "$SHARDS_RESULT" = \'success\'')
    expect(aggregate.body).not.toContain('skipped')

    const postSeal = jobs.get('learn-v2-post-seal')!
    expect(postSeal).toBeDefined()
    expect(postSeal.name).toBe('Learn V2 long contracts (Post-Seal Transitions)')
    expect(postSeal.body).toContain('--maxWorkers=1')
    expect(postSeal.body).toContain(POST_SEAL_TEST_FILE)
  })

  test('Learn V2 beta gate preserves head checkout, D1/parity coverage, and stable aggregate check name', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const betaUnit = jobs.get('learn-v2-beta-unit')!
    expect(betaUnit).toBeDefined()
    expect(betaUnit.body).toContain('fail-fast: false')
    expect(betaUnit.body).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}')
    expect(betaUnit.body).toContain('node scripts/ci-test-partitions.mjs run-beta-unit "${{ matrix.partition }}"')
    const partitionMatch = /partition:\s*\[([^\]]+)\]/u.exec(betaUnit.body)
    expect(partitionMatch).not.toBeNull()
    expect(partitionMatch![1]!.split(',').map(s => s.trim())).toEqual([...LEARN_V2_BETA_UNIT_PARTITIONS])

    const betaComponent = jobs.get('learn-v2-beta-component')!
    expect(betaComponent).toBeDefined()
    expect(betaComponent.body).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}')
    expect(betaComponent.body).toContain('pnpm test:learn-v2:component')

    const betaParity = jobs.get('learn-v2-beta-parity')!
    expect(betaParity).toBeDefined()
    expect(betaParity.body).toContain('fetch-depth: 0')
    expect(betaParity.body).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}')
    expect(betaParity.body).toContain('pnpm exec vitest run shared/ci-test-partitions.test.ts')
    expect(betaParity.body).toContain('tests/fixtures/c4-off-parity/d1.config.ts')
    expect(betaParity.body).toContain('node tests/capability-off-parity/gate.mjs check')
    expect(betaParity.body).toContain('node tests/capability-off-parity/gate.mjs sentinels')

    const betaGate = jobs.get('learn-v2-beta')!
    expect(betaGate).toBeDefined()
    expect(betaGate.name).toBe('Learn V2 beta gate')
    expect(betaGate.ifCondition).toBe('always()')
    expect(betaGate.needs).toEqual(['learn-v2-beta-unit', 'learn-v2-beta-component', 'learn-v2-beta-parity'])
    expect(betaGate.body).toContain('test "$UNIT_RESULT" = \'success\'')
    expect(betaGate.body).toContain('test "$COMPONENT_RESULT" = \'success\'')
    expect(betaGate.body).toContain('test "$PARITY_RESULT" = \'success\'')
    expect(betaGate.body).not.toContain('skipped')
  })

  test('CI gate (report) requires quality and every child/aggregate job, allowing skipped ONLY for burn-in', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const report = jobs.get('report')!
    expect(report).toBeDefined()
    expect(report.name).toBe('CI gate')
    expect(report.ifCondition).toBe('always()')

    const requiredJobs = [
      'security',
      'quality',
      'test-unit',
      'test',
      'build',
      'learn-v2-beta-unit',
      'learn-v2-beta-component',
      'learn-v2-beta-parity',
      'learn-v2-beta',
      'learn-v2-post-seal',
      'learn-v2-today-pointers-shards',
      'learn-v2-today-pointers',
      'learn-v2-calendar',
      'learn-v2-browser-matrix',
      'learn-v2-browser',
    ]
    for (const jobId of [...requiredJobs, 'burn-in']) {
      expect(report.needs, `CI gate must depend on "${jobId}"`).toContain(jobId)
    }

    // Only BURN_IN_RESULT may ever accept 'skipped'.
    const skippedLines = report.body.split('\n').filter(line => line.includes('skipped'))
    expect(skippedLines.length).toBe(1)
    expect(skippedLines[0]).toContain('BURN_IN_RESULT')

    // Every required job must have an explicit `= 'success'` check.
    const successChecks = [...report.body.matchAll(/test "\$([A-Z0-9_]+_RESULT)" = 'success'/gu)].map(m => m[1]!)
    expect(successChecks.length).toBe(requiredJobs.length)

    // Browser matrix must keep Chromium installation uncached (per CI design decision)
    // and feed the stable `Learn browser journeys` aggregate gate fail-closed.
    const browserMatrix = jobs.get('learn-v2-browser-matrix')!
    expect(browserMatrix).toBeDefined()
    expect(browserMatrix.body).toContain('fail-fast: false')
    expect(browserMatrix.body).toContain('suite: [projection, authority]')
    expect(browserMatrix.body).not.toContain('ms-playwright')

    const browser = jobs.get('learn-v2-browser')!
    expect(browser).toBeDefined()
    expect(browser.name).toBe('Learn browser journeys')
    expect(browser.ifCondition).toBe('always()')
    expect(browser.needs).toEqual(['learn-v2-browser-matrix'])
    expect(browser.body).toContain('test "$BROWSER_MATRIX_RESULT" = \'success\'')
    expect(browser.body).not.toContain('skipped')
  })
})
