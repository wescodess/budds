import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
  UNIT_TEST_EXCLUDES,
  UNIT_TEST_LONG_CONTRACT_EXCLUDES,
  UNIT_TEST_PARITY_GOLDENS_SHARD,
  UNIT_TEST_SHARD_COUNT,
  discoverUnitTestFiles,
  estimateUnitTestWeight,
  getTodayPointersSlice,
  matchTodayPointersSlices,
  packUnitTestShards,
  parseUnitShardIndex,
  resolveLearnV2BetaUnitPartitions,
  resolveLearnV2BetaUnitScope,
  resolveUnitTestExcludes,
  resolveUnitTestShards,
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

function countMatrixCombinations(jobBody: string): number {
  const inlineMatrix = /^ {8}[a-z0-9_-]+:\s*\[([^\]]+)\]/mu.exec(jobBody)
  if (inlineMatrix) {
    return inlineMatrix[1]!.split(',').map(item => item.trim()).filter(Boolean).length
  }
  const includeMatches = [...jobBody.matchAll(/^ {10}- [a-z0-9_-]+:/gmu)]
  if (includeMatches.length > 0) {
    return includeMatches.length
  }
  return 1
}

function extractReportRunScript(reportJobBody: string): string {
  const match = /^ {8}run: \|\n([\s\S]+)$/mu.exec(reportJobBody)
  if (!match) throw new Error('Could not extract report run script')
  return match[1]!
    .split('\n')
    .map(line => (line.startsWith('          ') ? line.slice(10) : line))
    .join('\n')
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

async function listVitestFiles(extraArgs: readonly string[] = []): Promise<string[]> {
  const { stdout } = await execFileAsync(process.execPath, [VITEST_CLI, 'list', '--filesOnly', ...extraArgs], {
    cwd: ROOT,
    maxBuffer: 8 * 1024 * 1024,
  })
  return stdout.trim().split(/\r?\n/u).filter(Boolean).sort()
}

describe('Weighted 3-way unit test shard balancer & combined-pipeline completeness', () => {
  test('exact 1-to-1 completeness across test-unit, learn-v2-beta-unit, and long-contract jobs with zero drops, duplicates, or skew', async () => {
    const vitestFiles = await listVitestFiles()
    const resolved = resolveUnitTestShards(ROOT)
    const betaScope = resolveLearnV2BetaUnitScope(ROOT)
    const betaResolved = resolveLearnV2BetaUnitPartitions(ROOT)

    expect(UNIT_TEST_SHARD_COUNT).toBe(3)
    expect(resolved.shardCount).toBe(UNIT_TEST_SHARD_COUNT)
    expect(UNIT_TEST_LONG_CONTRACT_EXCLUDES).toEqual([TODAY_POINTERS_TEST_FILE, POST_SEAL_TEST_FILE])
    expect(resolved.excludedFiles).toEqual([...UNIT_TEST_EXCLUDES])
    expect(resolved.excludedFiles).toEqual(resolveUnitTestExcludes(ROOT))
    expect(resolved.excludedFiles).toEqual([...new Set([TODAY_POINTERS_TEST_FILE, POST_SEAL_TEST_FILE, ...betaScope])].sort())

    // Dynamic discovery from vitest.config.ts must match real Vitest file discovery 1-to-1.
    expect(resolved.allConfigFiles).toEqual(vitestFiles)

    const excludeSet = new Set(resolved.excludedFiles)
    const expectedFromVitest = vitestFiles.filter(file => !excludeSet.has(file))
    expect(resolved.expectedFiles).toEqual(expectedFromVitest)

    // Verify all 3 unit shards are non-empty, disjoint, exclude deduplicated beta & long-contract files,
    // and cover every expected non-beta unit file.
    const assignedFiles: string[] = []
    const shardWeights: number[] = []
    for (let shard = 1; shard <= UNIT_TEST_SHARD_COUNT; shard++) {
      const entry = resolved.shards[shard]!
      expect(entry, `missing shard ${shard}`).toBeDefined()
      expect(entry.files.length).toBeGreaterThan(0)
      expect(entry.totalWeight).toBeGreaterThan(0)
      expect(entry.files).not.toContain(TODAY_POINTERS_TEST_FILE)
      expect(entry.files).not.toContain(POST_SEAL_TEST_FILE)
      expect(entry.files).not.toContain('convex/learnV2Measurement.e2e.test.ts')
      expect(entry.files).not.toContain('convex/learnV2Separation.test.ts')
      assignedFiles.push(...entry.files)
      shardWeights.push(entry.totalWeight)
    }

    expect(assignedFiles.length).toBe(expectedFromVitest.length)
    expect(new Set(assignedFiles).size).toBe(expectedFromVitest.length)
    expect([...assignedFiles].sort()).toEqual(expectedFromVitest)

    // Mathematical 100% union coverage across the combined mandatory pipeline:
    // union(test-unit shards, learn-v2-beta-unit partitions, long-contract jobs) === vitestFiles
    // with ZERO dropped files and ZERO duplicate executions across runners.
    const betaAssignedFiles = LEARN_V2_BETA_UNIT_PARTITIONS.flatMap(name => betaResolved.partitions[name]!)
    const longContractFiles = [...UNIT_TEST_LONG_CONTRACT_EXCLUDES]
    const unitSet = new Set(assignedFiles)
    const betaSet = new Set(betaAssignedFiles)
    const longContractSet = new Set(longContractFiles)

    for (const file of betaAssignedFiles) {
      expect(unitSet.has(file), `beta unit file "${file}" duplicated in test-unit`).toBe(false)
      expect(longContractSet.has(file), `beta unit file "${file}" duplicated in long-contract jobs`).toBe(false)
    }
    for (const file of longContractFiles) {
      expect(unitSet.has(file), `long-contract file "${file}" duplicated in test-unit`).toBe(false)
      expect(betaSet.has(file), `long-contract file "${file}" duplicated in learn-v2-beta-unit`).toBe(false)
    }

    const combinedPipelineFiles = [...assignedFiles, ...betaAssignedFiles, ...longContractFiles]
    expect(combinedPipelineFiles.length).toBe(vitestFiles.length)
    expect(new Set(combinedPipelineFiles).size).toBe(vitestFiles.length)
    expect([...combinedPipelineFiles].sort()).toEqual(vitestFiles)

    // The heaviest remaining single-file suite (`learn-v2-scorer-harness`) must not sit on
    // the parity-goldens shard (`UNIT_TEST_PARITY_GOLDENS_SHARD`) so pinned golden replay
    // never extends the critical path.
    const scorerOwner = Object.values(resolved.shards).find(
      shard => shard.files.includes('scripts/learn-v2-scorer-harness.test.ts'),
    )?.shard
    expect(scorerOwner).toBeDefined()
    expect(scorerOwner).not.toBe(UNIT_TEST_PARITY_GOLDENS_SHARD)

    // Balanced total weight across all 3 shards (no single shard grossly skewed).
    const minWeight = Math.min(...shardWeights)
    const maxWeight = Math.max(...shardWeights)
    expect(maxWeight / minWeight).toBeLessThanOrEqual(1.25)

    // Deterministic across repeated invocations.
    expect(resolveUnitTestShards(ROOT)).toEqual(resolved)

    // Passing `--shard=1/1` with shard 1's explicit file list runs 100% of those files in Vitest.
    const shard1VitestList = await listVitestFiles(['--shard=1/1', ...resolved.shards[1]!.files])
    expect(shard1VitestList).toEqual([...resolved.shards[1]!.files].sort())
  }, 60_000)

  test('newly added synthetic unit test files are automatically discovered and balanced without manifest edits', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'budds-unit-shards-'))
    try {
      await mkdir(join(tempRoot, 'convex'), { recursive: true })
      await mkdir(join(tempRoot, 'shared'), { recursive: true })
      await mkdir(join(tempRoot, 'scripts'), { recursive: true })

      await writeFile(
        join(tempRoot, 'package.json'),
        JSON.stringify({
          scripts: {
            'test:learn-v2:unit': 'vitest run convex/learnV2*.test.ts',
          },
        }, null, 2),
      )

      await writeFile(
        join(tempRoot, 'vitest.config.ts'),
        `import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    // comment with /* glob */ mention
    include: ['convex/**/*.test.ts', 'shared/**/*.test.ts', 'scripts/custom.test.mjs'],
  },
})
`,
      )

      const syntheticFiles = [
        'convex/alpha.test.ts',
        'convex/beta.test.ts',
        'convex/learnV2NewBeta.test.ts',
        'convex/learnV2TodayPointers.test.ts',
        'convex/learnV2PostSealTransitions.test.ts',
        'convex/brandNewFeature.test.ts',
        'shared/gamma.test.ts',
        'shared/delta.test.ts',
        'scripts/custom.test.mjs',
      ]
      for (const rel of syntheticFiles) {
        await writeFile(join(tempRoot, rel), `// ${rel}\n`.repeat(rel.includes('brandNewFeature') ? 4000 : 10))
      }

      const discovered = discoverUnitTestFiles(tempRoot)
      expect(discovered).toEqual([...syntheticFiles].sort())

      const resolved = resolveUnitTestShards(tempRoot, { measuredWeights: {} })
      expect(resolved.expectedFiles).not.toContain(TODAY_POINTERS_TEST_FILE)
      expect(resolved.expectedFiles).not.toContain(POST_SEAL_TEST_FILE)
      expect(resolved.expectedFiles).not.toContain('convex/learnV2NewBeta.test.ts')
      expect(resolved.expectedFiles).toContain('convex/brandNewFeature.test.ts')

      // Fallback byte-size weighting gives larger synthetic files a higher positive weight.
      expect(estimateUnitTestWeight('convex/brandNewFeature.test.ts', tempRoot, {}))
        .toBeGreaterThan(estimateUnitTestWeight('convex/alpha.test.ts', tempRoot, {}))

      const allAssigned = Object.values(resolved.shards).flatMap(shard => shard.files)
      expect(allAssigned.sort()).toEqual(resolved.expectedFiles)
      expect(allAssigned).toContain('convex/brandNewFeature.test.ts')

      // Combined synthetic union covers 100% of discovered files.
      const betaScope = resolveLearnV2BetaUnitScope(tempRoot)
      expect([...new Set([...allAssigned, ...betaScope])].sort()).toEqual(discovered)
    } finally {
      await rm(tempRoot, { recursive: true, force: true })
    }
  })

  test('LPT bin packer balances skewed weights deterministically and validates shard indices', () => {
    const packed = packUnitTestShards([
      { file: 'a.test.ts', weight: 100 },
      { file: 'b.test.ts', weight: 95 },
      { file: 'c.test.ts', weight: 90 },
      { file: 'd.test.ts', weight: 50 },
      { file: 'e.test.ts', weight: 45 },
      { file: 'f.test.ts', weight: 10 },
      { file: 'g.test.ts', weight: 10 },
      { file: 'h.test.ts', weight: 10 },
    ], 4)

    expect(packed[1]!.totalWeight).toBe(100)
    expect(packed[2]!.totalWeight).toBe(105)
    expect(packed[3]!.totalWeight).toBe(100)
    expect(packed[4]!.totalWeight).toBe(105)

    expect(parseUnitShardIndex(1)).toBe(1)
    expect(parseUnitShardIndex('3')).toBe(3)
    expect(() => parseUnitShardIndex(0)).toThrow(/Invalid unit shard/u)
    expect(() => parseUnitShardIndex(4)).toThrow(/Invalid unit shard/u)
    expect(() => parseUnitShardIndex('1abc')).toThrow(/Invalid unit shard/u)
    expect(() => parseUnitShardIndex('1.5')).toThrow(/Invalid unit shard/u)
    expect(() => parseUnitShardIndex('')).toThrow(/Invalid unit shard/u)
  })
})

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

  test('aggregate ordinary-parity inventory covers tests/support/ordinary-parity-setup.ts:24-33 across beta partitions and weighted unit shards', () => {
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

    // No ordinary-parity suite may be excluded into long-contract-only jobs.
    for (const excluded of LEARN_V2_BETA_UNIT_EXCLUDES) {
      expect(ordinaryParitySuites.has(excluded), `excluded long-contract file is in ordinaryParitySuites: ${excluded}`).toBe(false)
    }

    const unitShards = resolveUnitTestShards(ROOT)
    const betaScope = new Set(resolveLearnV2BetaUnitScope(ROOT))
    const { partitions } = resolveLearnV2BetaUnitPartitions(ROOT)

    const nonBetaParitySuites = allParitySuites.filter(suite => !betaScope.has(suite))
    const betaParitySuites = allParitySuites.filter(suite => betaScope.has(suite))
    expect(nonBetaParitySuites).toContain(ordinaryRegistrationSuite)
    expect(nonBetaParitySuites.length).toBeGreaterThanOrEqual(4)
    expect(betaParitySuites.length).toBeGreaterThanOrEqual(4)

    // Every non-beta ordinary-parity suite must belong to exactly one weighted unit shard.
    for (const suite of nonBetaParitySuites) {
      const unitOwners = Object.values(unitShards.shards).filter(shard => shard.files.includes(suite))
      expect(unitOwners, `non-beta ordinary-parity suite ${suite} must belong to exactly one weighted unit shard`).toHaveLength(1)
    }

    // Every Learn V2 beta-scoped ordinary-parity suite must belong to exactly one beta unit partition.
    for (const suite of betaParitySuites) {
      const betaOwners = LEARN_V2_BETA_UNIT_PARTITIONS.filter(name => partitions[name]!.includes(suite))
      expect(betaOwners, `beta ordinary-parity suite ${suite} must belong to exactly one beta unit partition`).toHaveLength(1)
    }

    // Combined across the co-scheduled mandatory unit runners (`test-unit` + `learn-v2-beta-unit`),
    // every ordinary-parity suite executes in exactly one runner with zero drops or duplicates.
    for (const suite of allParitySuites) {
      const unitOwners = Object.values(unitShards.shards).filter(shard => shard.files.includes(suite)).length
      const betaOwners = LEARN_V2_BETA_UNIT_PARTITIONS.filter(name => partitions[name]!.includes(suite)).length
      expect(unitOwners + betaOwners, `ordinary-parity suite ${suite} must belong to exactly one mandatory unit runner`).toBe(1)
    }

    // Verify `.github/workflows/test.yml` runs all 3 weighted unit shards via `run-unit-shard`,
    // runs pinned parity golden verification on shard 3 (`UNIT_TEST_PARITY_GOLDENS_SHARD`),
    // never passes `-t` / `testNamePattern`, and co-schedules `learn-v2-beta-unit` under the
    // exact same `needs`/`if` gate and default checkout ref.
    const workflowText = readFileSync(WORKFLOW_PATH, 'utf8')
    const jobs = parseWorkflowJobs(workflowText)

    const testUnit = jobs.get('test-unit')!
    expect(testUnit).toBeDefined()
    expect(testUnit.name).toBe('Test (unit ${{ matrix.shard }}/3)')
    expect(testUnit.body).toMatch(/shard:\s*\[1,\s*2,\s*3\]/u)
    expect(testUnit.body).toContain('node scripts/ci-test-partitions.mjs run-unit-shard "${{ matrix.shard }}"')
    expect(testUnit.body).toContain('fetch-depth: 0')
    expect(testUnit.body).toContain(`if: matrix.shard == ${UNIT_TEST_PARITY_GOLDENS_SHARD}`)
    expect(testUnit.body).toContain('node scripts/verify-learn-v2-parity-goldens.mjs')
    expect(testUnit.body).not.toMatch(/\s-t\s|--testNamePattern/u)

    const betaUnit = jobs.get('learn-v2-beta-unit')!
    expect(betaUnit).toBeDefined()
    expect(betaUnit.needs).toEqual(testUnit.needs)
    expect(betaUnit.ifCondition).toBe(testUnit.ifCondition)
    expect(betaUnit.body).not.toMatch(/^\s*ref:/mu)
    expect(betaUnit.body).not.toMatch(/\s-t\s|--testNamePattern|--shard/u)

    const postSealCal = jobs.get('learn-v2-post-seal-calendar')!
    const todayShards = jobs.get('learn-v2-today-pointers-shards')!
    expect(postSealCal.needs).toEqual(testUnit.needs)
    expect(postSealCal.ifCondition).toBe(testUnit.ifCondition)
    expect(todayShards.needs).toEqual(testUnit.needs)
    expect(todayShards.ifCondition).toBe(testUnit.ifCondition)
  })
})

