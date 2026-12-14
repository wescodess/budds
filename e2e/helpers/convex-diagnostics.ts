import type { Page, TestInfo } from '@playwright/test'

export type ConvexCallKind = 'query' | 'mutation' | 'action'
export type ConvexCallOutcome = 'ok' | 'timeout' | 'error'

export interface SanitizedConvexCallSample {
  kind: ConvexCallKind
  functionName: string
  durationMs: number
  outcome: ConvexCallOutcome
  startedAtMs: number
  endedAtMs: number
}

export interface SanitizedFunctionStats {
  functionName: string
  kind: ConvexCallKind
  calls: number
  timeoutCount: number
  errorCount: number
  p50Ms: number
  p95Ms: number
  maxMs: number
  avgMs: number
}

export interface SanitizedTestConvexDiagnostics {
  schemaVersion: 'budds.e2e-test-convex-diagnostics.v1'
  workerIndex: number
  retry: number
  totalCalls: number
  timeoutCount: number
  errorCount: number
  slowOver500MsCount: number
  p50Ms: number
  p95Ms: number
  maxMs: number
  byFunction: SanitizedFunctionStats[]
  timedOutFunctions: Array<{ functionName: string, kind: ConvexCallKind, count: number, maxDurationMs: number }>
}

export const CONVEX_DIAGNOSTICS_ATTACHMENT_NAME = 'budds-convex-diagnostics'

const SAFE_CONVEX_FUNCTION_PATTERN = /^[A-Za-z0-9_/-]+:[A-Za-z0-9_]+$/
const TIMEOUT_PATTERN = /function execution timed out|timed out/i

type OutgoingConvexFrame = {
  type?: string
  requestId?: number
  udfPath?: string
  modifications?: Array<{
    type?: string
    queryId?: number
    udfPath?: string
  }>
}

type IncomingConvexFrame = {
  type?: string
  requestId?: number
  success?: boolean
  result?: unknown
  modifications?: Array<{
    type?: string
    queryId?: number
    errorMessage?: unknown
  }>
}

export function sanitizeConvexFunctionName(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown'
  const normalized = raw.trim().replace(/\.js:/u, ':')
  return SAFE_CONVEX_FUNCTION_PATTERN.test(normalized) ? normalized : 'unknown'
}

export function isConvexTimeoutError(raw: unknown): boolean {
  if (typeof raw === 'string') return TIMEOUT_PATTERN.test(raw)
  if (raw && typeof raw === 'object') {
    const record = raw as Record<string, unknown>
    for (const key of ['message', 'errorMessage', 'code']) {
      if (typeof record[key] === 'string' && TIMEOUT_PATTERN.test(record[key])) return true
    }
  }
  return false
}

export function percentileMs(sortedValues: readonly number[], percentile: number): number {
  if (sortedValues.length === 0) return 0
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.ceil((percentile / 100) * sortedValues.length) - 1))
  return sortedValues[index] ?? 0
}

export function summarizeConvexSamples(
  samples: readonly SanitizedConvexCallSample[],
  workerIndex: number,
  retry: number,
): SanitizedTestConvexDiagnostics {
  const durations = samples.map(sample => sample.durationMs).sort((a, b) => a - b)
  const grouped = new Map<string, { kind: ConvexCallKind, functionName: string, durations: number[], timeoutCount: number, errorCount: number }>()

  let timeoutCount = 0
  let errorCount = 0
  let slowOver500MsCount = 0

  for (const sample of samples) {
    if (sample.outcome === 'timeout') timeoutCount += 1
    if (sample.outcome !== 'ok') errorCount += 1
    if (sample.durationMs >= 500) slowOver500MsCount += 1

    const key = `${sample.kind}|${sample.functionName}`
    let bucket = grouped.get(key)
    if (!bucket) {
      bucket = { kind: sample.kind, functionName: sample.functionName, durations: [], timeoutCount: 0, errorCount: 0 }
      grouped.set(key, bucket)
    }
    bucket.durations.push(sample.durationMs)
    if (sample.outcome === 'timeout') bucket.timeoutCount += 1
    if (sample.outcome !== 'ok') bucket.errorCount += 1
  }

  const byFunction: SanitizedFunctionStats[] = [...grouped.values()]
    .map((bucket) => {
      const sorted = [...bucket.durations].sort((a, b) => a - b)
      const total = sorted.reduce((sum, value) => sum + value, 0)
      return {
        functionName: bucket.functionName,
        kind: bucket.kind,
        calls: sorted.length,
        timeoutCount: bucket.timeoutCount,
        errorCount: bucket.errorCount,
        p50Ms: percentileMs(sorted, 50),
        p95Ms: percentileMs(sorted, 95),
        maxMs: sorted.at(-1) ?? 0,
        avgMs: sorted.length ? Math.round(total / sorted.length) : 0,
      }
    })
    .sort((a, b) => b.timeoutCount - a.timeoutCount || b.maxMs - a.maxMs || b.calls - a.calls || a.functionName.localeCompare(b.functionName))

  const timedOutFunctions = byFunction
    .filter(entry => entry.timeoutCount > 0)
    .map(entry => ({
      functionName: entry.functionName,
      kind: entry.kind,
      count: entry.timeoutCount,
      maxDurationMs: entry.maxMs,
    }))

  return {
    schemaVersion: 'budds.e2e-test-convex-diagnostics.v1',
    workerIndex,
    retry,
    totalCalls: samples.length,
    timeoutCount,
    errorCount,
    slowOver500MsCount,
    p50Ms: percentileMs(durations, 50),
    p95Ms: percentileMs(durations, 95),
    maxMs: durations.at(-1) ?? 0,
    byFunction,
    timedOutFunctions,
  }
}

