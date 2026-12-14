import { LEARN_MEASUREMENT_CAPABILITIES } from './learn-v2-measurement-storage-manifest'
import {
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
} from './learn-phase-e-capabilities'
import { LearnInputValidationError } from './learn-v2-errors'
export const LEARN_V2_BLUEPRINT_CANDIDATE_VERSION = 'learn-v2.blueprint-candidate.v1' as const
export const LEARN_V2_BLUEPRINT_GENERATOR_V2_VERSION = 'learn-v2.blueprint-generator.v2' as const
export const LEARN_V2_ASSESSMENT_VERSION = 'learn-v2.assessment.v1' as const
export { LEARN_V2_ASSESSMENT_V2_VERSION }

export function deriveBlueprintV2ObjectiveDepth(
  desiredDepth: 'overview' | 'working' | 'deep' | undefined,
): 'foundational' | 'working' | 'advanced' {
  if (desiredDepth === 'overview') return 'foundational'
  if (desiredDepth === 'deep') return 'advanced'
  return 'working'
}
export const LEARN_V2_BLUEPRINT_LIMITS = {
  minimumMilestones: 3,
  maximumMilestones: 6,
  minimumObjectives: 6,
  maximumObjectives: 15,
  maximumAcceptedSources: 64,
  maximumSourcesPerObjective: 10,
  maximumObjectiveSourceLinks: 60,
  maximumPrerequisiteEdges: 60,
  minimumObjectiveMinutes: 15,
  maximumObjectiveMinutes: 480,
} as const

export type LearnV2AssessmentContract = {
  version: typeof LEARN_V2_ASSESSMENT_VERSION
  kind: 'machine_checkable' | 'bounded_rubric'
  responseFormat: 'short_text' | 'structured'
  instructions: string
  passingScorePercent: 80
  criteria: Array<{
    key: string
    description: string
    weightPercent: number
  }>
}

export type LearnV2AssessmentContractV2 = {
  version: typeof LEARN_V2_ASSESSMENT_V2_VERSION
  kind: 'machine_checkable' | 'bounded_rubric'
  responseFormat: 'short_text' | 'structured'
  instructions: string
  passingScorePercent: 80
  criteria: Array<{
    key: string
    description: string
    weightPercent: number
  }>
  essentialCriterionKeys: string[]
}

export type LearnV2StructuredAssessmentContract = LearnV2AssessmentContract | LearnV2AssessmentContractV2

export type LearnV2AssessmentV2PassInput =
  | {
    contract: unknown
    scorePercent: number
    awardedCriterionKeys: readonly string[]
    criterionResults?: undefined
  }
  | {
    contract: unknown
    criterionResults: ReadonlyArray<{ key: string, awarded: boolean }>
    scorePercent?: number
    awardedCriterionKeys?: undefined
  }

export type LearnV2AssessmentV2PassEvaluation = Readonly<{
  passed: boolean
  scorePercent: number
  meetsScoreThreshold: boolean
  missingEssentialCriterionKeys: readonly string[]
  thresholdPolicyVersion: typeof LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION
}>

export type LearnV2BlueprintAssessmentContractVersion =
  | typeof LEARN_V2_ASSESSMENT_VERSION
  | typeof LEARN_V2_ASSESSMENT_V2_VERSION

export type LearnV2BlueprintValidationOptions = {
  readonly assessmentContractVersion?: LearnV2BlueprintAssessmentContractVersion
}

export type LearnV2BlueprintCandidate = {
  version: typeof LEARN_V2_BLUEPRINT_CANDIDATE_VERSION
  generatorVersion: string
  milestones: Array<{
    key: string
    order: number
    title: string
    description?: string
  }>
  objectives: Array<{
    key: string
    milestoneKey: string
    order: number
    title: string
    capability: string
    estimatedMinutes: number
    depth?: 'foundational' | 'working' | 'advanced'
    coverage: 'strong' | 'partial' | 'gap'
    gapReason?: string
    sourceSnapshotIds: string[]
    gapSourceSnapshotIds: string[]
    prerequisiteObjectiveKeys: string[]
    assessmentContract: LearnV2StructuredAssessmentContract
  }>
}

type UnknownRecord = Record<string, unknown>

