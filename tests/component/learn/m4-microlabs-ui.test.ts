import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DECLARATIVE_MICROLAB_TEMPLATES,
  MICROLAB_PROVENANCE_LABELS,
  MICROLAB_T0_PROVENANCE_LABEL,
  MICROLAB_T1_PROVENANCE_LABEL,
  MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
  getDeclarativeMicroLabTemplateById,
  projectPublicMicroLabTemplate,
  validateMicroLabTemplateEnvelope,
  type MicroLabTemplateEnvelope,
} from '~~/shared/learn-m4-microlabs'
import MicroLabQuietVoidSheet from '~/components/learn-v2/microlabs/MicroLabQuietVoidSheet.vue'
import { useLearnM4MicroLab } from '~/composables/useLearnM4MicroLab'
import {
  LEARN_M4_MICROLAB_ENTRY_ENABLED,
  MicroLabQuietVoidSheetEntry,
} from '~/lib/learn-m4-microlab-entry'
import {
  MICROLAB_UNGRADED_LABEL,
  computeMicroLabTemplateFingerprint,
  projectSafeMicroLabEnvelope,
} from '~/utils/learn-m4-microlab-ui'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')

function cloneTemplate(labId: string): Record<string, unknown> {
  const found = getDeclarativeMicroLabTemplateById(labId)
  if (!found) throw new Error(`Missing reference micro-lab template: ${labId}`)
  return structuredClone(found) as unknown as Record<string, unknown>
}

function buildRightsDependentTemplate(
  tier: 'T0' | 'T1' = 'T1',
  labId = 'bfs-queue-traversal',
): MicroLabTemplateEnvelope {
  const base = cloneTemplate(labId)
  base.provenanceTier = tier
  base.provenanceLabel = tier === 'T0' ? MICROLAB_T0_PROVENANCE_LABEL : MICROLAB_T1_PROVENANCE_LABEL
  base.rightsDependent = true
  base.sourceDependencies = [
    {
      canonicalUrl: 'https://open-algorithms.example.org/chapters/bfs-traversal/',
      license: 'CC-BY-4.0',
      attribution: 'Open Algorithms Collective, Graph Traversal Chapter, CC-BY-4.0.',
    },
    {
      canonicalUrl: 'https://open-algorithms.example.org/chapters/queues?v=2&lang=en',
      license: 'CC0-1.0',
      attribution: 'Open Data Structures Reference, FIFO Queues, CC0-1.0.',
    },
  ]
  return validateMicroLabTemplateEnvelope(base)
}

function mountSheet(overrides: Partial<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  template: unknown
  withdrawnCanonicalUrls: ReadonlySet<string> | ReadonlyArray<string> | null
  subjectTitle: string | null
  autoplayIntervalMs: number
}> = {}) {
  return mount(MicroLabQuietVoidSheet, {
    props: {
      enabled: overrides.enabled ?? true,
      checkingAccess: overrides.checkingAccess ?? false,
      showBackAction: overrides.showBackAction ?? true,
      template: overrides.template !== undefined
        ? overrides.template
        : getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer'),
      withdrawnCanonicalUrls: overrides.withdrawnCanonicalUrls ?? null,
      subjectTitle: overrides.subjectTitle ?? 'Algebra Foundations',
      autoplayIntervalMs: overrides.autoplayIntervalMs ?? 200,
    },
  })
}

afterEach(() => {
  vi.useRealTimers()
})

