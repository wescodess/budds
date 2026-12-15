import {
  computed,
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type ComputedRef,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import {
  WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE,
  projectSafeWasmLabTemplate,
  type SafeWasmLabTemplateProjection,
  type SandboxExecutionFaultMessage,
  type SandboxExecutionResultMessage,
  type WasmLabTemplateEnvelope,
  type WasmSandboxResourceLimits,
  type WasmSandboxTerminateReason,
  type WasmSeedFixture,
  type WasmStructuredTable,
} from '#shared/learn-m4-wasm-sandbox'
import {
  createWasmSandboxAbortError,
  isWasmSandboxAbortError,
} from '../utils/learn-m4-wasm-drivers'
import {
  createWasmSandboxHost,
  type WasmSandboxHost,
  type WasmSandboxHostExecutionOutcome,
  type WasmSandboxHostOptions,
} from '../utils/learn-m4-wasm-host'

/**
 * M4-04B Reactive Client Controller Composable for Credential-Free WASM Micro-Labs.
 *
 * State machine:
 * `idle -> booting -> ready -> running -> completed | faulted | terminated | suppressed`
 *
 * Governing invariants:
 * - Default-off capability guard (`enabled` strictly defaults to `false`, `G-04` / `G-08`).
 * - Pending access guard (`checkingAccess === true` keeps `canRun === false`, `G-06` / `G-08`).
 * - Live canonical rights-withdrawal fail-closed suppression (`G-01`, Learn `#13`):
 *   if `enabled` flips `true -> false` or any source dependency becomes withdrawn mid-session,
 *   immediately terminates active worker/iframe, wipes hydrated `code`, `seedFixture`,
 *   `stdout`, `stderr`, `tables`, and results, and sets `status = 'suppressed'` with
 *   `WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE` (zero retained withdrawn data).
 * - Monotonic `controllerEpoch` generation token checked before every state write and in
 *   `finally` (`G-08`, Learn `#14`) so stale async completions can never overwrite newer state.
 * - Clean `onScopeDispose` teardown closing ports and terminating active workers/iframes.
 */

export const WASM_SANDBOX_CONTROLLER_STATUSES = Object.freeze([
  'idle',
  'booting',
  'ready',
  'running',
  'completed',
  'faulted',
  'terminated',
  'suppressed',
] as const)
export type WasmSandboxControllerStatus = typeof WASM_SANDBOX_CONTROLLER_STATUSES[number]

export type WasmSandboxSuppressionReason = 'capability_disabled' | 'source_withdrawn' | 'invalid_template' | null

export interface UseLearnM4WasmSandboxOptions {
  /** Default-off capability flag. Omitted or non-true values fail closed. */
  readonly enabled?: MaybeRefOrGetter<boolean | undefined>
  /** Pending server access/entitlement check. While true, execution CTAs stay disabled. */
  readonly checkingAccess?: MaybeRefOrGetter<boolean | undefined>
  /** Reactive WASM micro-lab template envelope. */
  readonly template?: MaybeRefOrGetter<WasmLabTemplateEnvelope | null | undefined>
  /** Live canonical rights-withdrawal URL set/list. */
  readonly withdrawnCanonicalUrls?: MaybeRefOrGetter<ReadonlySet<string> | readonly string[] | null | undefined>
  /** Required host origin/CSP/transport policy configuration. */
  readonly hostOptions: WasmSandboxHostOptions
  /** Optional host factory override (for custom host instrumentation/tests). */
  readonly createHost?: (options: WasmSandboxHostOptions) => WasmSandboxHost
}

export interface RunWasmSandboxOptions {
  readonly codeOverride?: string
  readonly resourceLimits?: Partial<WasmSandboxResourceLimits>
  readonly signal?: AbortSignal
}

export interface UseLearnM4WasmSandboxReturn {
  readonly status: Readonly<Ref<WasmSandboxControllerStatus>>
  readonly controllerEpoch: Readonly<Ref<number>>
  readonly projection: ComputedRef<SafeWasmLabTemplateProjection | null>
  readonly code: Ref<string>
  readonly seedFixture: ComputedRef<WasmSeedFixture | null>
  readonly stdout: Readonly<Ref<string>>
  readonly stderr: Readonly<Ref<string>>
  readonly tables: ComputedRef<readonly WasmStructuredTable[]>
  readonly truncated: Readonly<Ref<boolean>>
  readonly elapsedMs: Readonly<Ref<number | null>>
  readonly lastResult: ComputedRef<SandboxExecutionResultMessage | null>
  readonly lastFault: ComputedRef<SandboxExecutionFaultMessage | null>
  readonly errorMessage: Readonly<Ref<string | null>>
  readonly suppressionNotice: Readonly<Ref<string | null>>
  readonly suppressionReason: Readonly<Ref<WasmSandboxSuppressionReason>>
  readonly isSuppressed: ComputedRef<boolean>
  readonly isEnabled: ComputedRef<boolean>
  readonly canRun: ComputedRef<boolean>
  readonly workerRecycledCount: Readonly<Ref<number>>
  setCode(nextCode: string): void
  boot(): boolean
  run(runOptions?: RunWasmSandboxOptions): Promise<WasmSandboxHostExecutionOutcome | null>
  cancel(reason?: WasmSandboxTerminateReason): void
  reset(): void
  dispose(): void
  getHostDiagnostics(): ReturnType<WasmSandboxHost['getDiagnostics']> | null
}

function stableSerializeForFingerprint(value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  const valueType = typeof value
  if (valueType === 'string' || valueType === 'boolean') {
    return JSON.stringify(value)
  }
  if (valueType === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value))
  }
  if (valueType !== 'object') {
    return JSON.stringify(String(value))
  }
  const obj = value as object
  if (seen.has(obj)) {
    return '"[Circular]"'
  }
  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      return `[${obj.map(item => stableSerializeForFingerprint(item, seen)).join(',')}]`
    }
    const record = obj as Record<string, unknown>
    const keys = Object.keys(record).sort()
    const entries = keys.map(key => `${JSON.stringify(key)}:${stableSerializeForFingerprint(record[key], seen)}`)
    return `{${entries.join(',')}}`
  }
  finally {
    seen.delete(obj)
  }
}

