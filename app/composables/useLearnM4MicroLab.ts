import {
  computed,
  getCurrentScope,
  onScopeDispose,
  readonly,
  ref,
  shallowRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import {
  MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE,
  type AlgorithmStepperEvaluation,
  type CurveSliderPlotterEvaluation,
  type DiscreteBayesOverrides,
  type MicroLabAccessibleFallback,
  type MicroLabSpec,
  type MonteCarloDistribution,
  type MonteCarloOverrides,
  type ProbabilityBayesSimulatorEvaluation,
  type PublicMicroLabTemplate,
} from '#shared/learn-m4-microlabs'
import {
  MICROLAB_DEFAULT_SUBJECT_TITLE,
  assertCombinedMicroLabStandard20Clean,
  clampMonteCarloSeed,
  clampMonteCarloTrials,
  computeMicroLabTemplateFingerprint,
  computeNextDeterministicSeed,
  evaluateAlgorithmStepper,
  evaluateCurveSliderPlotter,
  evaluateProbabilitySimulator,
  formatMicroLabNumber,
  normalizeWithdrawnUrlList,
  projectSafeMicroLabEnvelope,
  validateSecondaryDisplayText,
  type MicroLabUiLifecycle,
  type MicroLabUnavailableReason,
} from '~/utils/learn-m4-microlab-ui'

export interface UseLearnM4MicroLabOptions {
  readonly enabled: MaybeRefOrGetter<boolean>
  readonly checkingAccess: MaybeRefOrGetter<boolean>
  readonly template: MaybeRefOrGetter<unknown>
  readonly withdrawnCanonicalUrls?: MaybeRefOrGetter<ReadonlySet<string> | ReadonlyArray<string> | null | undefined>
  readonly subjectTitle?: MaybeRefOrGetter<string | null | undefined>
  readonly autoplayIntervalMs?: number
}

export type MicroLabEvaluation =
  | CurveSliderPlotterEvaluation
  | AlgorithmStepperEvaluation
  | ProbabilityBayesSimulatorEvaluation

export function useLearnM4MicroLab(options: UseLearnM4MicroLabOptions) {
  const autoplayIntervalMs = Math.max(50, options.autoplayIntervalMs ?? 1400)

  const controllerEpoch = ref(0)
  const templateFingerprint = ref<string>('')
  const lifecycle = ref<MicroLabUiLifecycle>('disabled')
  const unavailableReason = ref<MicroLabUnavailableReason | null>(null)
  const unavailableMessage = ref<string | null>(null)

  const projectedTemplate = shallowRef<PublicMicroLabTemplate | null>(null)
  const hydratedSpec = shallowRef<MicroLabSpec | null>(null)
  const evaluation = shallowRef<MicroLabEvaluation | null>(null)
  const accessibleFallback = shallowRef<MicroLabAccessibleFallback | null>(null)

  const suppressionNotice = ref<string | null>(null)
  const withdrawnSourceCount = ref(0)
  const safeSubjectTitle = ref<string>(MICROLAB_DEFAULT_SUBJECT_TITLE)

  const showAccessibleFallback = ref(false)
  const liveAnnouncement = ref('')

  // Engine-specific interactive state
  const curveParameters = ref<Record<string, number>>({})
  const stepperIndex = ref(0)
  const isPlaying = ref(false)
  const monteCarloOverrides = ref<MonteCarloOverrides | null>(null)
  const discreteBayesOverrides = ref<DiscreteBayesOverrides | null>(null)

  let autoplayTimer: ReturnType<typeof setInterval> | null = null

  function stopAutoplay(): void {
    if (autoplayTimer !== null) {
      clearInterval(autoplayTimer)
      autoplayTimer = null
    }
    isPlaying.value = false
  }

  function wipeHydratedInteractiveState(): void {
    stopAutoplay()
    hydratedSpec.value = null
    evaluation.value = null
    accessibleFallback.value = null
    curveParameters.value = {}
    stepperIndex.value = 0
    monteCarloOverrides.value = null
    discreteBayesOverrides.value = null
    showAccessibleFallback.value = false
    liveAnnouncement.value = ''
  }

  function wipeAllClientState(): void {
    wipeHydratedInteractiveState()
    projectedTemplate.value = null
    suppressionNotice.value = null
    withdrawnSourceCount.value = 0
    unavailableReason.value = null
    unavailableMessage.value = null
    liveAnnouncement.value = ''
  }

  function recomputeCurrentEvaluation(): boolean {
    const spec = hydratedSpec.value
    if (!spec) {
      evaluation.value = null
      accessibleFallback.value = null
      return false
    }

    try {
      let nextEval: MicroLabEvaluation
      if (spec.engine === 'curve_slider_plotter') {
        nextEval = evaluateCurveSliderPlotter(spec, curveParameters.value)
        curveParameters.value = { ...nextEval.resolvedParameters }
      }
      else if (spec.engine === 'algorithm_stepper') {
        nextEval = evaluateAlgorithmStepper(spec, stepperIndex.value)
        stepperIndex.value = nextEval.currentStepIndex
      }
      else if (spec.mode === 'monte_carlo_distribution') {
        nextEval = evaluateProbabilitySimulator(spec, monteCarloOverrides.value ?? undefined)
      }
      else {
        nextEval = evaluateProbabilitySimulator(spec, discreteBayesOverrides.value ?? undefined)
      }

      evaluation.value = nextEval
      accessibleFallback.value = nextEval.accessibleFallback
      return true
    }
    catch {
      stopAutoplay()
      evaluation.value = null
      accessibleFallback.value = null
      unavailableReason.value = 'evaluation_error'
      unavailableMessage.value = 'Model update paused due to a numeric boundary error. Reset to defaults to continue exploring.'
      return false
    }
  }

  function initializeEngineStateFromSpec(spec: MicroLabSpec): void {
    stopAutoplay()
    curveParameters.value = {}
    stepperIndex.value = 0
    monteCarloOverrides.value = null
    discreteBayesOverrides.value = null
    showAccessibleFallback.value = false
    liveAnnouncement.value = ''

    if (spec.engine === 'curve_slider_plotter') {
      const defaults: Record<string, number> = {}
      for (const param of spec.parameters) {
        defaults[param.id] = param.defaultValue
      }
      curveParameters.value = defaults
    }
    else if (spec.engine === 'algorithm_stepper') {
      stepperIndex.value = 0
    }
    else if (spec.mode === 'monte_carlo_distribution') {
      monteCarloOverrides.value = {
        trials: spec.trials,
        bins: spec.bins,
        seed: spec.seed,
        distribution: { ...spec.distribution },
      }
    }
    else {
      const priors: Record<string, number> = {}
      const likelihoods: Record<string, number> = {}
      for (const hyp of spec.hypotheses) {
        priors[hyp.id] = hyp.prior
        likelihoods[hyp.id] = hyp.likelihood
      }
      discreteBayesOverrides.value = { priors, likelihoods }
    }
  }

  let lastAppliedFingerprint = ''
  let lastEnabled = false
  let lastLifecycle: MicroLabUiLifecycle = 'disabled'

  function syncControllerState(): void {
    const enabled = Boolean(toValue(options.enabled))
    const checkingAccess = Boolean(toValue(options.checkingAccess))
    const rawTemplate = toValue(options.template)
    const rawWithdrawn = options.withdrawnCanonicalUrls ? toValue(options.withdrawnCanonicalUrls) : undefined
    const rawSubject = options.subjectTitle ? toValue(options.subjectTitle) : undefined

    // 1. Highest precedence: enabled === false immediately wipes all hydrated state
    if (!enabled) {
      const wasActive = lastEnabled || projectedTemplate.value !== null || hydratedSpec.value !== null
      if (wasActive || controllerEpoch.value === 0) {
        controllerEpoch.value += 1
      }
      wipeAllClientState()
      safeSubjectTitle.value = MICROLAB_DEFAULT_SUBJECT_TITLE
      templateFingerprint.value = ''
      lastAppliedFingerprint = ''
      lifecycle.value = 'disabled'
      lastEnabled = false
      lastLifecycle = 'disabled'
      return
    }

    lastEnabled = true

    // Validate secondary text fields (#20 isolation)
    const subjectCheck = validateSecondaryDisplayText(rawSubject, MICROLAB_DEFAULT_SUBJECT_TITLE)
    safeSubjectTitle.value = subjectCheck.text
    if (!subjectCheck.ok) {
      controllerEpoch.value += 1
      wipeAllClientState()
      safeSubjectTitle.value = MICROLAB_DEFAULT_SUBJECT_TITLE
      templateFingerprint.value = ''
      lastAppliedFingerprint = ''
      lifecycle.value = 'unavailable'
      unavailableReason.value = 'disclosure_rejected'
      unavailableMessage.value = 'This interactive lab could not be verified for safe display and has been withheld.'
      lastLifecycle = 'unavailable'
      return
    }

    // Validate & project incoming envelope against live canonical withdrawals
    const nextFingerprint = rawTemplate === null || rawTemplate === undefined
      ? ''
      : computeMicroLabTemplateFingerprint(rawTemplate)
    const projection = projectSafeMicroLabEnvelope(rawTemplate, rawWithdrawn)

    // 1b. Display-order combined #20 boundary check across subjectTitle -> title -> summary
    //     MUST run BEFORE suppression so withdrawn templates cannot expose a split heading disclosure.
    if (projection.template) {
      try {
        assertCombinedMicroLabStandard20Clean(
          [safeSubjectTitle.value, projection.template.title, projection.template.summary],
          'Micro-lab display heading boundary',
        )
      }
      catch {
        controllerEpoch.value += 1
        wipeAllClientState()
        safeSubjectTitle.value = MICROLAB_DEFAULT_SUBJECT_TITLE
        templateFingerprint.value = ''
        lastAppliedFingerprint = ''
        lifecycle.value = 'unavailable'
        unavailableReason.value = 'disclosure_rejected'
        unavailableMessage.value = 'This interactive lab could not be verified for safe display and has been withheld.'
        lastLifecycle = 'unavailable'
        return
      }
    }

    // 2. Rights-withdrawal suppression ALWAYS fails closed immediately (even during pending access)
    if (projection.status === 'suppressed' && projection.template) {
      const transitioning = lastLifecycle !== 'suppressed' || lastAppliedFingerprint !== ''
      if (transitioning) {
        controllerEpoch.value += 1
      }
      wipeHydratedInteractiveState()
      projectedTemplate.value = projection.template
      suppressionNotice.value = MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE
      withdrawnSourceCount.value = Math.max(1, projection.template.withdrawnSourceCount)
      unavailableReason.value = null
      unavailableMessage.value = null
      templateFingerprint.value = ''
      lastAppliedFingerprint = ''
      lifecycle.value = 'suppressed'
      if (transitioning && (lastLifecycle === 'ready' || lastLifecycle === 'pending_access')) {
        liveAnnouncement.value = MICROLAB_WITHDRAWN_SUPPRESSION_NOTICE
      }
      lastLifecycle = 'suppressed'
      return
    }

    // 3. Rejected (#20 violation or malformed envelope) fails closed immediately
    if (projection.status === 'rejected') {
      if (lastLifecycle !== 'unavailable' || lastAppliedFingerprint !== '') {
        controllerEpoch.value += 1
      }
      wipeAllClientState()
      safeSubjectTitle.value = MICROLAB_DEFAULT_SUBJECT_TITLE
      templateFingerprint.value = ''
      lastAppliedFingerprint = ''
      lifecycle.value = 'unavailable'
      unavailableReason.value = projection.unavailableReason ?? 'invalid_envelope'
      unavailableMessage.value = projection.message ?? 'This interactive lab could not be verified and has been withheld.'
      lastLifecycle = 'unavailable'
      return
    }

    // 4. Empty template (unless checkingAccess is pending)
    if (projection.status === 'empty' || !projection.template || !projection.template.spec) {
      if (lastLifecycle !== (checkingAccess ? 'pending_access' : 'empty') || lastAppliedFingerprint !== '') {
        controllerEpoch.value += 1
      }
      wipeAllClientState()
      templateFingerprint.value = ''
      lastAppliedFingerprint = ''
      lifecycle.value = checkingAccess ? 'pending_access' : 'empty'
      lastLifecycle = lifecycle.value
      return
    }

    // 5. Valid available template: check full content fingerprint for same-ID revisions
    const contentChanged = nextFingerprint !== lastAppliedFingerprint || hydratedSpec.value === null
    if (contentChanged) {
      controllerEpoch.value += 1
      suppressionNotice.value = null
      withdrawnSourceCount.value = 0
      unavailableReason.value = null
      unavailableMessage.value = null
      projectedTemplate.value = projection.template
      hydratedSpec.value = projection.template.spec
      templateFingerprint.value = nextFingerprint
      lastAppliedFingerprint = nextFingerprint
      initializeEngineStateFromSpec(projection.template.spec)
      recomputeCurrentEvaluation()
    }
    else {
      // Same template fingerprint: preserve interactive state while keeping non-stale metadata
      suppressionNotice.value = null
      withdrawnSourceCount.value = 0
      projectedTemplate.value = projection.template
    }

    // 6. Pending access pauses autoplay and disables all interactive controls
    if (checkingAccess) {
      stopAutoplay()
      lifecycle.value = 'pending_access'
      lastLifecycle = 'pending_access'
      return
    }

    lifecycle.value = 'ready'
    lastLifecycle = 'ready'
  }

  // Synchronous watcher guarantees zero-tick fail-closed wipe on withdrawal or enabled: true -> false
  watch(
    [
      () => Boolean(toValue(options.enabled)),
      () => Boolean(toValue(options.checkingAccess)),
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const rawTemplate = toValue(options.template)
        return rawTemplate === null || rawTemplate === undefined
          ? '__empty__'
          : computeMicroLabTemplateFingerprint(rawTemplate)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const urls = normalizeWithdrawnUrlList(options.withdrawnCanonicalUrls ? toValue(options.withdrawnCanonicalUrls) : undefined)
        return urls.length === 0 ? '' : computeMicroLabTemplateFingerprint(urls)
      },
      () => {
        if (!toValue(options.enabled)) return '__disabled__'
        const rawSubject = options.subjectTitle ? toValue(options.subjectTitle) : undefined
        return rawSubject === undefined ? '' : computeMicroLabTemplateFingerprint(rawSubject)
      },
    ],
    () => {
      syncControllerState()
    },
    { immediate: true, flush: 'sync' },
  )

  if (getCurrentScope()) {
    onScopeDispose(() => {
      stopAutoplay()
    })
  }

  const isEnabled = computed(() => lifecycle.value !== 'disabled')
  const controlsDisabled = computed(() => lifecycle.value !== 'ready')

  function toggleAccessibleFallback(): void {
    if (controlsDisabled.value || !hydratedSpec.value) return
    showAccessibleFallback.value = !showAccessibleFallback.value
    const engine = hydratedSpec.value.engine
    if (engine === 'curve_slider_plotter') {
      liveAnnouncement.value = showAccessibleFallback.value
        ? 'Showing accessible numeric table for curve plot.'
        : 'Showing interactive coordinate plot.'
    }
    else if (engine === 'algorithm_stepper') {
      liveAnnouncement.value = showAccessibleFallback.value
        ? 'Showing accessible linear step transcript.'
        : 'Showing algorithm state visualization.'
    }
    else {
      liveAnnouncement.value = showAccessibleFallback.value
        ? 'Showing accessible simulation summary table.'
        : 'Showing probability distribution chart.'
    }
  }

  // ---- Engine 1: Curve Slider Plotter actions ----
  function setCurveParameter(paramId: string, rawValue: number): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'curve_slider_plotter') return
    if (!Number.isFinite(rawValue)) return
    if (!spec.parameters.some(param => param.id === paramId)) return

    curveParameters.value = {
      ...curveParameters.value,
      [paramId]: rawValue,
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function resetCurveParameters(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'curve_slider_plotter') return

    const defaults: Record<string, number> = {}
    for (const param of spec.parameters) {
      defaults[param.id] = param.defaultValue
    }
    curveParameters.value = defaults
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
    liveAnnouncement.value = 'Curve parameters reset to default values.'
  }

  // ---- Engine 2: Algorithm Stepper actions ----
  function stepBack(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'algorithm_stepper') return
    stopAutoplay()
    if (stepperIndex.value <= 0) return
    stepperIndex.value = Math.max(0, stepperIndex.value - 1)
    recomputeCurrentEvaluation()
    const evalNow = evaluation.value as AlgorithmStepperEvaluation | null
    if (evalNow) {
      liveAnnouncement.value = `Step ${evalNow.currentStepIndex + 1} of ${evalNow.totalSteps}: ${evalNow.currentStep.label}.`
    }
  }

  function stepForward(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'algorithm_stepper') return
    stopAutoplay()
    if (stepperIndex.value >= spec.steps.length - 1) return
    stepperIndex.value = Math.min(spec.steps.length - 1, stepperIndex.value + 1)
    recomputeCurrentEvaluation()
    const evalNow = evaluation.value as AlgorithmStepperEvaluation | null
    if (evalNow) {
      liveAnnouncement.value = `Step ${evalNow.currentStepIndex + 1} of ${evalNow.totalSteps}: ${evalNow.currentStep.label}.`
    }
  }

  function jumpToStep(targetIndex: number): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'algorithm_stepper') return
    if (!Number.isInteger(targetIndex)) return
    stopAutoplay()
    stepperIndex.value = Math.max(0, Math.min(spec.steps.length - 1, targetIndex))
    recomputeCurrentEvaluation()
    const evalNow = evaluation.value as AlgorithmStepperEvaluation | null
    if (evalNow) {
      liveAnnouncement.value = `Step ${evalNow.currentStepIndex + 1} of ${evalNow.totalSteps}: ${evalNow.currentStep.label}.`
    }
  }

  function resetStepper(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'algorithm_stepper') return
    stopAutoplay()
    stepperIndex.value = 0
    recomputeCurrentEvaluation()
    liveAnnouncement.value = 'Algorithm stepper reset to step 1.'
  }

  function toggleAutoplay(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'algorithm_stepper') return

    if (isPlaying.value) {
      stopAutoplay()
      liveAnnouncement.value = 'Algorithm playback paused.'
      return
    }

    if (stepperIndex.value >= spec.steps.length - 1) {
      stepperIndex.value = 0
      recomputeCurrentEvaluation()
    }

    const activeEpoch = controllerEpoch.value
    isPlaying.value = true
    liveAnnouncement.value = 'Algorithm playback started.'

    autoplayTimer = setInterval(() => {
      // Monotonic epoch guard prevents any stale timer tick from mutating superseded state (#14 / G-08)
      if (
        controllerEpoch.value !== activeEpoch
        || lifecycle.value !== 'ready'
        || !hydratedSpec.value
        || hydratedSpec.value.engine !== 'algorithm_stepper'
      ) {
        stopAutoplay()
        return
      }
      const currentSpec = hydratedSpec.value
      if (stepperIndex.value < currentSpec.steps.length - 1) {
        stepperIndex.value += 1
        recomputeCurrentEvaluation()
        if (stepperIndex.value >= currentSpec.steps.length - 1) {
          stopAutoplay()
          liveAnnouncement.value = `Reached final step ${currentSpec.steps.length} of ${currentSpec.steps.length}.`
        }
      }
      else {
        stopAutoplay()
      }
    }, autoplayIntervalMs)
  }

  // ---- Engine 3: Probability & Bayes Simulator actions ----
  function updateMonteCarloDistribution(nextDistribution: MonteCarloDistribution): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    monteCarloOverrides.value = {
      ...(monteCarloOverrides.value ?? { trials: spec.trials, bins: spec.bins, seed: spec.seed }),
      distribution: nextDistribution,
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function setMonteCarloProbability(rawP: number): void {
    if (controlsDisabled.value || !Number.isFinite(rawP)) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    const currentDist = monteCarloOverrides.value?.distribution ?? spec.distribution
    const clampedP = Math.max(0, Math.min(1, rawP))
    if (currentDist.kind === 'binomial') {
      updateMonteCarloDistribution({ kind: 'binomial', n: currentDist.n, p: clampedP })
    }
    else if (currentDist.kind === 'bernoulli') {
      updateMonteCarloDistribution({ kind: 'bernoulli', p: clampedP })
    }
  }

  function setMonteCarloTrials(rawTrials: number): void {
    if (controlsDisabled.value || !Number.isFinite(rawTrials)) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    monteCarloOverrides.value = {
      ...(monteCarloOverrides.value ?? { trials: spec.trials, bins: spec.bins, seed: spec.seed, distribution: spec.distribution }),
      trials: clampMonteCarloTrials(rawTrials),
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function setMonteCarloSeed(rawSeed: number): void {
    if (controlsDisabled.value || !Number.isFinite(rawSeed)) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    monteCarloOverrides.value = {
      ...(monteCarloOverrides.value ?? { trials: spec.trials, bins: spec.bins, seed: spec.seed, distribution: spec.distribution }),
      seed: clampMonteCarloSeed(rawSeed),
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function reseedMonteCarlo(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    const currentSeed = monteCarloOverrides.value?.seed ?? spec.seed
    const nextSeed = computeNextDeterministicSeed(currentSeed)
    monteCarloOverrides.value = {
      ...(monteCarloOverrides.value ?? { trials: spec.trials, bins: spec.bins, seed: spec.seed, distribution: spec.distribution }),
      seed: nextSeed,
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
    const evalNow = evaluation.value
    if (evalNow && evalNow.engine === 'probability_bayes_simulator' && evalNow.mode === 'monte_carlo_distribution') {
      liveAnnouncement.value = `Reseeded simulation to seed ${evalNow.seedUsed}. Empirical mean ${formatMicroLabNumber(evalNow.empirical.mean, 2)}.`
    }
  }

  function rerunMonteCarlo(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'monte_carlo_distribution') return
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
    const evalNow = evaluation.value
    if (evalNow && evalNow.engine === 'probability_bayes_simulator' && evalNow.mode === 'monte_carlo_distribution') {
      liveAnnouncement.value = `Ran ${evalNow.trials} draws with seed ${evalNow.seedUsed}. Empirical mean ${formatMicroLabNumber(evalNow.empirical.mean, 2)}.`
    }
  }

  function setDiscreteBayesLikelihood(hypothesisId: string, rawLikelihood: number): void {
    if (controlsDisabled.value || !Number.isFinite(rawLikelihood)) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'discrete_bayes') return
    if (!spec.hypotheses.some(h => h.id === hypothesisId)) return
    const clamped = Math.max(0, Math.min(1, rawLikelihood))
    const prev = discreteBayesOverrides.value ?? {}
    discreteBayesOverrides.value = {
      priors: prev.priors ? { ...prev.priors } : undefined,
      likelihoods: {
        ...(prev.likelihoods ?? {}),
        [hypothesisId]: clamped,
      },
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function setDiscreteBayesPrior(hypothesisId: string, rawPrior: number): void {
    if (controlsDisabled.value || !Number.isFinite(rawPrior)) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator' || spec.mode !== 'discrete_bayes') return
    const targetIdx = spec.hypotheses.findIndex(h => h.id === hypothesisId)
    if (targetIdx === -1) return

    const clamped = Math.max(0, Math.min(1, rawPrior))
    const currentPriors: Record<string, number> = {}
    for (const h of spec.hypotheses) {
      currentPriors[h.id] = discreteBayesOverrides.value?.priors?.[h.id] ?? h.prior
    }

    const others = spec.hypotheses.filter(h => h.id !== hypothesisId)
    const remaining = Math.max(0, 1 - clamped)
    const otherSum = others.reduce((acc, h) => acc + (currentPriors[h.id] ?? 0), 0)

    const nextPriors: Record<string, number> = { [hypothesisId]: clamped }
    if (otherSum > 0) {
      let distributed = 0
      others.forEach((h, idx) => {
        if (idx === others.length - 1) {
          nextPriors[h.id] = Math.max(0, remaining - distributed)
        }
        else {
          const share = ((currentPriors[h.id] ?? 0) / otherSum) * remaining
          nextPriors[h.id] = share
          distributed += share
        }
      })
    }
    else if (others.length > 0) {
      const equalShare = remaining / others.length
      for (const h of others) {
        nextPriors[h.id] = equalShare
      }
    }

    const prev = discreteBayesOverrides.value ?? {}
    discreteBayesOverrides.value = {
      priors: nextPriors,
      likelihoods: prev.likelihoods ? { ...prev.likelihoods } : undefined,
    }
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
  }

  function resetProbability(): void {
    if (controlsDisabled.value) return
    const spec = hydratedSpec.value
    if (!spec || spec.engine !== 'probability_bayes_simulator') return
    initializeEngineStateFromSpec(spec)
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
    liveAnnouncement.value = 'Probability simulator reset to default settings.'
  }

  function recoverEvaluationError(): void {
    if (controlsDisabled.value || !hydratedSpec.value) return
    initializeEngineStateFromSpec(hydratedSpec.value)
    unavailableReason.value = null
    unavailableMessage.value = null
    recomputeCurrentEvaluation()
    liveAnnouncement.value = 'Interactive lab reset to default values.'
  }

  return {
    controllerEpoch: readonly(controllerEpoch),
    templateFingerprint: readonly(templateFingerprint),
    lifecycle: readonly(lifecycle),
    unavailableReason: readonly(unavailableReason),
    unavailableMessage: readonly(unavailableMessage),
    isEnabled,
    controlsDisabled,
    projectedTemplate: computed(() => projectedTemplate.value),
    hydratedSpec: computed(() => hydratedSpec.value),
    evaluation: computed(() => evaluation.value),
    accessibleFallback: computed(() => accessibleFallback.value),
    suppressionNotice: readonly(suppressionNotice),
    withdrawnSourceCount: readonly(withdrawnSourceCount),
    safeSubjectTitle: readonly(safeSubjectTitle),
    showAccessibleFallback: readonly(showAccessibleFallback),
    liveAnnouncement: readonly(liveAnnouncement),
    curveParameters: readonly(curveParameters),
    stepperIndex: readonly(stepperIndex),
    isPlaying: readonly(isPlaying),
    monteCarloOverrides: readonly(monteCarloOverrides),
    discreteBayesOverrides: readonly(discreteBayesOverrides),
    toggleAccessibleFallback,
    setCurveParameter,
    resetCurveParameters,
    stepBack,
    stepForward,
    jumpToStep,
    resetStepper,
    toggleAutoplay,
    stopAutoplay,
    setMonteCarloProbability,
    setMonteCarloTrials,
    setMonteCarloSeed,
    reseedMonteCarlo,
    rerunMonteCarlo,
    setDiscreteBayesLikelihood,
    setDiscreteBayesPrior,
    resetProbability,
    recoverEvaluationError,
  }
}