describe('M4-03 Declarative Tier 2 Micro-Labs UI (Quiet Void Sheet)', () => {
  describe('Default-off tree-shaking seam & static guardrails (G-07 / G-08)', () => {
    it('keeps entry seam strictly default-off with zero component export', () => {
      expect(LEARN_M4_MICROLAB_ENTRY_ENABLED).toBe(false)
      expect(MicroLabQuietVoidSheetEntry).toBeNull()
    })

    it('renders nothing and holds zero hydrated state when enabled is false, and wipes synchronously on true -> false', async () => {
      const template = getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')!
      const wrapperOff = mountSheet({ enabled: false, template })
      expect(wrapperOff.find('[data-testid="microlab-quiet-void-sheet"]').exists()).toBe(false)
      expect(wrapperOff.findAll('button, input, svg, table')).toHaveLength(0)

      const enabledRef = ref(true)
      const checkingRef = ref(false)
      const templateRef = ref<unknown>(getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!)
      const ctrl = useLearnM4MicroLab({
        enabled: enabledRef,
        checkingAccess: checkingRef,
        template: templateRef,
        autoplayIntervalMs: 100,
      })
      vi.useFakeTimers()
      ctrl.toggleAutoplay()
      expect(ctrl.isPlaying.value).toBe(true)
      expect(ctrl.hydratedSpec.value).not.toBeNull()
      const epochBefore = ctrl.controllerEpoch.value

      // Synchronous true -> false flip immediately stops timer and wipes all hydrated state
      enabledRef.value = false
      expect(ctrl.lifecycle.value).toBe('disabled')
      expect(ctrl.isPlaying.value).toBe(false)
      expect(ctrl.hydratedSpec.value).toBeNull()
      expect(ctrl.evaluation.value).toBeNull()
      expect(ctrl.accessibleFallback.value).toBeNull()
      expect(ctrl.projectedTemplate.value).toBeNull()
      expect(ctrl.controllerEpoch.value).toBeGreaterThan(epochBefore)

      vi.advanceTimersByTime(500)
      expect(ctrl.stepperIndex.value).toBe(0)
      expect(ctrl.isPlaying.value).toBe(false)
    })

    it('enforces zero optional boolean props, zero 100vh/100dvh, zero role=tablist, zero raw hex, zero <style>, and zero Math.random', () => {
      const componentsDir = resolve(REPO_ROOT, 'app/components/learn-v2/microlabs')
      const vueFiles = readdirSync(componentsDir)
        .filter(name => name.endsWith('.vue'))
        .sort()
        .map(name => resolve(componentsDir, name))
      expect(vueFiles.length).toBeGreaterThanOrEqual(4)

      for (const filePath of vueFiles) {
        const source = readFileSync(filePath, 'utf8')
        // G-08: Zero optional boolean props
        expect(source, filePath).not.toMatch(/\?\s*:\s*boolean\b/u)
        // Concept 2 & Design system invariants
        expect(source, filePath).not.toMatch(/100d?vh|min-h-screen|h-screen/u)
        expect(source, filePath).not.toMatch(/role=["']tablist["']/u)
        expect(source, filePath).not.toMatch(/<style\b/iu)
        expect(source, filePath).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/iu)
      }

      const logicFiles = [
        resolve(REPO_ROOT, 'app/composables/useLearnM4MicroLab.ts'),
        resolve(REPO_ROOT, 'app/utils/learn-m4-microlab-ui.ts'),
        resolve(REPO_ROOT, 'app/lib/learn-m4-microlab-entry.ts'),
      ]
      for (const filePath of logicFiles) {
        const source = readFileSync(filePath, 'utf8')
        const codeOnly = source
          .replace(/\/\*[\s\S]*?\*\//gu, '')
          .replace(/^\s*\/\/.*$/gmu, '')
        expect(codeOnly, filePath).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
      }
    })
  })

  describe('Engine 1: CurveSliderPlotterLab', () => {
    it('renders reference quadratic explorer, updates live via sliders, toggles accessible table, and resets defaults', async () => {
      const wrapper = mountSheet({
        template: getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')!,
        subjectTitle: 'Algebra Foundations',
      })

      expect(wrapper.get('[data-testid="microlab-ungraded-pill"]').text()).toBe(MICROLAB_UNGRADED_LABEL)
      expect(wrapper.get('[data-testid="microlab-provenance-pill"]').text()).toContain(MICROLAB_PROVENANCE_LABELS.T2)
      expect(wrapper.get('[data-testid="microlab-curve-svg"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="microlab-curve-origin-y"]').text()).toBe('0')

      // Adjust parameter k -> +3 shifts f(0) from 0 to 3
      const sliderK = wrapper.get('[data-testid="microlab-curve-slider-k"]')
      await sliderK.setValue('3')
      expect(wrapper.get('[data-testid="microlab-curve-param-value-k"]').text()).toBe('3 units')
      expect(wrapper.get('[data-testid="microlab-curve-origin-y"]').text()).toBe('3')

      // Toggle accessible numeric table fallback
      const fallbackToggle = wrapper.get('[data-testid="microlab-fallback-toggle"]')
      expect(fallbackToggle.attributes('aria-pressed')).toBe('false')
      await fallbackToggle.trigger('click')
      expect(fallbackToggle.attributes('aria-pressed')).toBe('true')
      expect(wrapper.find('[data-testid="microlab-curve-svg"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="microlab-accessible-table"]').text()).toContain('3')
      expect(wrapper.get('[data-testid="microlab-live-region"]').text()).toContain('accessible numeric table')

      // Toggle back to visual plot
      await fallbackToggle.trigger('click')
      expect(wrapper.get('[data-testid="microlab-curve-svg"]').exists()).toBe(true)

      // Reset restores k = 0 and f(0) = 0
      await wrapper.get('[data-testid="microlab-curve-reset"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-curve-param-value-k"]').text()).toBe('0 units')
      expect(wrapper.get('[data-testid="microlab-curve-origin-y"]').text()).toBe('0')
      expect(wrapper.get('[data-testid="microlab-live-region"]').text()).toContain('reset')
    })

    it('renders curves with mathematical discontinuities cleanly without NaN coordinates', () => {
      const discontinuousTemplate = validateMicroLabTemplateEnvelope({
        contractVersion: 'learn-v2.m4-microlab.v1',
        labId: 'reciprocal-discontinuity-lab',
        objectiveKey: 'calc-asymptotes',
        title: 'Reciprocal Discontinuity Explorer',
        summary: 'Observe how dividing by x introduces an undefined point at the origin.',
        provenanceTier: 'T2',
        awardsMastery: false,
        rightsDependent: false,
        sourceDependencies: [],
        spec: {
          engine: 'curve_slider_plotter',
          domain: { xMin: -2, xMax: 2 },
          xAxisLabel: 'x',
          yAxisLabel: 'y',
          sampleCount: 17,
          parameters: [
            { id: 'scale', label: 'Scale', min: 0.5, max: 2, step: 0.5, defaultValue: 1, unit: '' },
          ],
          curves: [
            {
              id: 'reciprocal',
              label: 'scale / x',
              expression: {
                op: 'div',
                left: { op: 'param', id: 'scale' },
                right: { op: 'var', name: 'x' },
              },
            },
          ],
        },
      })
      const wrapper = mountSheet({ template: discontinuousTemplate })
      const pathD = wrapper.get('[data-testid="microlab-curve-svg"] path').attributes('d') ?? ''
      expect(pathD).not.toContain('NaN')
      // Two separate subpaths (before and after x = 0 discontinuity)
      expect((pathD.match(/M /g) ?? []).length).toBeGreaterThanOrEqual(2)
    })
  })

  describe('Engine 2: AlgorithmStepperLab', () => {
    it('steps forward/back, plays/pauses deterministically with timer cleanup, resets, and toggles linear transcript', async () => {
      vi.useFakeTimers()
      const wrapper = mountSheet({
        template: getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!,
        subjectTitle: 'Graph Algorithms',
        autoplayIntervalMs: 120,
      })

      expect(wrapper.get('[data-testid="microlab-algorithm-svg"]').exists()).toBe(true)
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')
      expect(wrapper.get('[data-testid="microlab-stepper-back"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="microlab-state-token-queue"]').text()).toContain('[nA]')

      // Step forward manually
      await wrapper.get('[data-testid="microlab-stepper-next"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')
      expect(wrapper.get('[data-testid="microlab-state-token-queue"]').text()).toContain('[nB, nC]')
      expect(wrapper.get('[data-testid="microlab-algorithm-caption"]').text()).toContain('Pop A')

      // Step back
      await wrapper.get('[data-testid="microlab-stepper-back"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')

      // Play advances across steps and stops cleanly at the last step
      const playBtn = wrapper.get('[data-testid="microlab-stepper-play"]')
      await playBtn.trigger('click')
      expect(playBtn.text()).toContain('Pause')
      vi.advanceTimersByTime(125)
      await nextTick()
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')

      // Pause stops autoplay cleanly
      await playBtn.trigger('click')
      expect(playBtn.text()).toContain('Play')
      vi.advanceTimersByTime(500)
      await nextTick()
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')

      // Toggle accessible linear transcript
      await wrapper.get('[data-testid="microlab-fallback-toggle"]').trigger('click')
      const transcriptItems = wrapper.findAll('[data-testid="microlab-algorithm-transcript"] li')
      expect(transcriptItems).toHaveLength(4)
      expect(transcriptItems[1]!.attributes('aria-current')).toBe('step')

      // Reset returns to Step 1
      await wrapper.get('[data-testid="microlab-stepper-reset"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')

      // Start play again and unmount — timer must clear with zero errors
      await playBtn.trigger('click')
      wrapper.unmount()
      vi.advanceTimersByTime(500)
    })
  })

  describe('Engine 3: ProbabilitySimulatorLab (Monte Carlo & Discrete Bayes)', () => {
    it('renders seeded binomial simulator, updates trials/p/seed, reseeds deterministically, and toggles summary table', async () => {
      const wrapper = mountSheet({
        template: getDeclarativeMicroLabTemplateById('binomial-sampling-simulator')!,
        subjectTitle: 'Probability & Reasoning',
      })

      expect(wrapper.get('[data-testid="microlab-probability-svg"]').exists()).toBe(true)
      const initialHeader = wrapper.get('[data-testid="microlab-probability-header-title"]').text()
      expect(initialHeader).toContain('Seed 20261215')
      expect(wrapper.get('[data-testid="microlab-prob-theoretical-mean"]').text()).toBe('7')

      // Adjust probability p from 0.35 -> 0.50 updates theoretical mean from 7 to 10
      await wrapper.get('[data-testid="microlab-prob-p"]').setValue('0.5')
      expect(wrapper.get('[data-testid="microlab-prob-theoretical-mean"]').text()).toBe('10')

      // Reseed produces a different deterministic seed
      const seedBefore = wrapper.get('[data-testid="microlab-prob-seed"]').element as HTMLInputElement
      const prevSeedVal = seedBefore.value
      await wrapper.get('[data-testid="microlab-prob-reseed"]').trigger('click')
      const nextSeedVal = (wrapper.get('[data-testid="microlab-prob-seed"]').element as HTMLInputElement).value
      expect(nextSeedVal).not.toBe(prevSeedVal)

      // Toggle accessible summary table
      await wrapper.get('[data-testid="microlab-fallback-toggle"]').trigger('click')
      expect(wrapper.find('[data-testid="microlab-probability-svg"]').exists()).toBe(false)
      expect(wrapper.get('[data-testid="microlab-accessible-table"]').text()).toContain('Relative Frequency')

      // Reset restores default seed and theoretical mean
      await wrapper.get('[data-testid="microlab-prob-reset"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-probability-header-title"]').text()).toContain('Seed 20261215')
      expect(wrapper.get('[data-testid="microlab-prob-theoretical-mean"]').text()).toBe('7')
    })

    it('renders discrete Bayes reference template and updates posterior interactively', async () => {
      const wrapper = mountSheet({
        template: getDeclarativeMicroLabTemplateById('diagnostic-bayes-updater')!,
        subjectTitle: 'Probability & Reasoning',
      })

      expect(wrapper.get('[data-testid="microlab-bayes-chart"]').exists()).toBe(true)
      const initialEvidence = wrapper.get('[data-testid="microlab-bayes-evidence-prob"]').text()
      expect(Number(initialEvidence)).toBeCloseTo(0.068, 3)

      // Update prior of condition-present to 0.50 -> changes evidence probability
      await wrapper.get('[data-testid="microlab-bayes-prior-condition-present"]').setValue('0.5')
      const updatedEvidence = wrapper.get('[data-testid="microlab-bayes-evidence-prob"]').text()
      expect(Number(updatedEvidence)).toBeCloseTo(0.5, 3)

      // Toggle summary table fallback
      await wrapper.get('[data-testid="microlab-fallback-toggle"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-accessible-table"]').text()).toContain('Posterior P(H|E)')
    })
  })

  describe('Pending Access (checkingAccess), Same-ID Content Refresh & Synchronous Rights-Withdrawal Suppression', () => {
    it('disables ALL interactive controls while checkingAccess is true and unlocks cleanly on confirmation', async () => {
      vi.useFakeTimers()
      const wrapper = mountSheet({
        template: getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!,
        checkingAccess: true,
        showBackAction: true,
      })

      expect(wrapper.get('[data-testid="microlab-pending-access-banner"]').text()).toContain('Confirming workspace access')
      const buttons = wrapper.findAll('button')
      expect(buttons.length).toBeGreaterThan(0)
      for (const btn of buttons) {
        expect(btn.attributes('disabled')).toBeDefined()
      }

      // Clicking disabled play or next cannot advance state
      await wrapper.get('[data-testid="microlab-stepper-next"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')

      // Unlocking checkingAccess enables controls
      await wrapper.setProps({ checkingAccess: false })
      expect(wrapper.find('[data-testid="microlab-pending-access-banner"]').exists()).toBe(false)
      await wrapper.get('[data-testid="microlab-stepper-next"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')

      // Starting autoplay then flipping checkingAccess -> true immediately stops autoplay and disables controls
      await wrapper.get('[data-testid="microlab-stepper-play"]').trigger('click')
      await wrapper.setProps({ checkingAccess: true })
      vi.advanceTimersByTime(600)
      await nextTick()
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')
      for (const btn of wrapper.findAll('button')) {
        expect(btn.attributes('disabled')).toBeDefined()
      }
    })

    it('bumps controllerEpoch, stops autoplay, clears stale state, and rehydrates on same-labId template content revision', async () => {
      vi.useFakeTimers()
      const initialTemplate = getDeclarativeMicroLabTemplateById('bfs-queue-traversal')!
      const wrapper = mountSheet({
        template: initialTemplate,
        autoplayIntervalMs: 120,
      })

      const epoch1 = Number(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-epoch'))
      await wrapper.get('[data-testid="microlab-stepper-next"]').trigger('click')
      await wrapper.get('[data-testid="microlab-stepper-play"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')

      // Re-passing an identical deep clone preserves state and does NOT bump epoch
      await wrapper.setProps({ template: structuredClone(initialTemplate) })
      expect(Number(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-epoch'))).toBe(epoch1)
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 2 / 4')

      // Same labId (`bfs-queue-traversal`), revised execution-relevant step caption
      const revised = cloneTemplate('bfs-queue-traversal')
      const revisedSpec = revised.spec as { steps: Array<{ caption: string }> }
      revisedSpec.steps[0]!.caption = 'Revised step 0 explanation: seed the queue with start vertex A.'
      expect(computeMicroLabTemplateFingerprint(revised)).not.toBe(computeMicroLabTemplateFingerprint(initialTemplate))

      await wrapper.setProps({ template: revised })
      const epoch2 = Number(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-epoch'))
      expect(epoch2).toBeGreaterThan(epoch1)
      // Autoplay stopped and stale step index cleared back to Step 1 / 4 with revised copy
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')
      expect(wrapper.get('[data-testid="microlab-algorithm-caption"]').text()).toContain('Revised step 0 explanation')
      expect(wrapper.get('[data-testid="microlab-stepper-play"]').text()).toContain('Play')

      // Advancing fake timers proves old autoplay timer cannot advance the new epoch
      vi.advanceTimersByTime(600)
      await nextTick()
      expect(wrapper.get('[data-testid="microlab-stepper-progress"]').text()).toBe('Step 1 / 4')
    })

    it('synchronously stops autoplay and wipes ALL controls, visuals, and transcripts on mid-session rights withdrawal (G-01)', async () => {
      vi.useFakeTimers()
      const rightsTemplate = buildRightsDependentTemplate('T1', 'bfs-queue-traversal')
      const wrapper = mountSheet({
        template: rightsTemplate,
        showBackAction: true,
        autoplayIntervalMs: 100,
      })

      // Verify T1 provenance badge & source attribution are active initially
      expect(wrapper.get('[data-testid="microlab-provenance-pill"]').text()).toContain('T1')
      expect(wrapper.get('[data-testid="microlab-source-attribution"]').exists()).toBe(true)

      // Open accessible fallback transcript AND start autoplay
      await wrapper.get('[data-testid="microlab-fallback-toggle"]').trigger('click')
      expect(wrapper.get('[data-testid="microlab-algorithm-transcript"]').exists()).toBe(true)
      await wrapper.get('[data-testid="microlab-stepper-play"]').trigger('click')

      const epochBeforeWithdrawal = Number(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-epoch'))

      // Trigger live canonical rights withdrawal with case/trailing-slash variation
      await wrapper.setProps({
        withdrawnCanonicalUrls: ['HTTPS://OPEN-ALGORITHMS.EXAMPLE.ORG/chapters/bfs-traversal'],
      })

      const sheet = wrapper.get('[data-testid="microlab-quiet-void-sheet"]')
      expect(sheet.attributes('data-lifecycle')).toBe('suppressed')
      expect(Number(sheet.attributes('data-epoch'))).toBeGreaterThan(epochBeforeWithdrawal)

      // Verbatim suppression notice rendered
      expect(wrapper.get('[data-testid="microlab-suppression-notice"]').text()).toBe(MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE)

      // ZERO interactive controls, ZERO plot/step/sim visuals, ZERO transcripts, ZERO source attribution
      expect(wrapper.findAll('button, input, select, textarea, a, details')).toHaveLength(0)
      expect(wrapper.find('[data-testid="microlab-algorithm-frame"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="microlab-algorithm-svg"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="microlab-algorithm-transcript"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="microlab-source-attribution"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="microlab-summary"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('Pop A from the front of the queue')
      expect(wrapper.text()).not.toContain('Open Algorithms Collective')

      // Advancing timers proves autoplay timer was stopped synchronously
      vi.advanceTimersByTime(600)
      await nextTick()
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('suppressed')
    })

    it('fails closed when receiving a pre-projected suppressed DTO even if stale fields are attached', () => {
      const rightsTemplate = buildRightsDependentTemplate('T0', 'quadratic-vertex-explorer')
      const suppressedDto = projectPublicMicroLabTemplate(rightsTemplate, [
        'https://open-algorithms.example.org/chapters/bfs-traversal',
      ])
      const pollutedSuppressed = {
        ...suppressedDto,
        spec: rightsTemplate.spec,
        summary: 'Leaked stale summary that must be wiped',
      }
      const result = projectSafeMicroLabEnvelope(pollutedSuppressed)
      expect(result.status).toBe('suppressed')
      expect(result.template?.spec).toBeNull()
      expect(result.template?.summary).toBeNull()
      expect(result.template?.accessibleFallback).toBeNull()
      expect(result.template?.sourceDependencies).toEqual([])
      expect(result.template?.suppressionNotice).toBe(MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE)
    })

    it('clears source-derived liveAnnouncement on ready -> pending_access -> suppressed and across same-labId revisions (G-01)', async () => {
      const template = buildRightsDependentTemplate('T1', 'bfs-queue-traversal')
      const wrapper = mountSheet({ template, checkingAccess: false, withdrawnCanonicalUrls: [] })
      const liveRegion = wrapper.get('[data-testid="microlab-live-region"]')

      // Step forward in ready state so liveAnnouncement holds source-derived step label text
      await wrapper.get('[data-testid="microlab-stepper-next"]').trigger('click')
      expect(liveRegion.text()).toContain('Step 2 of')
      const stepLabelAnnouncement = liveRegion.text()

      // Enter pending_access -> then trigger canonical rights withdrawal
      await wrapper.setProps({ checkingAccess: true })
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('pending_access')

      await wrapper.setProps({
        withdrawnCanonicalUrls: [template.sourceDependencies[0]!.canonicalUrl],
      })
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('suppressed')
      expect(liveRegion.text()).toBe(MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE)
      expect(liveRegion.text()).not.toContain('Step 2 of')
      expect(liveRegion.text()).not.toBe(stepLabelAnnouncement)

      // Clear withdrawal and apply a same-labId content revision -> liveAnnouncement resets cleanly
      const revised = buildRightsDependentTemplate('T1', 'bfs-queue-traversal')
      revised.title = 'Breadth-First Search Queue Order (Revised)'
      await wrapper.setProps({
        checkingAccess: false,
        withdrawnCanonicalUrls: [],
        template: revised,
      })
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('ready')
      expect(liveRegion.text()).toBe('')
    })

    it('keeps exposed controller state opaque and free of withdrawn, rejected, or disabled content (Invariants 1 & 2)', async () => {
      const template = buildRightsDependentTemplate('T1', 'bfs-queue-traversal')
      const fp = computeMicroLabTemplateFingerprint(template)
      expect(fp).toMatch(/^mlfp_[0-9a-f]{32}$/)
      expect(fp).not.toContain('Pop A from the front')
      expect(fp).not.toContain('open-algorithms.example.org')

      const wrapper = mountSheet({
        template,
        subjectTitle: 'Custom Algorithms Track',
        checkingAccess: false,
        withdrawnCanonicalUrls: [],
      })

      // 1. Rights withdrawal clears templateFingerprint and retains zero withdrawn captions/URLs in exposed controller
      await wrapper.setProps({ checkingAccess: true })
      await wrapper.setProps({
        withdrawnCanonicalUrls: [template.sourceDependencies[0]!.canonicalUrl],
      })
      expect(wrapper.vm.controller.lifecycle.value).toBe('suppressed')
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      const suppressedSnapshot = JSON.stringify({
        fp: wrapper.vm.controller.templateFingerprint.value,
        tpl: wrapper.vm.controller.projectedTemplate.value,
        spec: wrapper.vm.controller.hydratedSpec.value,
        evalState: wrapper.vm.controller.evaluation.value,
        fallback: wrapper.vm.controller.accessibleFallback.value,
        announcement: wrapper.vm.controller.liveAnnouncement.value,
      })
      expect(suppressedSnapshot).not.toContain('Pop A from the front')
      expect(suppressedSnapshot).not.toContain('Open Algorithms Collective')
      expect(suppressedSnapshot).not.toContain('open-algorithms.example.org')

      // 2. Disable clears templateFingerprint AND resets safeSubjectTitle
      await wrapper.setProps({ enabled: false })
      expect(wrapper.vm.controller.lifecycle.value).toBe('disabled')
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(wrapper.vm.controller.safeSubjectTitle.value).not.toContain('Custom Algorithms Track')

      // 3. Rejected #20 envelope leaves zero forbidden material in templateFingerprint or exposed controller
      const tainted = cloneTemplate('quadratic-vertex-explorer')
      tainted.summary = 'Internal rubricCriteria: SENTINEL_SECRET_RUBRIC_9931'
      await wrapper.setProps({ enabled: true, checkingAccess: false, withdrawnCanonicalUrls: [], template: tainted })
      expect(wrapper.vm.controller.lifecycle.value).toBe('unavailable')
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')
      expect(JSON.stringify({
        fp: wrapper.vm.controller.templateFingerprint.value,
        tpl: wrapper.vm.controller.projectedTemplate.value,
        spec: wrapper.vm.controller.hydratedSpec.value,
        msg: wrapper.vm.controller.unavailableMessage.value,
      })).not.toContain('SENTINEL_SECRET_RUBRIC_9931')
    })

    it('rejects split Learn Standard #20 disclosure across the subjectTitle-to-title display boundary (even when source-withdrawn)', async () => {
      const splitAcrossSubject = buildRightsDependentTemplate('T1', 'quadratic-vertex-explorer')
      splitAcrossSubject.title = 'is B for this exercise'
      const wrapper = mountSheet({
        template: splitAcrossSubject,
        subjectTitle: 'The correct answer',
        showBackAction: false,
      })
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wrapper.get('[data-testid="microlab-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wrapper.text()).not.toContain('The correct answer')
      expect(wrapper.text()).not.toContain('is B for this exercise')
      expect(wrapper.vm.controller.templateFingerprint.value).toBe('')

      // Withdrawing the backing source MUST keep it disclosure_rejected (never flip to suppressed with both heading halves exposed)
      await wrapper.setProps({
        withdrawnCanonicalUrls: [splitAcrossSubject.sourceDependencies[0]!.canonicalUrl],
      })
      expect(wrapper.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(wrapper.get('[data-testid="microlab-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(wrapper.text()).not.toContain('The correct answer')
      expect(wrapper.text()).not.toContain('is B for this exercise')
    })
  })

  describe('Learn Standard #20 Structural Isolation across primary, secondary, and split fields (G-03)', () => {
    it('rejects #20 disclosure in primary summary, secondary annotation/caption, split fields, and subjectTitle with zero DOM leak', () => {
      // 1. Secondary field inside curve annotations
      const taintedAnnotation = cloneTemplate('quadratic-vertex-explorer')
      ;(taintedAnnotation.spec as { annotations: Array<{ id: string, x: number, text: string }> }).annotations = [
        { id: 'ann-leak', x: 0, text: 'Use grading criteria weightPercent = 40 for this parabola.' },
      ]
      const w1 = mountSheet({ template: taintedAnnotation })
      expect(w1.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w1.get('[data-testid="microlab-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w1.text()).not.toContain('grading criteria')
      expect(w1.text()).not.toContain('weightPercent')
      expect(w1.find('[data-testid="microlab-curve-frame"]').exists()).toBe(false)

      // 2. Secondary field inside algorithm step caption
      const taintedStep = cloneTemplate('bfs-queue-traversal')
      ;(taintedStep.spec as { steps: Array<{ caption: string }> }).steps[1]!.caption = 'The rubric requires visiting B before C.'
      const w2 = mountSheet({ template: taintedStep })
      expect(w2.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w2.get('[data-testid="microlab-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w2.text()).not.toContain('rubric')

      // 3. Split-across-field disclosure (title ends with "answer", summary starts with "key")
      const splitLeak = cloneTemplate('quadratic-vertex-explorer')
      splitLeak.title = 'Vertex exploration answer'
      splitLeak.summary = 'key points move along the symmetry axis as h changes.'
      const w3 = mountSheet({ template: splitLeak })
      expect(w3.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w3.get('[data-testid="microlab-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(w3.text()).not.toContain('Vertex exploration answer')

      // 4. Secondary subjectTitle prop containing forbidden disclosure
      const w4 = mountSheet({
        template: getDeclarativeMicroLabTemplateById('quadratic-vertex-explorer')!,
        subjectTitle: 'Held-out assessment rubric overview',
      })
      expect(w4.get('[data-testid="microlab-quiet-void-sheet"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(w4.text()).not.toContain('rubric')
      expect(w4.text()).not.toContain('Held-out')
    })

    it('validates all 4 canonical reference templates cleanly without false positives', () => {
      expect(DECLARATIVE_MICROLAB_TEMPLATES).toHaveLength(4)
      for (const template of DECLARATIVE_MICROLAB_TEMPLATES) {
        const res = projectSafeMicroLabEnvelope(template)
        expect(res.status, template.labId).toBe('ready')
        expect(res.template?.awardsMastery).toBe(false)
      }
    })
  })
})
