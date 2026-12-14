import { mkdirSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter'
import { CONVEX_DIAGNOSTICS_ATTACHMENT_NAME, type SanitizedTestConvexDiagnostics } from './convex-diagnostics'

interface WorkerTestWindowRecord {
  testFile: string
  testTitle: string
  workerIndex: number
  retry: number
  status: TestResult['status']
  startedAtMs: number
  endedAtMs: number
  durationMs: number
  browserConvex?: {
    totalCalls: number
    timeoutCount: number
    errorCount: number
    slowOver500MsCount: number
    p50Ms: number
    p95Ms: number
    maxMs: number
    timedOutFunctions: SanitizedTestConvexDiagnostics['timedOutFunctions']
    topSlowestFunctions: SanitizedTestConvexDiagnostics['byFunction']
  }
}

interface WorkerAggregate {
  workerIndex: number
  testRuns: number
  passed: number
  failed: number
  timedOut: number
  totalDurationMs: number
  browserConvexCalls: number
  browserConvexTimeouts: number
  browserConvexErrors: number
  maxBrowserConvexMs: number
}

function toPosixRelative(rootDir: string, filePath: string): string {
  return relative(rootDir, filePath).split(sep).join('/')
}

function parseSanitizedAttachment(result: TestResult): SanitizedTestConvexDiagnostics | undefined {
  const attachment = result.attachments.find(item => item.name === CONVEX_DIAGNOSTICS_ATTACHMENT_NAME && item.body)
  if (!attachment?.body) return undefined
  try {
    const parsed = JSON.parse(attachment.body.toString('utf8')) as Partial<SanitizedTestConvexDiagnostics>
    if (parsed.schemaVersion !== 'budds.e2e-test-convex-diagnostics.v1') return undefined
    return parsed as SanitizedTestConvexDiagnostics
  }
  catch {
    return undefined
  }
}

export default class StackDiagnosticsReporter implements Reporter {
  private rootDir = process.cwd()
  private outputDir = ''
  private configuredWorkers = 1
  private readonly suiteName = process.env.BUDDS_E2E_REAL_ADAPTIVE_CANVAS === 'true' ? 'authority' : 'learn'
  private readonly windows: WorkerTestWindowRecord[] = []

  onBegin(config: FullConfig, _suite: Suite) {
    this.rootDir = config.rootDir || process.cwd()
    this.configuredWorkers = config.workers
    this.outputDir = config.projects[0]?.outputDir || join(this.rootDir, 'test-results', this.suiteName)
  }

  private buildReport(status: FullResult['status'] | 'running', totalWallDurationMs: number) {
    const byWorkerMap = new Map<number, WorkerAggregate>()
    for (const entry of this.windows) {
      let bucket = byWorkerMap.get(entry.workerIndex)
      if (!bucket) {
        bucket = {
          workerIndex: entry.workerIndex,
          testRuns: 0,
          passed: 0,
          failed: 0,
          timedOut: 0,
          totalDurationMs: 0,
          browserConvexCalls: 0,
          browserConvexTimeouts: 0,
          browserConvexErrors: 0,
          maxBrowserConvexMs: 0,
        }
        byWorkerMap.set(entry.workerIndex, bucket)
      }
      bucket.testRuns += 1
      if (entry.status === 'passed') bucket.passed += 1
      else if (entry.status === 'timedOut') bucket.timedOut += 1
      else if (entry.status !== 'skipped') bucket.failed += 1
      bucket.totalDurationMs += entry.durationMs
      if (entry.browserConvex) {
        bucket.browserConvexCalls += entry.browserConvex.totalCalls
        bucket.browserConvexTimeouts += entry.browserConvex.timeoutCount
        bucket.browserConvexErrors += entry.browserConvex.errorCount
        bucket.maxBrowserConvexMs = Math.max(bucket.maxBrowserConvexMs, entry.browserConvex.maxMs)
      }
    }

    return {
      schemaVersion: 'budds.e2e-worker-test-windows.v1',
      suite: this.suiteName,
      generatedAt: new Date().toISOString(),
      status,
      totalWallDurationMs,
      configuredWorkers: this.configuredWorkers,
      byWorker: [...byWorkerMap.values()].sort((a, b) => a.workerIndex - b.workerIndex),
      tests: [...this.windows].sort((a, b) => a.startedAtMs - b.startedAtMs || a.workerIndex - b.workerIndex),
    }
  }

  private resolveTargetPath() {
    const targetDir = this.outputDir || join(this.rootDir, 'test-results', this.suiteName)
    return process.env.BUDDS_E2E_WORKER_WINDOWS_FILE || join(targetDir, 'worker-test-windows.json')
  }

  onTestEnd(test: TestCase, result: TestResult) {
    const startedAtMs = result.startTime.getTime()
    const durationMs = Math.max(0, Math.round(result.duration))
    const endedAtMs = startedAtMs + durationMs
    const diag = parseSanitizedAttachment(result)

    this.windows.push({
      testFile: toPosixRelative(this.rootDir, test.location.file),
      testTitle: test.titlePath().slice(2).join(' > ') || test.title,
      workerIndex: result.workerIndex,
      retry: result.retry,
      status: result.status,
      startedAtMs,
      endedAtMs,
      durationMs,
      ...(diag
        ? {
            browserConvex: {
              totalCalls: diag.totalCalls,
              timeoutCount: diag.timeoutCount,
              errorCount: diag.errorCount,
              slowOver500MsCount: diag.slowOver500MsCount,
              p50Ms: diag.p50Ms,
              p95Ms: diag.p95Ms,
              maxMs: diag.maxMs,
              timedOutFunctions: diag.timedOutFunctions,
              topSlowestFunctions: diag.byFunction.slice(0, 10),
            },
          }
        : {}),
    })

    // Persist incrementally so scripts/e2e-stack.mjs can correlate worker/test
    // windows immediately when Playwright sends SIGTERM before onEnd finishes.
    try {
      const targetPath = this.resolveTargetPath()
      mkdirSync(dirname(targetPath), { recursive: true })
      writeFileSync(targetPath, `${JSON.stringify(this.buildReport('running', 0), null, 2)}\n`, 'utf8')
    }
    catch {
      // Best-effort incremental snapshot; final write runs in onEnd.
    }
  }

  async onEnd(result: FullResult) {
    const report = this.buildReport(result.status, Math.max(0, Math.round(result.duration)))
    const targetPath = this.resolveTargetPath()
    try {
      await mkdir(dirname(targetPath), { recursive: true })
      await writeFile(targetPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
    }
    catch (error) {
      console.error(`Failed to write sanitized E2E worker diagnostics: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}