function record(value: unknown, label: string): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new LearnInputValidationError(`${label} must be an object`)
  return value as UnknownRecord
}

function exactKeys(value: UnknownRecord, required: readonly string[], optional: readonly string[], label: string) {
  const allowed = new Set([...required, ...optional])
  for (const key of required) if (!(key in value)) throw new LearnInputValidationError(`${label} is missing ${key}`)
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new LearnInputValidationError(`${label} has unexpected field ${key}`)
}

function text(value: unknown, label: string, maximum: number): string {
  if (typeof value !== 'string') throw new LearnInputValidationError(`${label} must be text`)
  if (/[\p{Cc}\p{Cf}]/u.test(value)) throw new LearnInputValidationError(`${label} contains prohibited control or format characters`)
  const normalized = value.trim()
  if (!normalized) throw new LearnInputValidationError(`${label} must not be blank`)
  if (normalized.length > maximum) throw new LearnInputValidationError(`${label} exceeds ${maximum} characters`)
  return normalized
}

function key(value: unknown, label: string): string {
  const normalized = text(value, label, 64)
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(normalized)) throw new LearnInputValidationError(`${label} must be a stable lowercase key`)
  return normalized
}

function integer(value: unknown, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum) {
    throw new LearnInputValidationError(`${label} must be an integer from ${minimum} to ${maximum}`)
  }
  return value as number
}

function array(value: unknown, minimum: number, maximum: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    throw new LearnInputValidationError(`${label} must contain ${minimum} to ${maximum} items`)
  }
  return value
}

function unique(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new LearnInputValidationError(`${label} must not contain duplicates`)
}

export function validateLearnV2AssessmentContract(value: unknown, objectiveKey: string): LearnV2AssessmentContract {
  const item = record(value, `Assessment ${objectiveKey}`)
  exactKeys(item, ['version', 'kind', 'responseFormat', 'instructions', 'passingScorePercent', 'criteria'], [], `Assessment ${objectiveKey}`)
  if (item.version !== LEARN_V2_ASSESSMENT_VERSION) throw new LearnInputValidationError(`Assessment ${objectiveKey} has an unsupported version`)
  if (item.kind !== 'machine_checkable' && item.kind !== 'bounded_rubric') throw new LearnInputValidationError(`Assessment ${objectiveKey} has an invalid kind`)
  if (item.responseFormat !== 'short_text' && item.responseFormat !== 'structured') throw new LearnInputValidationError(`Assessment ${objectiveKey} has an invalid response format`)
  if (item.passingScorePercent !== 80) throw new LearnInputValidationError(`Assessment ${objectiveKey} must use the server mastery threshold`)
  const criteria = array(item.criteria, 1, 8, `Assessment ${objectiveKey} criteria`).map((raw, index) => {
    const criterion = record(raw, `Assessment ${objectiveKey} criterion ${index}`)
    exactKeys(criterion, ['key', 'description', 'weightPercent'], [], `Assessment ${objectiveKey} criterion ${index}`)
    return {
      key: key(criterion.key, `Assessment ${objectiveKey} criterion ${index} key`),
      description: text(criterion.description, `Assessment ${objectiveKey} criterion ${index} description`, 300),
      weightPercent: integer(criterion.weightPercent, 1, 100, `Assessment ${objectiveKey} criterion ${index} weight`),
    }
  })
  unique(criteria.map(item => item.key), `Assessment ${objectiveKey} criterion keys`)
  if (criteria.reduce((sum, item) => sum + item.weightPercent, 0) !== 100) throw new LearnInputValidationError(`Assessment ${objectiveKey} criterion weights must total 100`)
  return {
    version: LEARN_V2_ASSESSMENT_VERSION,
    kind: item.kind,
    responseFormat: item.responseFormat,
    instructions: text(item.instructions, `Assessment ${objectiveKey} instructions`, 1_000),
    passingScorePercent: 80,
    criteria,
  }
}

