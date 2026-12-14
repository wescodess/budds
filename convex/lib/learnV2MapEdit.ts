import { LearnInputValidationError } from '../../shared/learn-v2-errors'
import { ConvexError, v, type Infer } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  deriveBlueprintV2ObjectiveDepth,
  LEARN_V2_ASSESSMENT_V2_VERSION,
  LEARN_V2_ASSESSMENT_VERSION,
  LEARN_V2_BLUEPRINT_LIMITS,
  validateLearnV2AssessmentContract,
  validateLearnV2AssessmentContractV2,
  validateLearnV2BlueprintCandidate,
  type LearnV2BlueprintAssessmentContractVersion,
  type LearnV2StructuredAssessmentContract,
} from '../../shared/learn-v2-blueprint'
import { resolveStoredBlueprintMapContractVersion } from './learnV2BlueprintAssessmentPolicy'

export const mapEditCandidateValidator = v.object({
  version: v.literal('learn-v2.blueprint-candidate.v1'),
  generatorVersion: v.string(),
  milestones: v.array(v.object({ key: v.string(), order: v.number(), title: v.string(), description: v.optional(v.string()) })),
  objectives: v.array(v.object({
    key: v.string(), milestoneKey: v.string(), order: v.number(), title: v.string(), capability: v.string(), estimatedMinutes: v.number(),
    depth: v.optional(v.union(v.literal('foundational'), v.literal('working'), v.literal('advanced'))),
    coverage: v.union(v.literal('strong'), v.literal('partial'), v.literal('gap')), gapReason: v.optional(v.string()),
    sourceSnapshotIds: v.array(v.id('learnSourceSnapshots')), gapSourceSnapshotIds: v.optional(v.array(v.id('learnSourceSnapshots'))),
    prerequisiteObjectiveKeys: v.array(v.string()), splitFromObjectiveKey: v.optional(v.string()),
  })),
})

export function defaultMapObjectiveContract(
  version: LearnV2BlueprintAssessmentContractVersion = LEARN_V2_ASSESSMENT_VERSION,
): LearnV2StructuredAssessmentContract {
  if (version === LEARN_V2_ASSESSMENT_V2_VERSION) {
    return {
      version: LEARN_V2_ASSESSMENT_V2_VERSION,
      kind: 'bounded_rubric',
      responseFormat: 'short_text',
      instructions: 'Demonstrate the capability using the accepted evidence.',
      passingScorePercent: 80,
      criteria: [{ key: 'correct', description: 'The response is correct and supported by the accepted evidence.', weightPercent: 100 }],
      essentialCriterionKeys: ['correct'],
    }
  }
  return { version: 'learn-v2.assessment.v1', kind: 'bounded_rubric', responseFormat: 'short_text',
    instructions: 'Demonstrate the capability using the accepted evidence.', passingScorePercent: 80,
    criteria: [{ key: 'correct', description: 'The response is correct and supported by the accepted evidence.', weightPercent: 100 }] }
}

function rejectMapEdit(reasonCode: 'assessment_contract_unavailable' | 'invalid_split_parent' | 'objective_identity_unavailable' | 'revision_conflict'): never {
  throw new ConvexError({ version: 'learn-v2.map-edit.v1', status: 'rejected', reasonCode })
}

export function rejectStaleMapEdit(): never {
  rejectMapEdit('revision_conflict')
}

export function requireServerAssessmentContract(
  value: unknown,
  expectedVersion: LearnV2BlueprintAssessmentContractVersion = LEARN_V2_ASSESSMENT_VERSION,
): asserts value is LearnV2StructuredAssessmentContract {
  try {
    if (expectedVersion === LEARN_V2_ASSESSMENT_V2_VERSION) {
      validateLearnV2AssessmentContractV2(value, 'objective')
    }
    else {
      validateLearnV2AssessmentContract(value, 'objective')
    }
  }
  catch (error) {
    if (!(error instanceof LearnInputValidationError)) throw error
    rejectMapEdit('assessment_contract_unavailable')
  }
}

export async function resolveMapEditCandidate(
  ctx: MutationCtx,
  userId: string,
  blueprintRevisionId: Id<'learnBlueprintRevisions'>,
  input: Infer<typeof mapEditCandidateValidator>,
  supportingSourceIds: string[],
  gapSourceIds: string[],
  prospectiveContractVersion: LearnV2BlueprintAssessmentContractVersion = LEARN_V2_ASSESSMENT_VERSION,
  options?: {
    blueprintGeneratorVersion?: string
    blueprintDesiredDepth?: 'overview' | 'working' | 'deep'
  },
) {
  const rows = await ctx.db.query('learnObjectives').withIndex('by_userId_and_blueprintRevisionId_and_order', q => q
    .eq('userId', userId).eq('blueprintRevisionId', blueprintRevisionId)).take(LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives + 1)
  if (rows.length > LEARN_V2_BLUEPRINT_LIMITS.maximumObjectives) rejectMapEdit('objective_identity_unavailable')
  const resolvedContractVersion = resolveStoredBlueprintMapContractVersion(
    { generatorVersion: options?.blueprintGeneratorVersion },
    rows,
    prospectiveContractVersion,
  )
  // Validate editable fields without normalizing or replacing stored contracts.
  const candidate = validateLearnV2BlueprintCandidate({ ...input, objectives: input.objectives.map(({ splitFromObjectiveKey: _parent, ...objective }) => ({
    ...objective, assessmentContract: defaultMapObjectiveContract(resolvedContractVersion),
  })) }, supportingSourceIds, gapSourceIds, { assessmentContractVersion: resolvedContractVersion })
  const existing = new Map<string, Doc<'learnObjectives'>>()
  for (const row of rows) {
    const key = row.stableKey ?? `objective-${row.order + 1}`
    if (existing.has(key)) rejectMapEdit('objective_identity_unavailable')
    existing.set(key, row)
  }
  const retained = new Set(candidate.objectives.map(row => row.key))
  const parents = new Map(candidate.objectives.map((row, index) => [row.key, input.objectives[index]!.splitFromObjectiveKey]))
  const fallbackV2Depth = deriveBlueprintV2ObjectiveDepth(options?.blueprintDesiredDepth)
  return {
    ...candidate,
    resolvedContractVersion,
    objectives: candidate.objectives.map((objective) => {
      const original = existing.get(objective.key)
      const parentKey = parents.get(objective.key)
      let contract = original?.assessmentContract
      let depth: typeof objective.depth
      if (original) {
        if (parentKey !== undefined) rejectMapEdit('invalid_split_parent')
        if (resolvedContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION) {
          requireServerAssessmentContract(original.assessmentContract, resolvedContractVersion)
        }
        depth = objective.depth ?? original.depth ?? (resolvedContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION ? fallbackV2Depth : undefined)
      }
      else if (parentKey !== undefined) {
        const parent = existing.get(parentKey)
        if (!parent || !retained.has(parentKey)) rejectMapEdit('invalid_split_parent')
        requireServerAssessmentContract(parent.assessmentContract, resolvedContractVersion)
        contract = parent.assessmentContract
        depth = objective.depth ?? parent.depth ?? (resolvedContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION ? fallbackV2Depth : undefined)
      }
      else {
        contract = defaultMapObjectiveContract(resolvedContractVersion)
        depth = objective.depth ?? (resolvedContractVersion === LEARN_V2_ASSESSMENT_V2_VERSION ? fallbackV2Depth : undefined)
      }
      return { ...objective, depth, assessmentContract: contract }
    }),
  }
}