function computeTemplateContentFingerprint(live: SafeWasmLabTemplateProjection): string {
  return stableSerializeForFingerprint({
    labId: live.labId,
    runtime: live.runtime,
    title: live.title,
    prompt: live.prompt,
    starterCode: live.starterCode,
    seedFixture: live.seedFixture,
    provenanceTier: live.provenanceTier,
    sourceDependencies: live.sourceDependencies,
    availability: live.availability,
    executable: live.executable,
    resourceLimits: live.resourceLimits,
  })
}

function serializeTemplateWatchKey(rawTemplate: WasmLabTemplateEnvelope | null | undefined): string {
  if (!rawTemplate) return ''
  return stableSerializeForFingerprint(rawTemplate)
}

function serializeWithdrawnUrlsKey(
  urls: ReadonlySet<string> | readonly string[] | null | undefined,
): string {
  if (!urls) return ''
  const list: string[] = []
  for (const item of urls) {
    if (typeof item === 'string') {
      list.push(item.trim().toLowerCase())
    }
  }
  list.sort()
  return list.join('\n')
}

export function useLearnM4WasmSandbox(
  options: UseLearnM4WasmSandboxOptions,
): UseLearnM4WasmSandboxReturn {
  const hostFactory = options.createHost ?? createWasmSandboxHost

  const status = ref<WasmSandboxControllerStatus>('idle')
  const controllerEpoch = ref(0)
  const code = ref('')
  const seedFixture = shallowRef<WasmSeedFixture | null>(null)
  const stdout = ref('')
  const stderr = ref('')
  const tables = shallowRef<readonly WasmStructuredTable[]>([])
  const truncated = ref(false)
  const elapsedMs = ref<number | null>(null)
  const lastResult = shallowRef<SandboxExecutionResultMessage | null>(null)
  const lastFault = shallowRef<SandboxExecutionFaultMessage | null>(null)
  const errorMessage = ref<string | null>(null)
  const suppressionNotice = ref<string | null>(null)
  const suppressionReason = ref<WasmSandboxSuppressionReason>(null)
  const workerRecycledCount = ref(0)

  let host: WasmSandboxHost | null = null
  let activeAbortController: AbortController | null = null
  let disposed = false
  let hydratedTemplateFingerprint: string | null = null

  const isEnabled = computed<boolean>(() => toValue(options.enabled) === true)
  const isCheckingAccess = computed<boolean>(() => toValue(options.checkingAccess) === true)

  function computeLiveProjection(): {
    readonly projection: SafeWasmLabTemplateProjection | null
    readonly templateError: string | null
  } {
    const rawTemplate = toValue(options.template)
    if (!rawTemplate) {
      return { projection: null, templateError: null }
    }
    const rawWithdrawn = toValue(options.withdrawnCanonicalUrls) ?? undefined
    try {
      const projected = projectSafeWasmLabTemplate(rawTemplate, rawWithdrawn)
      return { projection: projected, templateError: null }
    }
    catch (error) {
      return {
        projection: null,
        templateError: error instanceof Error ? error.message : 'Invalid WASM lab template envelope',
      }
    }
  }

  const projection = computed<SafeWasmLabTemplateProjection | null>(() => {
    if (!isEnabled.value) return null
    const { projection: live } = computeLiveProjection()
    return live
  })

  const isSuppressed = computed<boolean>(() => status.value === 'suppressed')

  const canRun = computed<boolean>(() => {
    if (disposed) return false
    if (!isEnabled.value) return false
    if (isCheckingAccess.value) return false
    if (status.value === 'suppressed' || status.value === 'booting' || status.value === 'running') {
      return false
    }
    const current = projection.value
    if (!current || current.availability !== 'available' || !current.executable) {
      return false
    }
    return code.value.trim().length > 0
  })

  function isCurrentEpoch(epoch: number): boolean {
    return !disposed && epoch === controllerEpoch.value
  }

  function clearOutputs(): void {
    stdout.value = ''
    stderr.value = ''
    tables.value = []
    truncated.value = false
    elapsedMs.value = null
    lastResult.value = null
    lastFault.value = null
    errorMessage.value = null
  }

  function abortAndTerminateHost(reason: WasmSandboxTerminateReason): void {
    if (activeAbortController) {
      const ctrl = activeAbortController
      activeAbortController = null
      ctrl.abort(createWasmSandboxAbortError(`WASM sandbox terminated (${reason})`))
    }
    if (host) {
      host.terminateActiveWorker(reason)
      workerRecycledCount.value = host.getDiagnostics().totalWorkersRecycled
    }
  }

  function wipeAndSuppress(reason: Exclude<WasmSandboxSuppressionReason, null>, errText?: string | null): void {
    controllerEpoch.value += 1
    abortAndTerminateHost('host_unmount')
    hydratedTemplateFingerprint = null
    code.value = ''
    seedFixture.value = null
    clearOutputs()
    if (errText) {
      errorMessage.value = errText
    }
    suppressionReason.value = reason
    suppressionNotice.value = WASM_SANDBOX_WITHDRAWN_SUPPRESSION_NOTICE
    status.value = 'suppressed'
  }

  function ensureHost(): WasmSandboxHost {
    if (!host) {
      host = hostFactory(options.hostOptions)
    }
    return host
  }

  function syncAuthorityAndHydration(): void {
    if (disposed) return

    if (!isEnabled.value) {
      wipeAndSuppress('capability_disabled')
      return
    }

    const { projection: live, templateError } = computeLiveProjection()
    if (templateError !== null) {
      wipeAndSuppress('invalid_template', templateError)
      return
    }

    if (!live) {
      controllerEpoch.value += 1
      abortAndTerminateHost('host_unmount')
      hydratedTemplateFingerprint = null
      code.value = ''
      seedFixture.value = null
      clearOutputs()
      suppressionReason.value = null
      suppressionNotice.value = null
      status.value = 'idle'
      return
    }

    if (live.availability === 'source_withdrawn_suppressed' || !live.executable) {
      wipeAndSuppress('source_withdrawn')
      return
    }

    const nextFingerprint = computeTemplateContentFingerprint(live)
    const templateContentChanged = hydratedTemplateFingerprint !== nextFingerprint
    const recoveringFromSuppression = status.value === 'suppressed'
    if (templateContentChanged || recoveringFromSuppression) {
      controllerEpoch.value += 1
      abortAndTerminateHost('host_unmount')
      clearOutputs()
      hydratedTemplateFingerprint = nextFingerprint
      code.value = live.starterCode ?? ''
      seedFixture.value = live.seedFixture ? structuredClone(live.seedFixture) : null
      suppressionReason.value = null
      suppressionNotice.value = null
      status.value = 'idle'
    }
  }

  // Initial fail-closed hydration before returning.
  syncAuthorityAndHydration()

  // Live synchronous authority watcher (G-01): mid-session capability disable,
  // rights withdrawal, or template content refresh (including same-labId revisions)
  // immediately terminates workers and resets/rehydrates state cleanly.
  watch(
    [
      () => toValue(options.enabled) === true,
      () => serializeTemplateWatchKey(toValue(options.template)),
      () => serializeWithdrawnUrlsKey(toValue(options.withdrawnCanonicalUrls)),
    ],
    () => {
      syncAuthorityAndHydration()
    },
    { flush: 'sync' },
  )

  function setCode(nextCode: string): void {
    if (disposed || !isEnabled.value || status.value === 'suppressed') return
    code.value = nextCode
  }

  function boot(): boolean {
    if (disposed) return false
    syncAuthorityAndHydration()
    if (!isEnabled.value || isCheckingAccess.value || status.value === 'suppressed') {
      return false
    }
    const { projection: live } = computeLiveProjection()
    if (!live || live.availability !== 'available' || !live.executable) {
      wipeAndSuppress('source_withdrawn')
      return false
    }

    const epoch = ++controllerEpoch.value
    status.value = 'booting'
    try {
      ensureHost()
      if (!isCurrentEpoch(epoch)) return false
      status.value = 'ready'
      return true
    }
    catch (error) {
      if (!isCurrentEpoch(epoch)) return false
      errorMessage.value = error instanceof Error ? error.message : 'Failed to initialize WASM sandbox host'
      status.value = 'faulted'
      return false
    }
  }

  async function run(runOptions: RunWasmSandboxOptions = {}): Promise<WasmSandboxHostExecutionOutcome | null> {
    if (disposed) return null
    if (runOptions.signal?.aborted) {
      throw createWasmSandboxAbortError()
    }

    // Re-check live authority BEFORE every execution (never trust cached projection).
    if (!isEnabled.value) {
      wipeAndSuppress('capability_disabled')
      return null
    }
    if (isCheckingAccess.value) {
      return null
    }

    const { projection: liveBefore, templateError } = computeLiveProjection()
    if (templateError !== null) {
      wipeAndSuppress('invalid_template', templateError)
      return null
    }
    if (!liveBefore || liveBefore.availability !== 'available' || !liveBefore.executable) {
      wipeAndSuppress('source_withdrawn')
      return null
    }

    const runTemplateFingerprint = computeTemplateContentFingerprint(liveBefore)
    if (hydratedTemplateFingerprint !== runTemplateFingerprint) {
      syncAuthorityAndHydration()
    }

    const codeToRun = runOptions.codeOverride ?? code.value
    if (codeToRun.trim().length === 0) {
      return null
    }

    // Invalidate any prior in-flight execution via monotonic controllerEpoch.
    // Only terminate an existing host worker when a boot or run is actually in flight
    // so clean sequential runs preserve warm worker reuse under `recycle_on_fault`.
    const hasInFlightRun = status.value === 'running' || status.value === 'booting' || activeAbortController !== null
    const epoch = ++controllerEpoch.value
    if (hasInFlightRun) {
      abortAndTerminateHost('user_cancelled')
    }

    const runController = new AbortController()
    activeAbortController = runController

    const onExternalAbort = () => {
      runController.abort(createWasmSandboxAbortError())
    }
    if (runOptions.signal) {
      runOptions.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    if (!isCurrentEpoch(epoch)) {
      if (runOptions.signal) {
        runOptions.signal.removeEventListener('abort', onExternalAbort)
      }
      return null
    }

    clearOutputs()
    status.value = 'booting'

    let activeHost: WasmSandboxHost
    try {
      activeHost = ensureHost()
    }
    catch (error) {
      if (runOptions.signal) {
        runOptions.signal.removeEventListener('abort', onExternalAbort)
      }
      if (isCurrentEpoch(epoch)) {
        activeAbortController = null
        errorMessage.value = error instanceof Error ? error.message : 'Failed to initialize WASM sandbox host'
        status.value = 'faulted'
      }
      throw error
    }

    if (!isCurrentEpoch(epoch)) {
      if (runOptions.signal) {
        runOptions.signal.removeEventListener('abort', onExternalAbort)
      }
      return null
    }

    status.value = 'ready'
    status.value = 'running'

    try {
      const mergedLimits: Partial<WasmSandboxResourceLimits> = {
        ...liveBefore.resourceLimits,
        ...(options.hostOptions.resourceLimits ?? {}),
        ...(runOptions.resourceLimits ?? {}),
      }

      const outcome = await activeHost.execute({
        runtime: liveBefore.runtime,
        code: codeToRun,
        seedFixture: liveBefore.seedFixture ?? undefined,
        resourceLimits: mergedLimits,
        signal: runController.signal,
      })

      // Re-verify monotonic epoch AND live authority AFTER async resolution before writing ANY state.
      if (!isCurrentEpoch(epoch)) {
        return null
      }
      if (!isEnabled.value) {
        wipeAndSuppress('capability_disabled')
        return null
      }
      const { projection: liveAfter } = computeLiveProjection()
      if (!liveAfter || liveAfter.availability !== 'available' || !liveAfter.executable) {
        wipeAndSuppress('source_withdrawn')
        return null
      }
      if (computeTemplateContentFingerprint(liveAfter) !== runTemplateFingerprint) {
        syncAuthorityAndHydration()
        return null
      }

      workerRecycledCount.value = activeHost.getDiagnostics().totalWorkersRecycled

      if (outcome.kind === 'result') {
        stdout.value = outcome.result.stdout
        stderr.value = outcome.result.stderr
        tables.value = outcome.result.tables
        truncated.value = outcome.result.truncated
        elapsedMs.value = outcome.result.elapsedMs
        lastResult.value = outcome.result
        lastFault.value = null
        errorMessage.value = outcome.result.status === 'runtime_error' ? (outcome.result.stderr || 'Runtime error') : null
        status.value = outcome.result.status === 'completed' || outcome.result.status === 'output_truncated'
          ? 'completed'
          : 'faulted'
      }
      else {
        stdout.value = ''
        stderr.value = outcome.fault.message
        tables.value = []
        truncated.value = false
        elapsedMs.value = null
        lastResult.value = null
        lastFault.value = outcome.fault
        errorMessage.value = outcome.fault.message
        status.value = 'faulted'
      }

      return outcome
    }
    catch (error) {
      if (isCurrentEpoch(epoch)) {
        workerRecycledCount.value = activeHost.getDiagnostics().totalWorkersRecycled
        if (isWasmSandboxAbortError(error)) {
          status.value = 'terminated'
          errorMessage.value = null
        }
        else {
          errorMessage.value = error instanceof Error ? error.message : 'WASM sandbox execution failed'
          status.value = 'faulted'
        }
      }
      throw error
    }
    finally {
      if (runOptions.signal) {
        runOptions.signal.removeEventListener('abort', onExternalAbort)
      }
      if (isCurrentEpoch(epoch) && activeAbortController === runController) {
        activeAbortController = null
      }
    }
  }

  function cancel(reason: WasmSandboxTerminateReason = 'user_cancelled'): void {
    if (disposed) return
    controllerEpoch.value += 1
    abortAndTerminateHost(reason)
    if (status.value !== 'suppressed') {
      status.value = 'terminated'
    }
  }

  function reset(): void {
    if (disposed) return
    controllerEpoch.value += 1
    abortAndTerminateHost('user_cancelled')
    clearOutputs()

    if (!isEnabled.value) {
      wipeAndSuppress('capability_disabled')
      return
    }
    const { projection: live, templateError } = computeLiveProjection()
    if (templateError !== null) {
      wipeAndSuppress('invalid_template', templateError)
      return
    }
    if (!live) {
      hydratedTemplateFingerprint = null
      code.value = ''
      seedFixture.value = null
      suppressionReason.value = null
      suppressionNotice.value = null
      status.value = 'idle'
      return
    }
    if (live.availability === 'source_withdrawn_suppressed' || !live.executable) {
      wipeAndSuppress('source_withdrawn')
      return
    }

    hydratedTemplateFingerprint = computeTemplateContentFingerprint(live)
    code.value = live.starterCode ?? ''
    seedFixture.value = live.seedFixture ? structuredClone(live.seedFixture) : null
    suppressionReason.value = null
    suppressionNotice.value = null
    status.value = 'idle'
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    controllerEpoch.value += 1
    if (activeAbortController) {
      const ctrl = activeAbortController
      activeAbortController = null
      ctrl.abort(createWasmSandboxAbortError('WASM sandbox scope disposed'))
    }
    if (host) {
      host.dispose()
      workerRecycledCount.value = host.getDiagnostics().totalWorkersRecycled
      host = null
    }
    if (status.value !== 'suppressed') {
      status.value = 'terminated'
    }
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      dispose()
    })
  }

  return {
    status: readonly(status),
    controllerEpoch: readonly(controllerEpoch),
    projection,
    code,
    seedFixture: computed(() => seedFixture.value),
    stdout: readonly(stdout),
    stderr: readonly(stderr),
    tables: computed(() => tables.value),
    truncated: readonly(truncated),
    elapsedMs: readonly(elapsedMs),
    lastResult: computed(() => lastResult.value),
    lastFault: computed(() => lastFault.value),
    errorMessage: readonly(errorMessage),
    suppressionNotice: readonly(suppressionNotice),
    suppressionReason: readonly(suppressionReason),
    isSuppressed,
    isEnabled,
    canRun,
    workerRecycledCount: readonly(workerRecycledCount),
    setCode,
    boot,
    run,
    cancel,
    reset,
    dispose,
    getHostDiagnostics() {
      return host ? host.getDiagnostics() : null
    },
  }
}