export function validateLearnV2AssessmentContractV2(value: unknown, objectiveKey: string): LearnV2AssessmentContractV2 {
  const item = record(value, `Assessment ${objectiveKey}`)
  exactKeys(
    item,
    ['version', 'kind', 'responseFormat', 'instructions', 'passingScorePercent', 'criteria', 'essentialCriterionKeys'],
    [],
    `Assessment ${objectiveKey}`,
  )
  if (item.version !== LEARN_V2_ASSESSMENT_V2_VERSION) {
    throw new LearnInputValidationError(`Assessment ${objectiveKey} has an unsupported version`)
  }
  if (item.kind !== 'machine_checkable' && item.kind !== 'bounded_rubric') {
    throw new LearnInputValidationError(`Assessment ${objectiveKey} has an invalid kind`)
  }
  if (item.responseFormat !== 'short_text' && item.responseFormat !== 'structured') {
    throw new LearnInputValidationError(`Assessment ${objectiveKey} has an invalid response format`)
  }
  if (item.passingScorePercent !== 80) {
    throw new LearnInputValidationError(`Assessment ${objectiveKey} must use the server mastery threshold`)
  }
  const criteria = array(item.criteria, 1, 8, `Assessment ${objectiveKey} criteria`).map((raw, index) => {
    const criterion = record(raw, `Assessment ${objectiveKey} criterion ${index}`)
    exactKeys(criterion, ['key', 'description', 'weightPercent'], [], `Assessment ${objectiveKey} criterion ${index}`)
    return {
      key: key(criterion.key, `Assessment ${objectiveKey} criterion ${index} key`),
      description: text(criterion.description, `Assessment ${objectiveKey} criterion ${index} description`, 300),
      weightPercent: integer(criterion.weightPercent, 1, 100, `Assessment ${objectiveKey} criterion ${index} weight`),
    }
  })
  const criterionKeys = criteria.map(criterion => criterion.key)
  unique(criterionKeys, `Assessment ${objectiveKey} criterion keys`)
  if (criteria.reduce((sum, criterion) => sum + criterion.weightPercent, 0) !== 100) {
    throw new LearnInputValidationError(`Assessment ${objectiveKey} criterion weights must total 100`)
  }
  const essentialCriterionKeys = array(
    item.essentialCriterionKeys,
    1,
    8,
    `Assessment ${objectiveKey} essential criterion keys`,
  ).map((raw, index) => key(raw, `Assessment ${objectiveKey} essential criterion key ${index}`))
  unique(essentialCriterionKeys, `Assessment ${objectiveKey} essential criterion keys`)
  const criterionKeySet = new Set(criterionKeys)
  for (const essentialKey of essentialCriterionKeys) {
    if (!criterionKeySet.has(essentialKey)) {
      throw new LearnInputValidationError(
        `Assessment ${objectiveKey} essential criterion key ${essentialKey} is not declared in criteria`,
      )
    }
  }
  return {
    version: LEARN_V2_ASSESSMENT_V2_VERSION,
    kind: item.kind,
    responseFormat: item.responseFormat,
    instructions: text(item.instructions, `Assessment ${objectiveKey} instructions`, 1_000),
    passingScorePercent: 80,
    criteria,
    essentialCriterionKeys,
  }
}

// Preserve historical v1 admission. Prospective v2 requires the complete
// essential-key contract before generation or scoring.
export function isLearnV2StructuredAssessmentContract(value: unknown): value is { version: LearnV2StructuredAssessmentContract['version'] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { version } = value as { version?: unknown }
  if (version === LEARN_V2_ASSESSMENT_VERSION) return true
  if (version !== LEARN_V2_ASSESSMENT_V2_VERSION) return false
  try {
    validateLearnV2AssessmentContractV2(value, 'rubric')
    return true
  }
  catch (error) {
    if (error instanceof LearnInputValidationError) return false
    throw error
  }
}