describe('Balanced CI workflow topology, <= 17 leaf-job cap, and branch-protection-safe inert-doc fast path', () => {
  test('never uses workflow-level paths-ignore and caps concurrent leaf jobs at <= 17', () => {
    const workflowText = readFileSync(WORKFLOW_PATH, 'utf8')
    // Live branch protection requires `CI gate` on every PR: workflow-level path filters must never exist.
    expect(workflowText).not.toMatch(/^\s*paths-ignore:/mu)
    expect(workflowText).not.toMatch(/^\s*paths:/mu)

    const jobs = parseWorkflowJobs(workflowText)

    const stage1LeafJobs = [
      'quality',
      'test-unit',
      'test',
      'build',
      'learn-v2-beta-unit',
      'learn-v2-beta-component-parity',
      'learn-v2-post-seal-calendar',
      'learn-v2-today-pointers-shards',
      'learn-v2-browser-matrix',
    ]

    let stage1RunnerCount = 0
    for (const jobId of stage1LeafJobs) {
      const job = jobs.get(jobId)
      expect(job, `missing workflow job "${jobId}"`).toBeDefined()
      expect(job!.needs, `job "${jobId}" must not depend on quality`).not.toContain('quality')
      expect(job!.needs, `job "${jobId}" must depend on classify`).toEqual(['classify'])
      expect(job!.ifCondition).toBe('needs.classify.result == \'success\' && needs.classify.outputs.inert_docs_only != \'true\'')
      stage1RunnerCount += countMatrixCombinations(job!.body)
    }

    // Security runs unconditionally alongside classify (never gated on inert_docs_only).
    const security = jobs.get('security')!
    expect(security).toBeDefined()
    expect(security.needs).toEqual([])
    expect(security.ifCondition).toBeNull()

    const classify = jobs.get('classify')!
    expect(classify).toBeDefined()
    expect(classify.needs).toEqual([])
    expect(classify.body).toContain('timeout-minutes: 5')
    expect(classify.body).toContain('node scripts/ci-change-scope.mjs')
    expect(classify.body).toContain('inert_docs_only: ${{ steps.scope.outputs.inert_docs_only }}')
    expect(classify.body).toContain('PARITY_REQUIRE_EFFORT: ${{ contains(github.event.pull_request.labels.*.name, \'learn-dark-merge\') }}')
    const workflowRaw = readFileSync(WORKFLOW_PATH, 'utf8')
    expect(workflowRaw).toMatch(/types:\s*\[[^\]]*synchronize[^\]]*labeled[^\]]*unlabeled[^\]]*\]/u)

    // Strictly <= 17 concurrent leaf jobs (16 Stage-1 fan-out + 1 security).
    expect(stage1RunnerCount).toBeLessThanOrEqual(16)
    expect(stage1RunnerCount + 1).toBeLessThanOrEqual(17)
  })

  test('consolidated test, beta component+parity, and post-seal+calendar jobs preserve every check intact', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const combinedTest = jobs.get('test')!
    expect(combinedTest).toBeDefined()
    expect(combinedTest.body).toContain('pnpm test:component')
    expect(combinedTest.body).toContain('pnpm test:component:audio')
    expect(combinedTest.body).toContain('node scripts/validate-env.mjs audio-workflow --strict')
    expect(combinedTest.body).toContain('pnpm audio:workflow:typecheck')
    expect(combinedTest.body).toContain('pnpm audio:workflow:test')
    expect(combinedTest.body).toContain('pnpm --dir workers/audio-overview audit')
    expect(combinedTest.body).toContain('workers/audio-overview exec wrangler deploy --dry-run')
    expect(combinedTest.body).toContain('--manifest workers/audio-overview/package.json')
    expect(combinedTest.body).toContain('pnpm --dir workers/laya-evaluator typecheck')
    expect(combinedTest.body).toContain('pnpm --dir workers/laya-evaluator test')
    expect(combinedTest.body).toContain('python -m unittest discover -s workers/laya-evaluator/service/tests')
    expect(combinedTest.body).toContain('pnpm --dir workers/laya-evaluator audit')
    expect(combinedTest.body).toContain('workers/laya-evaluator exec wrangler deploy --dry-run')
    expect(combinedTest.body).toContain('--manifest workers/laya-evaluator/package.json')
    expect(combinedTest.body).toContain('actions/upload-artifact@v7')

    const betaCompParity = jobs.get('learn-v2-beta-component-parity')!
    expect(betaCompParity).toBeDefined()
    expect(betaCompParity.name).toBe('Learn V2 beta (component, D1 & parity)')
    expect(betaCompParity.body).toContain('fetch-depth: 0')
    expect(betaCompParity.body).toContain('ref: ${{ github.event.pull_request.head.sha || github.sha }}')
    expect(betaCompParity.body).toContain('pnpm test:learn-v2:component')
    expect(betaCompParity.body).toContain('pnpm exec vitest run shared/ci-test-partitions.test.ts shared/ci-change-scope.test.ts')
    expect(betaCompParity.body).toContain('tests/fixtures/c4-off-parity/d1.config.ts')
    expect(betaCompParity.body).toContain('node tests/capability-off-parity/gate.mjs check')
    expect(betaCompParity.body).toContain('node tests/capability-off-parity/gate.mjs sentinels')

    const postSealCal = jobs.get('learn-v2-post-seal-calendar')!
    expect(postSealCal).toBeDefined()
    expect(postSealCal.body).toContain('--maxWorkers=1')
    expect(postSealCal.body).toContain(POST_SEAL_TEST_FILE)
    expect(postSealCal.body).toContain('pnpm verify:learn-v2-calendar')
    // Calendar flags must remain step-scoped, not job-level, so Post-Seal runs with default env.
    expect(postSealCal.body).not.toMatch(/^ {4}env:/mu)
    expect(postSealCal.body).toContain('LEARN_V2_CALENDAR_ENABLED: \'true\'')
  })

  test('stable aggregate gates preserve exact required check names and fail-closed enforcement', () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))

    const betaUnit = jobs.get('learn-v2-beta-unit')!
    expect(betaUnit).toBeDefined()
    expect(betaUnit.body).toContain('fail-fast: false')
    expect(betaUnit.body).not.toMatch(/^\s*ref:/mu)
    expect(betaUnit.body).toContain('node scripts/ci-test-partitions.mjs run-beta-unit "${{ matrix.partition }}"')
    const partitionMatch = /partition:\s*\[([^\]]+)\]/u.exec(betaUnit.body)
    expect(partitionMatch).not.toBeNull()
    expect(partitionMatch![1]!.split(',').map(s => s.trim())).toEqual([...LEARN_V2_BETA_UNIT_PARTITIONS])

    const betaGate = jobs.get('learn-v2-beta')!
    expect(betaGate.name).toBe('Learn V2 beta gate')
    expect(betaGate.ifCondition).toBe('always()')
    expect(betaGate.needs).toEqual(['classify', 'learn-v2-beta-unit', 'learn-v2-beta-component-parity'])

    const todayShards = jobs.get('learn-v2-today-pointers-shards')!
    expect(todayShards.body).toContain('fail-fast: false')
    expect(todayShards.body).toContain('node scripts/ci-test-partitions.mjs today-pointers-pattern')
    expect(todayShards.body).toContain('--maxWorkers=1')
    expect(todayShards.body).toContain(TODAY_POINTERS_TEST_FILE)
    const workflowSlices = [...todayShards.body.matchAll(/slice:\s*([a-z0-9-]+)/gu)].map(match => match[1]!)
    expect(workflowSlices).toEqual(TODAY_POINTERS_SLICES.map(slice => slice.id))

    const todayGate = jobs.get('learn-v2-today-pointers')!
    expect(todayGate.name).toBe('Learn V2 long contracts (Today Pointers)')
    expect(todayGate.ifCondition).toBe('always()')
    expect(todayGate.needs).toEqual(['classify', 'learn-v2-today-pointers-shards'])

    const browserMatrix = jobs.get('learn-v2-browser-matrix')!
    expect(browserMatrix.body).toContain('fail-fast: false')
    expect(browserMatrix.body).toContain('suite: [projection, authority]')
    expect(browserMatrix.body).not.toContain('ms-playwright')

    const browserGate = jobs.get('learn-v2-browser')!
    expect(browserGate.name).toBe('Learn browser journeys')
    expect(browserGate.ifCondition).toBe('always()')
    expect(browserGate.needs).toEqual(['classify', 'learn-v2-browser-matrix'])

    const report = jobs.get('report')!
    expect(report.name).toBe('CI gate')
    expect(report.ifCondition).toBe('always()')

    const expectedNeeds = [
      'classify',
      'security',
      'quality',
      'test-unit',
      'test',
      'build',
      'learn-v2-beta-unit',
      'learn-v2-beta-component-parity',
      'learn-v2-beta',
      'learn-v2-post-seal-calendar',
      'learn-v2-today-pointers-shards',
      'learn-v2-today-pointers',
      'learn-v2-browser-matrix',
      'learn-v2-browser',
      'burn-in',
    ]
    for (const jobId of expectedNeeds) {
      expect(report.needs, `CI gate must depend on "${jobId}"`).toContain(jobId)
    }
  })

  test('CI gate (report) shell logic enforces full path, inert-doc fast path, and fail-closed failure cases', async () => {
    const jobs = parseWorkflowJobs(readFileSync(WORKFLOW_PATH, 'utf8'))
    const reportScript = extractReportRunScript(jobs.get('report')!.body)

    const baseSuccessEnv: Record<string, string> = {
      CLASSIFY_RESULT: 'success',
      INERT_DOCS_ONLY: 'false',
      CLASSIFY_REASON: 'non_inert_files:1',
      SECURITY_RESULT: 'success',
      QUALITY_RESULT: 'success',
      TEST_UNIT_RESULT: 'success',
      TEST_RESULT: 'success',
      BUILD_RESULT: 'success',
      LEARN_V2_BETA_UNIT_RESULT: 'success',
      LEARN_V2_BETA_COMPONENT_PARITY_RESULT: 'success',
      LEARN_V2_BETA_RESULT: 'success',
      LEARN_V2_POST_SEAL_CALENDAR_RESULT: 'success',
      LEARN_V2_TODAY_POINTERS_SHARDS_RESULT: 'success',
      LEARN_V2_TODAY_POINTERS_RESULT: 'success',
      LEARN_V2_BROWSER_MATRIX_RESULT: 'success',
      LEARN_V2_BROWSER_RESULT: 'success',
      BURN_IN_RESULT: 'skipped',
    }

    const runReport = async (overrides: Record<string, string>) => {
      const dir = await mkdtemp(join(tmpdir(), 'budds-ci-gate-'))
      const summaryFile = join(dir, 'summary.md')
      try {
        await execFileAsync('bash', ['-e', '-c', reportScript], {
          env: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            GITHUB_STEP_SUMMARY: summaryFile,
            ...baseSuccessEnv,
            ...overrides,
          },
        })
        return { ok: true, summary: await readFile(summaryFile, 'utf8') }
      } catch {
        return { ok: false, summary: existsSync(summaryFile) ? await readFile(summaryFile, 'utf8') : '' }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }

    // 1. Full path green (burn-in skipped) -> PASS
    expect((await runReport({})).ok).toBe(true)

    // 2. Non-fast-path with any required job skipped -> FAIL
    expect((await runReport({ QUALITY_RESULT: 'skipped' })).ok).toBe(false)
    expect((await runReport({ TEST_UNIT_RESULT: 'skipped' })).ok).toBe(false)

    // 3. Inert-doc fast path with classify=success, security=success, aggregate gates=success, leaf jobs=skipped -> PASS
    const fastPathEnv: Record<string, string> = {
      INERT_DOCS_ONLY: 'true',
      CLASSIFY_REASON: 'inert_docs_only:1',
      QUALITY_RESULT: 'skipped',
      TEST_UNIT_RESULT: 'skipped',
      TEST_RESULT: 'skipped',
      BUILD_RESULT: 'skipped',
      LEARN_V2_BETA_UNIT_RESULT: 'skipped',
      LEARN_V2_BETA_COMPONENT_PARITY_RESULT: 'skipped',
      LEARN_V2_POST_SEAL_CALENDAR_RESULT: 'skipped',
      LEARN_V2_TODAY_POINTERS_SHARDS_RESULT: 'skipped',
      LEARN_V2_BROWSER_MATRIX_RESULT: 'skipped',
      BURN_IN_RESULT: 'skipped',
    }
    const fastPass = await runReport(fastPathEnv)
    expect(fastPass.ok).toBe(true)
    expect(fastPass.summary).toContain('Fast path: inert docs only (gitleaks passed)')

    // 4. Inert-doc fast path MUST FAIL if security (gitleaks) fails or is skipped
    expect((await runReport({ ...fastPathEnv, SECURITY_RESULT: 'failure' })).ok).toBe(false)
    expect((await runReport({ ...fastPathEnv, SECURITY_RESULT: 'skipped' })).ok).toBe(false)

    // 5. MUST FAIL if classify fails or is cancelled
    expect((await runReport({ ...fastPathEnv, CLASSIFY_RESULT: 'failure' })).ok).toBe(false)
    expect((await runReport({ CLASSIFY_RESULT: 'cancelled' })).ok).toBe(false)

    // 6. Inert-doc fast path MUST FAIL if any downstream job failed or was cancelled
    expect((await runReport({ ...fastPathEnv, QUALITY_RESULT: 'failure' })).ok).toBe(false)
    expect((await runReport({ ...fastPathEnv, TEST_UNIT_RESULT: 'cancelled' })).ok).toBe(false)
    expect((await runReport({ ...fastPathEnv, LEARN_V2_BETA_RESULT: 'failure' })).ok).toBe(false)
  })
})
