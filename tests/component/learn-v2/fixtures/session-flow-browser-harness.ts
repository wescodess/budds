import * as Vue from 'vue'
import { getFunctionName } from 'convex/server'
import 'virtual:session-flow-tailwind.css'
import TodaySession from '../../../../app/components/learn-v2/TodaySession.vue'
import ReadySessionCanvas from '../../../../app/components/learn-adaptive/ReadySessionCanvas.vue'
import RichContent from '../../../../app/components/learn/RichContent.vue'
import type { LearnSessionFlowCommands } from '../../../../app/components/learn-v2/session-flow-seams'
import {
  getLearnRichLibraryVersions,
  getLearnRichRendererMetadata,
  renderLearnMermaid,
  sanitizeLearnMermaidSvg,
  type LearnRichCitationSelectPayload,
  type LearnRichDeliveryReport,
} from '../../../../app/utils/render-learn-mermaid'

const onlineRef = Vue.ref(true)
const accessAllowedRef = Vue.ref(true)
const accessCheckingRef = Vue.ref(false)
const accessTreatmentContractRef = Vue.ref<'learn-v2.teaching.v1' | null>(null)
const queryDataRef = Vue.ref<unknown>(null)
const queryErrorRef = Vue.ref<Error | null>(null)
let queryDataExplicitlySet = false
const queryDataSubscribers = new Set<(value: unknown) => void>()

function emitQueryData(value: unknown) {
  queryDataExplicitlySet = true
  queryDataRef.value = value
  for (const subscriber of queryDataSubscribers) {
    subscriber(value)
  }
}

export interface LegacyConvexCall {
  kind: 'mutation' | 'action' | 'query'
  name: string
  args: unknown
}

const legacyConvexCalls: LegacyConvexCall[] = []

function resolveFnName(reference: unknown): string {
  try {
    const resolved = getFunctionName(reference as never)
    if (resolved) return resolved
  }
  catch {
    // fallback for synthetic refs
  }
  if (!reference || typeof reference !== 'object') return String(reference ?? 'unknown')
  const symbols = Object.getOwnPropertySymbols(reference)
  for (const sym of symbols) {
    const val = (reference as Record<symbol, unknown>)[sym]
    if (typeof val === 'string' && val.includes(':')) return val
  }
  return 'unknown'
}