export function evaluateLearnV2AssessmentV2Pass(
  input: LearnV2AssessmentV2PassInput,
): LearnV2AssessmentV2PassEvaluation {
  const contract = validateLearnV2AssessmentContractV2(input.contract, 'v2')
  const declaredKeys = new Set(contract.criteria.map(criterion => criterion.key))
  let scorePercent: number
  const awardedSet = new Set<string>()

  if (input.criterionResults !== undefined) {
    if (!Array.isArray(input.criterionResults) || input.criterionResults.length !== contract.criteria.length) {
      throw new LearnInputValidationError('Criterion results do not match the pinned assessment.v2 rubric')
    }
    const seen = new Set<string>()
    const awardedByKey = new Map<string, boolean>()
    for (const row of input.criterionResults) {
      if (!row || typeof row !== 'object' || typeof row.key !== 'string' || typeof row.awarded !== 'boolean') {
        throw new LearnInputValidationError('Criterion result entry is invalid')
      }
      if (!declaredKeys.has(row.key) || seen.has(row.key)) {
        throw new LearnInputValidationError('Criterion results do not match the pinned assessment.v2 rubric')
      }
      seen.add(row.key)
      awardedByKey.set(row.key, row.awarded)
      if (row.awarded) awardedSet.add(row.key)
    }
    const computedScore = contract.criteria.reduce(
      (sum, criterion) => sum + (awardedByKey.get(criterion.key) ? criterion.weightPercent : 0),
      0,
    )
    if (input.scorePercent !== undefined) {
      if (!Number.isSafeInteger(input.scorePercent) || input.scorePercent < 0 || input.scorePercent > 100 || input.scorePercent !== computedScore) {
        throw new LearnInputValidationError('Score percent does not match the pinned assessment.v2 rubric criterion results')
      }
    }
    scorePercent = computedScore
  }
  else {
    if (typeof input.scorePercent !== 'number' || !Number.isSafeInteger(input.scorePercent) || input.scorePercent < 0 || input.scorePercent > 100) {
      throw new LearnInputValidationError('Assessment score percent must be an integer between 0 and 100')
    }
    if (!Array.isArray(input.awardedCriterionKeys) || input.awardedCriterionKeys.length > contract.criteria.length) {
      throw new LearnInputValidationError('Awarded criterion keys exceed the pinned assessment.v2 rubric')
    }
    for (const awardedKey of input.awardedCriterionKeys) {
      if (typeof awardedKey !== 'string' || !declaredKeys.has(awardedKey) || awardedSet.has(awardedKey)) {
        throw new LearnInputValidationError('Awarded criterion keys do not match the pinned assessment.v2 rubric')
      }
      awardedSet.add(awardedKey)
    }
    const computedScore = contract.criteria.reduce(
      (sum, criterion) => sum + (awardedSet.has(criterion.key) ? criterion.weightPercent : 0),
      0,
    )
    if (input.scorePercent !== computedScore) {
      throw new LearnInputValidationError('Score percent does not match the pinned assessment.v2 rubric awarded criteria')
    }
    scorePercent = computedScore
  }

  const missingEssentialCriterionKeys = contract.essentialCriterionKeys.filter(
    essentialKey => !awardedSet.has(essentialKey),
  )
  const meetsScoreThreshold = scorePercent >= contract.passingScorePercent
  return Object.freeze({
    passed: meetsScoreThreshold && missingEssentialCriterionKeys.length === 0,
    scorePercent,
    meetsScoreThreshold,
    missingEssentialCriterionKeys: Object.freeze(missingEssentialCriterionKeys),
    thresholdPolicyVersion: LEARN_V2_MASTERY_LADDER_THRESHOLD_VERSION,
  })
}

function assertContiguousOrders(items: Array<{ order: number }>, label: string) {
  const orders = items.map(item => item.order).sort((left, right) => left - right)
  if (orders.some((order, index) => order !== index)) throw new LearnInputValidationError(`${label} orders must be unique and contiguous from zero`)
}

function assertDag(objectives: LearnV2BlueprintCandidate['objectives']) {
  const prerequisites = new Map(objectives.map(objective => [objective.key, objective.prerequisiteObjectiveKeys]))
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (objectiveKey: string) => {
    if (visiting.has(objectiveKey)) throw new LearnInputValidationError('Objective prerequisites must form a DAG')
    if (visited.has(objectiveKey)) return
    visiting.add(objectiveKey)
    for (const prerequisite of prerequisites.get(objectiveKey) ?? []) visit(prerequisite)
    visiting.delete(objectiveKey)
    visited.add(objectiveKey)
  }
  for (const objective of objectives) visit(objective.key)
}

