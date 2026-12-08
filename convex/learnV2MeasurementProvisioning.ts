import { v } from 'convex/values'
import { internalMutation, internalQuery } from './lib/pilotSpaceFunctions'
import {
  attestCatalogHistoryCompletenessInTx,
  attestWatermarkHistoryCoverageInTx,
  catalogHistoryEvidenceValidator,
  catalogMutationResultValidator,
  measurementAttestationAuthorityValidator,
  measurementAttestationStateValidator,
  provisionAssessmentCatalogInTx,
  readMeasurementAttestationStateInTx,
  setLearnerMeasurementCapabilityInTx,
  watermarkCoverageEvidenceValidator,
  watermarkMutationResultValidator,
} from './lib/learnV2MeasurementAttestations'

// Internal-only provisioning and attestation commands for #604.
// Never exposed on the public API; catalog admission and report watermark
// history coverage remain strictly separate, explicit, evidence-verified steps.

export const provisionAssessmentCatalog = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    authority: measurementAttestationAuthorityValidator,
    instrumentationEpoch: v.string(),
    historyBasisVersion: v.string(),
    historyCoverageWatermark: v.string(),
    measurementCapability: v.object({ enabled: v.boolean() }),
    expectedCatalogRevision: v.optional(v.number()),
  },
  returns: catalogMutationResultValidator,
  handler: async (ctx, args) => await provisionAssessmentCatalogInTx(ctx, args),
})

export const setLearnerMeasurementCapability = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    authority: measurementAttestationAuthorityValidator,
    enabled: v.boolean(),
    expectedCatalogRevision: v.number(),
    reasonCode: v.optional(v.string()),
  },
  returns: catalogMutationResultValidator,
  handler: async (ctx, args) => await setLearnerMeasurementCapabilityInTx(ctx, args),
})

export const attestCatalogHistoryCompleteness = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    authority: measurementAttestationAuthorityValidator,
    historyCompleteness: v.union(v.literal('unknown'), v.literal('prospective_complete')),
    expectedCatalogRevision: v.number(),
    evidence: v.optional(catalogHistoryEvidenceValidator),
    reasonCode: v.optional(v.string()),
  },
  returns: catalogMutationResultValidator,
  handler: async (ctx, args) => await attestCatalogHistoryCompletenessInTx(ctx, args),
})

export const attestWatermarkHistoryCoverage = internalMutation({
  args: {
    tokenIdentifier: v.string(),
    authority: measurementAttestationAuthorityValidator,
    historyCoverage: v.union(v.literal('unknown'), v.literal('complete')),
    expectedSequence: v.number(),
    expectedSourceVersion: v.string(),
    evidence: v.optional(watermarkCoverageEvidenceValidator),
    reasonCode: v.optional(v.string()),
  },
  returns: watermarkMutationResultValidator,
  handler: async (ctx, args) => await attestWatermarkHistoryCoverageInTx(ctx, args),
})

export const readMeasurementAttestationState = internalQuery({
  args: {
    tokenIdentifier: v.string(),
  },
  returns: measurementAttestationStateValidator,
  handler: async (ctx, args) => await readMeasurementAttestationStateInTx(ctx, args),
})
