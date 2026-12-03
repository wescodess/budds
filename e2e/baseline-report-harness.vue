<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { ConvexError } from 'convex/values'
import ReportScreen from '~/components/learn/measurement-report/ReportScreen.vue'
import type { ReportTransport } from '~/components/learn/measurement-report/model'
import { useReportSessions } from '~/components/learn/measurement-report/useReportSessions'
import type { LearnV2ReportView } from '~~/convex/lib/learnV2PublicContract'
import {
  FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, reportView, sealedManifest, type ViewSpec,
} from '~~/tests/fixtures/learn-v2-baseline-dashboard'

definePageMeta({ layout: 'default', navActive: 'baseline-report' })
useHead({ title: 'Baseline report fixture', htmlAttrs: { lang: 'en' } })

// Static, synthetic report DTOs parsed by the shared report schemas, for design
// captures only. They hold aggregates, never learner rows or private content.
const states = [
  'complete', 'partial', 'three-populations', 'withheld', 'unreported', 'protocol', 'failed',
  'no-report', 'building', 'building-first', 'denied', 'refresh-declined', 'drawer', 'loading',
] as const
type State = typeof states[number]
const route = useRoute()
const state: State = states.find(value => value === route.query.state) ?? states[0]
const ready = ref(false)
const failed = ref<string | null>(null)

const FULL = admission('published', 'not_admitted', 'not_admitted')
const seal = (populationAdmission: ReturnType<typeof admission> | undefined, cells: ReturnType<typeof SCENARIOS.complete>) =>
  ({ manifest: sealedManifest('run_sealed', populationAdmission ? { populationAdmission } : {}), cells })
const own = (populationAdmission: ReturnType<typeof admission> | undefined, cells: ReturnType<typeof SCENARIOS.complete>): ViewSpec =>
  ({ target: { id: 'run_sealed', status: 'sealed' }, seal: seal(populationAdmission, cells) })
const protocol = (): LearnV2ReportView => {
  const base = reportView({ target: { id: 'run_x', status: 'ended' } })
  return base.status === 'ready' ? { ...base, view: { kind: 'placeholder', placeholder: 'protocol_not_frozen' }, refresh: { enabled: false, range: null, block: 'protocol', opensAt: null } } : base
}
const fixtures: Record<State, { view: () => LearnV2ReportView, ready: string }> = {
  'complete': { view: () => reportView(own(FULL, SCENARIOS.complete())), ready: '[data-view=sealed]' },
  'partial': { view: () => reportView(own(FULL, SCENARIOS.partial())), ready: '[data-view=sealed]' },
  'three-populations': { view: () => reportView(own(admission('published', 'published', 'published'), SCENARIOS.threePopulations())), ready: '[data-view=sealed]' },
  'withheld': { view: () => reportView(own(admission('published', 'withheld', 'not_admitted'), SCENARIOS.partial())), ready: '[data-view=sealed]' },
  'unreported': { view: () => reportView(own(undefined, SCENARIOS.complete())), ready: '[data-view=sealed]' },
  'protocol': { view: protocol, ready: '[data-placeholder=protocol_not_frozen]' },
  'failed': { view: () => reportView({ target: { id: 'run_x', status: 'ended' } }), ready: '[data-placeholder=failed]' },
  'no-report': { view: () => reportView(), ready: '[data-placeholder=no_report]' },
  'building': { view: () => reportView({ target: { id: 'run_next', status: 'building', cutoff: FIXTURE_NOW }, seal: seal(FULL, SCENARIOS.partial()) }), ready: '[data-view=sealed]' },
  'building-first': { view: () => reportView({ target: { id: 'run_next', status: 'building', cutoff: FIXTURE_NOW } }), ready: '[data-placeholder=building]' },
  'denied': { view: () => { throw Object.assign(new ConvexError({ code: 'report_access_denied', message: 'redacted' }), { message: 'Server Error' }) }, ready: '[data-view=denied]' },
  'refresh-declined': { view: () => reportView(own(FULL, SCENARIOS.complete())), ready: '[data-view=sealed]' },
  'drawer': { view: () => reportView(own(FULL, SCENARIOS.partial())), ready: '[data-view=sealed]' },
  'loading': { view: () => reportView(own(FULL, SCENARIOS.partial())), ready: '[data-view=loading]' },
}
const fixture = fixtures[state]
const shown = () => {
  const value = fixture.view()
  return value.status === 'ready' && value.report ? value.report.manifest : sealedManifest('run_sealed')
}
const cellsOf = () => state === 'complete' || state === 'unreported' || state === 'refresh-declined' ? SCENARIOS.complete() : state === 'three-populations' ? SCENARIOS.threePopulations() : SCENARIOS.partial()
const pageAt = (cursor: string | null) => cellPages('run_sealed', cellsOf())[cursor === null ? 0 : Number(cursor) / 8]!
const transport: ReportTransport = {
  view: async () => fixture.view(),
  readCells: async (_id, cursor) => pageAt(cursor),
  request: async () => ({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] }),
  download: async (_id, cursor) => aggregatePage(shown(), pageAt(cursor)),
}
const authority = computed(() => ({ principal: 'fixture-viewer', expiresAt: state === 'loading' ? FIXTURE_NOW : Number.MAX_SAFE_INTEGER }))
const reports = useReportSessions({
  full: true, enabled: true, transport,
  viewer: { authority, account: computed(() => authority.value.principal), current: () => authority.value, mismatch: computed(() => false) },
  discover: async () => discovery({ reportRunId: 'run_sealed' }),
})
const screen = state === 'loading' ? { ...reports, status: computed(() => 'active' as const) } : reports

async function until(selector: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (document.querySelector(selector)) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Fixture state ${state} never rendered ${selector}`)
}
onMounted(async () => {
  try {
    await nextTick()
    await until(fixture.ready)
    if (state === 'refresh-declined') (document.querySelector('[data-testid=baseline-refresh]') as HTMLButtonElement).click()
    if (state === 'drawer') {
      const visible = [...document.querySelectorAll<HTMLButtonElement>('[data-testid=baseline-tile-today-vlg-7]')].find(button => button.offsetParent !== null)
      visible?.click()
      await until('[data-testid=baseline-drawer]')
    }
    if (state === 'refresh-declined') await until('[data-testid=baseline-banner-notice]')
    ready.value = true
  } catch (error) {
    failed.value = error instanceof Error ? error.message : String(error)
  }
})
</script>

<template>
  <div data-testid="baseline-report-harness" :data-state="state" :data-ready="ready" :data-error="failed ?? undefined" class="min-h-full bg-background text-foreground">
    <ClientOnly>
      <div data-testid="baseline-report-frame">
        <ReportScreen :reports="screen" />
      </div>
    </ClientOnly>
  </div>
</template>