export function validateLearnV2BlueprintCandidate(
  input: unknown,
  acceptedSourceSnapshotIds: readonly string[],
  gapAttributionSourceSnapshotIds: readonly string[] = acceptedSourceSnapshotIds,
  options?: LearnV2BlueprintValidationOptions,
): LearnV2BlueprintCandidate {
  const expectedAssessmentContractVersion = options?.assessmentContractVersion ?? LEARN_V2_ASSESSMENT_VERSION
  if (
    expectedAssessmentContractVersion !== LEARN_V2_ASSESSMENT_VERSION
    && expectedAssessmentContractVersion !== LEARN_V2_ASSESSMENT_V2_VERSION
  ) {
    throw new LearnInputValidationError('Blueprint candidate requests an unsupported assessment contract version')
  }
  if ((acceptedSourceSnapshotIds.length === 0 && gapAttributionSourceSnapshotIds.length === 0)
    || acceptedSourceSnapshotIds.length > LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources
    || gapAttributionSourceSnapshotIds.length > LEARN_V2_BLUEPRINT_LIMITS.maximumAcceptedSources) {
    throw new LearnInputValidationError('Blueprint generation requires a bounded accepted source set')
  }
  unique([...acceptedSourceSnapshotIds], 'Accepted source snapshot IDs')
  unique([...gapAttributionSourceSnapshotIds], 'Gap attribution source snapshot IDs')
  const acceptedSources = new Set(acceptedSourceSnapshotIds)
  const gapAttributionSources = new Set(gapAttributionSourceSnapshotIds)
  const candidate = record(input, 'Blueprint candidate')
  exactKeys(candidate, ['version', 'generatorVersion', 'milestones', 'objectives'], [], 'Blueprint candidate')
  if (candidate.version !== LEARN_V2_BLUEPRINT_CANDIDATE_VERSION) throw new LearnInputValidationError('Blueprint candidate has an unsupported version')

  const milestones = array(
    candidate.milestones,
    LEARN_V2_BLUEPRINT_LIMITS.minimumMilestones,
    LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones,
    'Blueprint milestones',
  ).map((raw, index) => {
    const item = record(raw, `Milestone ${index}`)
    exactKeys(item, ['key', 'order', 'title'], ['description'], `Milestone ${index}`)
    return {
      key: key(item.key, `Milestone ${index} key`),
      order: integer(item.order, 0, LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones - 1, `Milestone ${index} order`),
      title: text(item.title, `Milestone ${index} title`, 200),
      ...(item.description === undefined ? {} : { description: text(item.description, `Milestone ${index} description`, 500) }),
    }
  })
  unique(milestones.map(item => item.key), 'Milestone keys')
  assertContiguousOrders(milestones, 'Milestone')
  const milestoneKeys = new Set(milestones.map(item => item.key))

  let sourceLinkCount = 0
  let prerequisiteCount = 0
  const objectives = array(
    candidate.objectives,
    LEARN_V2_BLUEPRINT_LIMITS.minimumObjectives,
    LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives,
    'Blueprint objectives',
  ).map((raw, index) => {
    const item = record(raw, `Objective ${index}`)
    exactKeys(item, [
      'key', 'milestoneKey', 'order', 'title', 'capability', 'estimatedMinutes', 'coverage',
      'sourceSnapshotIds', 'prerequisiteObjectiveKeys', 'assessmentContract',
    ], ['depth', 'gapReason', 'gapSourceSnapshotIds'], `Objective ${index}`)
    const objectiveKey = key(item.key, `Objective ${index} key`)
    const milestoneKey = key(item.milestoneKey, `Objective ${objectiveKey} milestone key`)
    if (!milestoneKeys.has(milestoneKey)) throw new LearnInputValidationError(`Objective ${objectiveKey} references an unknown milestone`)
    if (item.coverage !== 'strong' && item.coverage !== 'partial' && item.coverage !== 'gap') throw new LearnInputValidationError(`Objective ${objectiveKey} has invalid coverage`)
    if (item.depth !== undefined && item.depth !== 'foundational' && item.depth !== 'working' && item.depth !== 'advanced') throw new LearnInputValidationError(`Objective ${objectiveKey} has invalid depth`)
    const depth = item.depth as LearnV2BlueprintCandidate['objectives'][number]['depth']
    const coverage: 'strong' | 'partial' | 'gap' = item.coverage
    const sourceSnapshotIds = array(item.sourceSnapshotIds, 0, LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective, `Objective ${objectiveKey} sources`)
      .map((value, sourceIndex) => text(value, `Objective ${objectiveKey} source ${sourceIndex}`, 200))
    unique(sourceSnapshotIds, `Objective ${objectiveKey} sources`)
    for (const sourceId of sourceSnapshotIds) if (!acceptedSources.has(sourceId)) throw new LearnInputValidationError(`Objective ${objectiveKey} references a source that was not accepted`)
    const gapSourceSnapshotIds = array(item.gapSourceSnapshotIds ?? [], 0, LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective, `Objective ${objectiveKey} gap sources`)
      .map((value, sourceIndex) => text(value, `Objective ${objectiveKey} gap source ${sourceIndex}`, 200))
    unique(gapSourceSnapshotIds, `Objective ${objectiveKey} gap sources`)
    for (const sourceId of gapSourceSnapshotIds) if (!gapAttributionSources.has(sourceId)) throw new LearnInputValidationError(`Objective ${objectiveKey} attributes a gap to an unknown reviewed source`)
    if (gapSourceSnapshotIds.some(sourceId => sourceSnapshotIds.includes(sourceId))) throw new LearnInputValidationError(`Objective ${objectiveKey} cannot use the same source as support and gap attribution`)
    if (sourceSnapshotIds.length + gapSourceSnapshotIds.length > LEARN_V2_BLUEPRINT_LIMITS.maximumSourcesPerObjective) {
      throw new LearnInputValidationError(`Objective ${objectiveKey} has too many combined source links`)
    }
    sourceLinkCount += sourceSnapshotIds.length + gapSourceSnapshotIds.length
    const prerequisiteObjectiveKeys = array(item.prerequisiteObjectiveKeys, 0, LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives - 1, `Objective ${objectiveKey} prerequisites`)
      .map((value, prerequisiteIndex) => key(value, `Objective ${objectiveKey} prerequisite ${prerequisiteIndex}`))
    unique(prerequisiteObjectiveKeys, `Objective ${objectiveKey} prerequisites`)
    prerequisiteCount += prerequisiteObjectiveKeys.length
    const gapReason = item.gapReason === undefined ? undefined : text(item.gapReason, `Objective ${objectiveKey} gap reason`, 500)
    if (coverage === 'gap' && (sourceSnapshotIds.length !== 0 || !gapReason)) throw new LearnInputValidationError(`Objective ${objectiveKey} gap must be explicit and contain no supporting evidence`)
    if (coverage === 'partial' && (sourceSnapshotIds.length === 0 || !gapReason)) throw new LearnInputValidationError(`Objective ${objectiveKey} partial coverage requires accepted evidence and an explicit remaining gap`)
    if (coverage === 'strong' && (sourceSnapshotIds.length === 0 || gapSourceSnapshotIds.length !== 0 || gapReason !== undefined)) throw new LearnInputValidationError(`Objective ${objectiveKey} strong coverage requires accepted evidence and no gap attribution`)
    return {
      key: objectiveKey,
      milestoneKey,
      order: integer(item.order, 0, LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives - 1, `Objective ${objectiveKey} order`),
      title: text(item.title, `Objective ${objectiveKey} title`, 200),
      capability: text(item.capability, `Objective ${objectiveKey} capability`, 500),
      estimatedMinutes: integer(item.estimatedMinutes, LEARN_V2_BLUEPRINT_LIMITS.minimumObjectiveMinutes, LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveMinutes, `Objective ${objectiveKey} estimated minutes`),
      ...(depth === undefined ? {} : { depth }),
      coverage,
      ...(gapReason === undefined ? {} : { gapReason }),
      sourceSnapshotIds,
      gapSourceSnapshotIds,
      prerequisiteObjectiveKeys,
      assessmentContract: expectedAssessmentContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION
        ? validateLearnV2AssessmentContractV2(item.assessmentContract, objectiveKey)
        : validateLearnV2AssessmentContract(item.assessmentContract, objectiveKey),
    }
  })
  unique(objectives.map(item => item.key), 'Objective keys')
  assertContiguousOrders(objectives, 'Objective')
  const objectiveKeys = new Set(objectives.map(item => item.key))
  for (const objective of objectives) {
    if (!milestones.some(milestone => milestone.key === objective.milestoneKey)) throw new LearnInputValidationError(`Objective ${objective.key} references an unknown milestone`)
    for (const prerequisite of objective.prerequisiteObjectiveKeys) {
      if (prerequisite === objective.key) throw new LearnInputValidationError(`Objective ${objective.key} cannot require itself`)
      if (!objectiveKeys.has(prerequisite)) throw new LearnInputValidationError(`Objective ${objective.key} references an unknown prerequisite`)
    }
  }
  for (const milestone of milestones) {
    if (!objectives.some(objective => objective.milestoneKey === milestone.key)) throw new LearnInputValidationError(`Milestone ${milestone.key} must contain an objective`)
  }
  if (sourceLinkCount > LEARN_V2_BLUEPRINT_LIMITS.maximumObjectiveSourceLinks) throw new LearnInputValidationError('Blueprint has too many objective-source links')
  if (prerequisiteCount > LEARN_V2_BLUEPRINT_LIMITS.maximumPrerequisiteEdges) throw new LearnInputValidationError('Blueprint has too many prerequisite edges')
  assertDag(objectives)

  return {
    version: LEARN_V2_BLUEPRINT_CANDIDATE_VERSION,
    generatorVersion: text(candidate.generatorVersion, 'Blueprint generator version', 96),
    milestones,
    objectives,
  }
}