Object.assign(globalThis, {
  ref: Vue.ref,
  shallowRef: Vue.shallowRef,
  readonly: Vue.readonly,
  computed: Vue.computed,
  watch: Vue.watch,
  watchEffect: Vue.watchEffect,
  onScopeDispose: Vue.onScopeDispose,
  nextTick: Vue.nextTick,
  onMounted: Vue.onMounted,
  onBeforeUnmount: Vue.onBeforeUnmount,
  defineComponent: Vue.defineComponent,
  h: Vue.h,
  useSlots: Vue.useSlots,
  useId: Vue.useId,
  reactive: Vue.reactive,
  toRef: Vue.toRef,
  toRefs: Vue.toRefs,
  toValue: Vue.toValue,
  unref: Vue.unref,
  isRef: Vue.isRef,
  markRaw: Vue.markRaw,
  useOnlineStatus: () => ({ isOnline: onlineRef }),
  useLearnV2Access: () => ({
    allowed: accessAllowedRef,
    checkingAccess: accessCheckingRef,
    treatmentContract: accessTreatmentContractRef,
  }),
  useRequestURL: () => new URL('https://budds-ci.invalid'),
  useRuntimeConfig: () => ({ public: { siteUrl: 'https://budds-ci.invalid' } }),
  useConvex: () => ({
    query: async (refFn: unknown, args: unknown) => {
      const name = resolveFnName(refFn)
      legacyConvexCalls.push({ kind: 'query', name, args })
      const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
      if (bridge) return await bridge(`convex:query:${name}`, args)
      return null
    },
    mutation: async (refFn: unknown, args: unknown) => {
      const name = resolveFnName(refFn)
      legacyConvexCalls.push({ kind: 'mutation', name, args })
      const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
      if (bridge) return await bridge(`convex:mutation:${name}`, args)
      return null
    },
    onUpdate: (
      refFn: unknown,
      _args: unknown,
      onSuccess: (value: unknown) => void,
      onError?: (err: unknown) => void,
    ) => {
      const name = resolveFnName(refFn)
      if (!name.includes('getSessionContent')) {
        onSuccess(null)
        return () => {}
      }
      let active = true
      const notify = (val: unknown) => {
        if (active) onSuccess(val)
      }
      queryDataSubscribers.add(notify)
      const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
      if (bridge) {
        void Promise.resolve(bridge('refreshQuery', { name })).then((next) => {
          if (!active) return
          if (next && typeof next === 'object' && '__d15RefreshEnvelope' in next) {
            const env = next as { queryData?: unknown, propsPatch?: Record<string, unknown> }
            if (env.propsPatch && reactiveProps) Object.assign(reactiveProps, env.propsPatch)
            if (env.queryData !== undefined) {
              queryDataExplicitlySet = true
              queryDataRef.value = env.queryData
              onSuccess(env.queryData)
            }
            else if (queryDataExplicitlySet) {
              onSuccess(queryDataRef.value)
            }
          }
          else if (next !== undefined) {
            queryDataExplicitlySet = true
            queryDataRef.value = next
            onSuccess(next)
          }
          else if (queryDataExplicitlySet) {
            onSuccess(queryDataRef.value)
          }
        }).catch((err) => {
          if (active) onError?.(err)
        })
      }
      else if (queryDataExplicitlySet) {
        onSuccess(queryDataRef.value)
      }
      return () => {
        active = false
        queryDataSubscribers.delete(notify)
      }
    },
  }),
  useConvexMutation: (refFn: unknown) => {
    const name = resolveFnName(refFn)
    return {
      mutate: async (args: unknown) => {
        legacyConvexCalls.push({ kind: 'mutation', name, args })
        const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
        if (bridge) return await bridge(`convex:mutation:${name}`, args)
        return { sessionContentRevision: 1, status: 'in_progress' }
      },
    }
  },
  useConvexAction: (refFn: unknown) => {
    const name = resolveFnName(refFn)
    return {
      mutate: async (args: unknown) => {
        legacyConvexCalls.push({ kind: 'action', name, args })
        const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
        if (bridge) return await bridge(`convex:action:${name}`, args)
        return { status: 'completed', scorePercent: 90, state: 'independent' }
      },
    }
  },
  useConvexQuery: (refFn: unknown) => {
    const name = resolveFnName(refFn)
    return {
      data: name.includes('getSessionContent') ? queryDataRef : Vue.ref(null),
      error: name.includes('getSessionContent') ? queryErrorRef : Vue.ref(null),
      refresh: async () => {
        const bridge = (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
        if (bridge) {
          const next = await bridge('refreshQuery', { name })
          if (next && typeof next === 'object' && '__d15RefreshEnvelope' in next) {
            const env = next as { queryData?: unknown, propsPatch?: Record<string, unknown> }
            if (env.queryData !== undefined) queryDataRef.value = env.queryData
            if (env.propsPatch && reactiveProps) Object.assign(reactiveProps, env.propsPatch)
          }
          else if (next !== undefined) {
            queryDataRef.value = next
          }
        }
      },
    }
  },
})

export interface RecordedCitationSelect {
  surfaceId: string | null
  segmentIndex: number | null
  claimOrder: number
  displayNumber: number
  provenanceTier: string
  t1Locator: string | null
  isButton: boolean
}

export interface RecordedCommandCall {
  command: string
  payload: unknown
}

let app: Vue.App | undefined
let reactiveProps: Record<string, unknown> | undefined
let deliveryReports: LearnRichDeliveryReport[] = []
let selectedCitations: RecordedCitationSelect[] = []
let emittedEvents: string[] = []
let commandCalls: RecordedCommandCall[] = []

function buildBridgeCommands(enabledCommands: readonly string[]): LearnSessionFlowCommands {
  const bridge = () => (globalThis as unknown as { __d15CommandBridge?: (cmd: string, payload: unknown) => Promise<unknown> }).__d15CommandBridge
  const cmds: LearnSessionFlowCommands = {}
  const wrap = <T>(name: string) => async (payload?: unknown): Promise<T> => {
    commandCalls.push({ command: name, payload })
    const fn = bridge()
    if (!fn) throw new Error(`No __d15CommandBridge registered for ${name}`)
    return await fn(name, payload) as T
  }
  if (enabledCommands.includes('commitFormativeResponse')) cmds.commitFormativeResponse = wrap('commitFormativeResponse')
  if (enabledCommands.includes('deliverFormativeFeedback')) cmds.deliverFormativeFeedback = wrap('deliverFormativeFeedback')
  if (enabledCommands.includes('openIndependentApplication')) cmds.openIndependentApplication = wrap('openIndependentApplication')
  if (enabledCommands.includes('readIndependentApplicationPrompt')) cmds.readIndependentApplicationPrompt = wrap('readIndependentApplicationPrompt')
  if (enabledCommands.includes('ensureSessionStarted')) cmds.ensureSessionStarted = wrap('ensureSessionStarted')
  if (enabledCommands.includes('requestApplicationHelp')) cmds.requestApplicationHelp = wrap('requestApplicationHelp')
  if (enabledCommands.includes('submitFinalBundle')) cmds.submitFinalBundle = wrap('submitFinalBundle')
  if (enabledCommands.includes('scoreSubmission')) cmds.scoreSubmission = wrap('scoreSubmission')
  if (enabledCommands.includes('readResponseState')) cmds.readResponseState = wrap('readResponseState')
  if (enabledCommands.includes('refreshProjection')) {
    cmds.refreshProjection = async () => {
      commandCalls.push({ command: 'refreshProjection', payload: null })
      const fn = bridge()
      if (!fn) return
      const next = await fn('refreshProjection', null)
      if (next && typeof next === 'object' && reactiveProps) {
        if ('__d15RefreshEnvelope' in next) {
          const env = next as { queryData?: unknown, propsPatch?: Record<string, unknown> }
          if (env.queryData !== undefined) queryDataRef.value = env.queryData
          if (env.propsPatch) Object.assign(reactiveProps, env.propsPatch)
        }
        else {
          Object.assign(reactiveProps, next as Record<string, unknown>)
        }
      }
    }
  }
  return cmds
}

function registerLegacyStubs(vueApp: Vue.App) {
  const noopStub = Vue.defineComponent({
    name: 'LegacyStub',
    setup() {
      return () => null
    },
  })
  for (const name of [
    'LearnV2MeasurementTodayCheckHeader',
    'LearnV2MeasurementTodayChecks',
    'LearnV2TodayPlanNotice',
    'LearnOpenCheckNotice',
    'LearnAdaptiveCanvasCheck',
    'LearnAdaptiveWhyControls',
  ]) {
    vueApp.component(name, noopStub)
  }
}

function unmount() {
  app?.unmount()
  app = undefined
  reactiveProps = undefined
  document.querySelector('#host')?.remove()
}

function resetRecords() {
  deliveryReports = []
  selectedCitations = []
  emittedEvents = []
  commandCalls = []
  legacyConvexCalls.length = 0
}

function mountHost(
  hostKind: 'today' | 'canvas' | 'rich',
  props: Record<string, unknown>,
  options: {
    enabledCommands?: readonly string[]
    queryData?: unknown
    clearStorage?: boolean
  } = {},
) {
  unmount()
  resetRecords()
  if (options.clearStorage !== false) {
    sessionStorage.clear()
  }
  queryDataExplicitlySet = options.queryData !== undefined
  queryDataRef.value = options.queryData ?? null
  queryErrorRef.value = null

  const root = document.createElement('main')
  root.id = 'host'
  root.className = hostKind === 'canvas'
    ? 'mx-auto w-full max-w-3xl px-4 py-6 sm:px-6 sm:py-8'
    : 'min-h-screen w-full'
  document.body.append(root)

  const flowCommands = options.enabledCommands
    ? buildBridgeCommands(options.enabledCommands)
    : undefined

  reactiveProps = Vue.reactive({
    ...props,
    ...(flowCommands ? { flowCommands } : {}),
  })

  const TargetComponent = hostKind === 'today' ? TodaySession : hostKind === 'canvas' ? ReadySessionCanvas : RichContent

  app = Vue.createApp({
    render: () => Vue.h(TargetComponent as Vue.Component, {
      ...(reactiveProps as Record<string, unknown>),
      onLeave: () => { emittedEvents.push('leave') },
      onStarted: () => { emittedEvents.push('started') },
      onCompleted: () => { emittedEvents.push('completed') },
      onCitationSelect: (payload: LearnRichCitationSelectPayload) => {
        selectedCitations.push({
          surfaceId: payload.surfaceId,
          segmentIndex: payload.segmentIndex,
          claimOrder: payload.claimOrder,
          displayNumber: payload.displayNumber,
          provenanceTier: payload.claim.provenanceTier,
          t1Locator: payload.claim.t1Attribution?.canonicalLocator ?? null,
          isButton: payload.trigger instanceof HTMLButtonElement,
        })
      },
      onDeliveryChange: (report: LearnRichDeliveryReport) => {
        deliveryReports.push(report)
      },
    }),
  })
  registerLegacyStubs(app)
  app.mount(root)
}

const api = {
  mountToday: (props: Record<string, unknown>, options?: { enabledCommands?: readonly string[], queryData?: unknown, clearStorage?: boolean }) =>
    mountHost('today', props, options),
  mountCanvas: (props: Record<string, unknown>, options?: { enabledCommands?: readonly string[], queryData?: unknown, clearStorage?: boolean }) =>
    mountHost('canvas', props, options),
  mountRichContent: (props: Record<string, unknown>) =>
    mountHost('rich', props),
  updateProps: (nextProps: Record<string, unknown>) => {
    if (!reactiveProps) return
    Object.assign(reactiveProps, nextProps)
  },
  setQueryData: (data: unknown) => {
    emitQueryData(data)
  },
  setOnline: (online: boolean) => {
    onlineRef.value = online
  },
  setTheme: (theme: 'dark' | 'light') => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    document.documentElement.classList.toggle('light', theme === 'light')
    document.documentElement.style.colorScheme = theme
  },
  unmount,
  resetRecords,
  getDeliveryReports: () => deliveryReports,
  getSelectedCitations: () => selectedCitations,
  getEmittedEvents: () => emittedEvents,
  getCommandCalls: () => commandCalls,
  getLegacyConvexCalls: () => [...legacyConvexCalls],
  getLearnRichLibraryVersions,
  getLearnRichRendererMetadata,
  renderLearnMermaid,
  sanitizeLearnMermaidSvg,
}

Object.assign(globalThis, { __learnSessionFlowTest: api })
export type LearnSessionFlowBrowserHarnessApi = typeof api