export function attachConvexDiagnostics(page: Page, testInfo: TestInfo) {
  const samples: SanitizedConvexCallSample[] = []
  let attached = false

  page.on('websocket', (socket) => {
    const pendingQueries = new Map<number, { functionName: string, startedAtMs: number }>()
    const activeQueries = new Map<number, string>()
    const pendingMutations = new Map<number, { functionName: string, startedAtMs: number }>()
    const pendingActions = new Map<number, { functionName: string, startedAtMs: number }>()

    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return
      let frame: OutgoingConvexFrame
      try { frame = JSON.parse(payload) as OutgoingConvexFrame }
      catch { return }
      const now = Date.now()

      if (frame.type === 'ModifyQuerySet') {
        for (const mod of frame.modifications ?? []) {
          if (mod.type === 'Add' && typeof mod.queryId === 'number') {
            const functionName = sanitizeConvexFunctionName(mod.udfPath)
            pendingQueries.set(mod.queryId, { functionName, startedAtMs: now })
            activeQueries.set(mod.queryId, functionName)
          }
          else if (mod.type === 'Remove' && typeof mod.queryId === 'number') {
            pendingQueries.delete(mod.queryId)
            activeQueries.delete(mod.queryId)
          }
        }
        return
      }

      if (frame.type === 'Mutation' && typeof frame.requestId === 'number') {
        pendingMutations.set(frame.requestId, {
          functionName: sanitizeConvexFunctionName(frame.udfPath),
          startedAtMs: now,
        })
        return
      }

      if (frame.type === 'Action' && typeof frame.requestId === 'number') {
        pendingActions.set(frame.requestId, {
          functionName: sanitizeConvexFunctionName(frame.udfPath),
          startedAtMs: now,
        })
      }
    })

    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return
      let frame: IncomingConvexFrame
      try { frame = JSON.parse(payload) as IncomingConvexFrame }
      catch { return }
      const now = Date.now()

      if (frame.type === 'Transition') {
        for (const mod of frame.modifications ?? []) {
          if (typeof mod.queryId !== 'number') continue
          if (mod.type !== 'QueryUpdated' && mod.type !== 'QueryFailed') continue
          const pending = pendingQueries.get(mod.queryId)
          if (pending) {
            pendingQueries.delete(mod.queryId)
            const outcome: ConvexCallOutcome = mod.type === 'QueryUpdated'
              ? 'ok'
              : (isConvexTimeoutError(mod.errorMessage) ? 'timeout' : 'error')
            samples.push({
              kind: 'query',
              functionName: pending.functionName,
              durationMs: Math.max(0, now - pending.startedAtMs),
              outcome,
              startedAtMs: pending.startedAtMs,
              endedAtMs: now,
            })
          }
          else if (mod.type === 'QueryFailed') {
            const functionName = activeQueries.get(mod.queryId) ?? 'unknown'
            samples.push({
              kind: 'query',
              functionName,
              durationMs: 0,
              outcome: isConvexTimeoutError(mod.errorMessage) ? 'timeout' : 'error',
              startedAtMs: now,
              endedAtMs: now,
            })
          }
        }
        return
      }

      if (frame.type === 'MutationResponse' && typeof frame.requestId === 'number') {
        const pending = pendingMutations.get(frame.requestId)
        if (!pending) return
        pendingMutations.delete(frame.requestId)
        const outcome: ConvexCallOutcome = frame.success === true
          ? 'ok'
          : (isConvexTimeoutError(frame.result) ? 'timeout' : 'error')
        samples.push({
          kind: 'mutation',
          functionName: pending.functionName,
          durationMs: Math.max(0, now - pending.startedAtMs),
          outcome,
          startedAtMs: pending.startedAtMs,
          endedAtMs: now,
        })
        return
      }

      if (frame.type === 'ActionResponse' && typeof frame.requestId === 'number') {
        const pending = pendingActions.get(frame.requestId)
        if (!pending) return
        pendingActions.delete(frame.requestId)
        const outcome: ConvexCallOutcome = frame.success === true
          ? 'ok'
          : (isConvexTimeoutError(frame.result) ? 'timeout' : 'error')
        samples.push({
          kind: 'action',
          functionName: pending.functionName,
          durationMs: Math.max(0, now - pending.startedAtMs),
          outcome,
          startedAtMs: pending.startedAtMs,
          endedAtMs: now,
        })
      }
    })
  })

  return {
    snapshot(): SanitizedTestConvexDiagnostics {
      return summarizeConvexSamples(samples, testInfo.workerIndex, testInfo.retry)
    },
    async flush(): Promise<SanitizedTestConvexDiagnostics> {
      const summary = summarizeConvexSamples(samples, testInfo.workerIndex, testInfo.retry)
      if (!attached) {
        attached = true
        await testInfo.attach(CONVEX_DIAGNOSTICS_ATTACHMENT_NAME, {
          contentType: 'application/json',
          body: Buffer.from(JSON.stringify(summary, null, 2)),
        })
      }
      return summary
    },
  }
}