export function parseLearnV2BlueprintCandidate(
  json: string,
  acceptedSourceSnapshotIds: readonly string[],
  gapAttributionSourceSnapshotIds?: readonly string[],
  options?: LearnV2BlueprintValidationOptions,
): LearnV2BlueprintCandidate {
  if (json.length > 128_000) throw new LearnInputValidationError('Blueprint candidate exceeds the maximum payload size')
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
    throw new LearnInputValidationError('Blueprint candidate is not valid JSON')
  }
  return validateLearnV2BlueprintCandidate(parsed, acceptedSourceSnapshotIds, gapAttributionSourceSnapshotIds, options)
}

export function parseLearnV2BlueprintAliasCandidate(
  json: string,
  supportingAliases: readonly string[],
  gapAliases: readonly string[],
  options?: LearnV2BlueprintValidationOptions,
): LearnV2BlueprintCandidate {
  if (json.length > 128_000) throw new LearnInputValidationError('Blueprint candidate exceeds the maximum payload size')
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  }
  catch (error) {
    if (LEARN_MEASUREMENT_CAPABILITIES.responses && !(error instanceof SyntaxError)) throw error
    throw new LearnInputValidationError('Blueprint candidate is not valid JSON')
  }
  const candidate = record(parsed, 'Blueprint candidate')
  const milestones = array(candidate.milestones, LEARN_V2_BLUEPRINT_LIMITS.minimumMilestones, LEARN_V2_BLUEPRINT_LIMITS.maximumMilestones, 'Blueprint milestones')
    .map((raw, index) => {
      const milestone = record(raw, `Milestone ${index}`)
      if (milestone.description !== null) return { ...milestone, order: index }
      const { description: _description, ...rest } = milestone
      return { ...rest, order: index }
    })
  const objectives = array(candidate.objectives, LEARN_V2_BLUEPRINT_LIMITS.minimumObjectives, LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives, 'Blueprint objectives')
    .map((raw, index) => {
      const objective = record(raw, `Objective ${index}`)
      exactKeys(objective, [
        'key', 'milestoneKey', 'order', 'title', 'capability', 'estimatedMinutes', 'coverage',
        'sourceAliases', 'gapSourceAliases', 'prerequisiteObjectiveKeys', 'assessmentContract',
      ], ['gapReason'], `Objective ${index}`)
      const { sourceAliases, gapSourceAliases, gapReason, ...rest } = objective
      return {
        ...rest,
        order: index,
        ...(gapReason === null ? {} : { gapReason }),
        sourceSnapshotIds: sourceAliases,
        gapSourceSnapshotIds: gapSourceAliases,
      }
    })
  return validateLearnV2BlueprintCandidate({
    ...candidate,
    generatorVersion: 'learn-v2.blueprint-generator.v1',
    milestones,
    objectives,
  }, supportingAliases, gapAliases, options)
}
