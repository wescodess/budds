<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import BaselineReport from '~/components/learn/measurement-report/BaselineReport.vue'
import type { ReportTransport } from '~/components/learn/measurement-report/model'
import type { LearnV2Report, LearnV2ReportDiscovery } from '~~/convex/lib/learnV2PublicContract'
import {
  FIXTURE_NOW, SCENARIOS, admission, aggregatePage, cellPages, discovery, sealedManifest, unavailableManifest,
} from '~~/tests/fixtures/learn-v2-baseline-dashboard'

definePageMeta({ layout: 'default', navActive: 'baseline-report' })
useHead({ title: 'Baseline report fixture', htmlAttrs: { lang: 'en' } })

// Static, synthetic report DTOs parsed by the shared report schemas, for design
// captures only. They hold aggregates, never learner rows or private content.
const states = [
  'complete', 'partial', 'three-populations', 'withheld', 'unreported', 'protocol', 'no-eligible', 'stale', 'failed',
  'no-report', 'building', 'building-first', 'denied', 'refresh-declined', 'drawer', 'loading',
] as const
type State = typeof states[number]
const route = useRoute()
const state: State = states.find(value => value === route.query.state) ?? states[0]
const ready = ref(false)
const failed = ref<string | null>(null)

const FULL = admission('published', 'not_admitted', 'not_admitted')
const sealed = { reportRunId: 'run_sealed' }
type Run = { manifest: LearnV2Report, cells?: ReturnType<typeof SCENARIOS.complete> }
const building: Run = { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() }
const fixtures: Record<State, { discovery: LearnV2ReportDiscovery, runs: Record<string, Run | Error>, ready: string }> = {
  'complete': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } }, ready: '[data-view=sealed]' },
  'partial': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } }, ready: '[data-view=sealed]' },
  'three-populations': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: admission('published', 'published', 'published') }), cells: SCENARIOS.threePopulations() } }, ready: '[data-view=sealed]' },
  'withheld': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: admission('published', 'withheld', 'not_admitted') }), cells: SCENARIOS.partial() } }, ready: '[data-view=sealed]' },
  'unreported': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed'), cells: SCENARIOS.complete() } }, ready: '[data-view=sealed]' },
  'protocol': { discovery: discovery({ reportRunId: 'run_x' }), runs: { run_x: { manifest: unavailableManifest('disabled', ['disabled', 'protocol_not_frozen']) } }, ready: '[data-placeholder=protocol_not_frozen]' },
  'no-eligible': { discovery: discovery({ reportRunId: 'run_x' }), runs: { run_x: { manifest: unavailableManifest('failed', ['no_eligible_population'], admission('withheld', 'withheld', 'withheld')) } }, ready: '[data-placeholder=no_eligible_population]' },
  'stale': { discovery: discovery(sealed), runs: { run_sealed: { manifest: unavailableManifest('stale', ['source_invalidated']) } }, ready: '[data-placeholder=stale]' },
  'failed': { discovery: discovery({ reportRunId: 'run_x' }), runs: { run_x: { manifest: unavailableManifest('failed', ['source_incomplete']) } }, ready: '[data-placeholder=failed]' },
  'no-report': { discovery: discovery(), runs: {}, ready: '[data-placeholder=no_report]' },
  'building': { discovery: discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs: { run_sealed: building, run_next: building }, ready: '[data-view=sealed]' },
  'building-first': { discovery: discovery({ reportRunId: 'run_next', cutoff: FIXTURE_NOW }), runs: { run_next: { manifest: unavailableManifest('building', ['report_building']) } }, ready: '[data-placeholder=building]' },
  'denied': { discovery: discovery(sealed), runs: { run_sealed: new Error('Learn access denied') }, ready: '[data-view=denied]' },
  'refresh-declined': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.complete() } }, ready: '[data-view=sealed]' },
  'drawer': { discovery: discovery(sealed), runs: { run_sealed: { manifest: sealedManifest('run_sealed', { populationAdmission: FULL }), cells: SCENARIOS.partial() } }, ready: '[data-view=sealed]' },
  'loading': { discovery: discovery(sealed), runs: {}, ready: '[data-view=loading]' },
}
const fixture = fixtures[state]
useState('learn-report-discovery', () => fixture.discovery).value = fixture.discovery
const read = (id: string) => {
  const run = fixture.runs[id]
  if (run instanceof Error) throw run
  if (!run) throw new Error(`Unknown fixture run ${id}`)
  return run
}
const pageAt = (id: string, cursor: string | null) => cellPages(id, read(id).cells ?? [])[cursor === null ? 0 : Number(cursor) / 8]!
const transport: ReportTransport = {
  readManifest: async id => state === 'loading' ? new Promise(() => {}) : read(id).manifest,
  readCells: async (id, cursor) => read(id).manifest.status === 'sealed' ? pageAt(id, cursor) : read(id).manifest,
  request: async () => ({ version: 'learn-v2.measurement-report.v3', status: 'unavailable', reasonCodes: ['protocol_not_frozen'] }),
  download: async (id, cursor) => aggregatePage(read(id).manifest, pageAt(id, cursor)),
}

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
        <BaselineReport :discovery="fixture.discovery" :transport="transport" :now="() => FIXTURE_NOW" />
      </div>
    </ClientOnly>
  </div>
</template>
