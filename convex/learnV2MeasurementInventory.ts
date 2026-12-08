import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { internalQuery } from './lib/pilotSpaceFunctions'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../shared/learn-v2-measurement-storage-manifest'
import { createLiveFolderChecker, MAX_FOLDER_ANCESTRY_DEPTH } from './lib/folderAncestry'
import { documentMatchesSnapshot } from './lib/learnV2BackingSource'
import { getFrozenLearnMeasurementProtocol } from './lib/learnV2MeasurementAssignment'
import { LEARN_REPORT_APPROVALS } from './lib/learnV2MeasurementReportAccess'
import { getLearnMeasurementScorer } from './lib/learnV2MeasurementScorerInventory'
import { HAS_APPROVED_LEARN_TEACHING_EPOCHS } from './lib/learnV2TeachingEpochFlag'
import {
  APPROVED_LEARN_TEACHING_EPOCHS,
  LEARN_TEACHING_ADMISSION_CONTROLS,
  PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS,
} from './lib/learnV2TeachingEpochRegistry'
import {
  aggregateScoringExecutionConfigs,
  classifyCandidateExposureHistory,
  decodeInventoryTableCursor,
  decodeScorerReportCursor,
  encodeInventoryTableCursor,
  encodeScorerReportCursor,
  INVENTORY_LIMITS,
  inventoryBatchScopeDigest,
  inventoryCandidateRef,
  inventoryScopeDigest,
  isCreatedAfterAsOf,
  LEARN_MEASUREMENT_INVENTORY_VERSION,
  projectCandidateCatalog,
  projectCandidateEntitlement,
  projectCandidateWatermark,
  projectDeploymentConfiguration,
  projectMeasurementFamilyMetadata,
  projectReportRunMetadata,
  projectScoringExecutionMetadata,
  resolveAsOfTimestamp,
  resolveBoundedPageSize,
} from './lib/learnV2MeasurementInventoryAllowlist'

const inventoryVersionValidator = v.literal(LEARN_MEASUREMENT_INVENTORY_VERSION)
const nullableString = v.union(v.string(), v.null())
const nullableNumber = v.union(v.number(), v.null())
const nullableBoolean = v.union(v.boolean(), v.null())
const booleanOrUnknown = v.union(v.boolean(), v.literal('unknown'))

const projectedScorerBindingValidator = v.object({
  kind: v.union(v.literal('deterministic'), v.literal('model')),
  engineVersion: nullableString,
  configurationId: nullableString,
  configurationVersion: nullableString,
  configurationDigest: nullableString,
  requestedModel: nullableString,
  routingMode: v.union(v.literal('legacy_auto'), v.literal('strict'), v.null()),
  endpoint: nullableString,
  scorerVersion: nullableString,
  promptVersion: nullableString,
  responseSchemaVersion: nullableString,
  parserVersion: nullableString,
  guardVersion: nullableString,
  thresholdVersion: v.string(),
  thresholdPercent: v.number(),
  transitionVersion: v.string(),
})

const deploymentConfigurationResultValidator = v.object({
  inventoryVersion: inventoryVersionValidator,
  asOf: v.number(),
  deployment: v.object({
    frontendDeploymentId: v.literal('unknown'),
    backendDeploymentId: v.literal('unknown'),
    frontendReleaseSha: v.literal('unknown'),
    backendReleaseSha: v.literal('unknown'),
    settingsRevision: v.literal('unknown'),
    storageVersion: v.string(),
    postSealStorageVersion: v.string(),
    reportVersions: v.object({
      reportVersion: v.string(),
      sourceVersion: v.string(),
      queryVersion: v.string(),
      adapterVersion: v.string(),
      buildVersion: v.string(),
      codeVersion: v.string(),
    }),
  }),
  capabilities: v.object({
    measurement: v.object({
      enrollment: v.boolean(),
      delivery: v.boolean(),
      responses: v.boolean(),
      scoring: v.boolean(),
      reports: v.boolean(),
      todayCanvasChecks: v.boolean(),
    }),
    teachingEpochs: v.object({
      hasApprovedTeachingEpochs: v.boolean(),
      approvedTeachingEpochCount: v.number(),
      priorApprovedTeachingEpochRefCount: v.number(),
      approvedEpochs: v.array(v.object({
        epochId: v.string(),
        digest: v.string(),
      })),
      admissionControls: v.object({
        phaseDAdmission: v.boolean(),
        phaseDCanvasAdmission: v.boolean(),
      }),
    }),
    runtimeFlags: v.object({
      learnV2Enabled: v.boolean(),
      learnV2CalendarEnabled: v.boolean(),
      learnV2BlueprintProviderEnabled: v.boolean(),
      learnV2SessionContentProviderEnabled: v.boolean(),
      learnV2TavilySearchEnabled: v.boolean(),
      adaptiveRoutingExperimentEnabled: v.boolean(),
      e2eModeEnabled: v.boolean(),
      adaptivePilotManifestEnvConfigured: v.boolean(),
      adaptivePilotManifest: v.object({
        version: v.string(),
        pilotApproved: v.boolean(),
        gaApproved: v.boolean(),
        cohortSubjectHashCount: v.number(),
        modelPolicyCount: v.number(),
        rollbackEnabled: v.boolean(),
      }),
    }),
  }),
  credentialPresence: v.object({
    openrouterApiKeyPresent: v.boolean(),
    cloudflareAccountIdPresent: v.boolean(),
    cloudflareAiGatewayIdPresent: v.boolean(),
    measurementDeliveryProviderReady: v.boolean(),
    cursorSigningSecretPresent: v.boolean(),
  }),
  protocol: v.object({
    status: v.union(v.literal('configured'), v.literal('unconfigured')),
    version: nullableString,
    epoch: nullableString,
    baselineSha: nullableString,
    cohortVersion: nullableString,
    schedulingPolicyVersion: nullableString,
    enrollmentStartAt: nullableNumber,
    enrollmentEndAt: nullableNumber,
    flows: v.array(v.union(v.literal('v2_today'), v.literal('v2_canvas'))),
    anchorKind: v.union(v.literal('enrollment'), v.literal('sealed_cold'), v.null()),
    coldWindowMs: nullableNumber,
    windowHorizons: v.array(v.union(v.literal(7), v.literal(30))),
    windowPolicyDigest: nullableString,
    scoringBinding: v.union(projectedScorerBindingValidator, v.null()),
  }),
  scorerRegistry: v.object({
    status: v.union(v.literal('configured'), v.literal('unconfigured')),
    epoch: v.string(),
    identityPolicyVersion: v.string(),
    verifiedModelAliasCount: v.number(),
    verifiedModelAliases: v.array(v.object({
      configurationDigest: v.string(),
      requestedModel: v.string(),
      returnedModel: v.string(),
    })),
    savedBinding: v.union(projectedScorerBindingValidator, v.null()),
    implementationPins: v.object({
      payloadBuilder: v.string(),
      requestBuilder: v.string(),
      parser: v.string(),
      currentParser: v.string(),
      arithmeticAndTransition: v.string(),
      executionGuard: v.string(),
      gatewayResponseReader: v.string(),
      gatewaySerializer: v.string(),
      gatewayProvenance: v.string(),
      gatewayTransport: v.string(),
      gatewayErrorPolicy: v.string(),
    }),
    configuredBaselineModels: v.object({
      masteryModel: nullableString,
      calibrationModel: nullableString,
      blueprintModel: nullableString,
      sessionContentModel: nullableString,
      sessionContentVerifierModel: nullableString,
    }),
  }),
  reportApprovalCatalogue: v.object({
    status: v.union(v.literal('configured'), v.literal('unconfigured')),
    approvalCount: v.number(),
    maxOwnersPerApproval: v.number(),
    entries: v.array(v.object({
      approvalDigest: v.string(),
      viewerPrincipalDigest: v.string(),
      principalBindingVersion: v.string(),
      grantVersion: v.string(),
      cohortVersion: v.string(),
      epoch: v.string(),
      protocolVersion: v.string(),
      baselineSha: v.string(),
      frozenAt: v.number(),
      ownerCount: v.number(),
      rosterDigest: v.string(),
      replacementPolicyKind: v.union(v.literal('secondary_only'), v.literal('predeclared')),
      evidenceClass: v.union(v.literal('live'), v.literal('synthetic'), v.literal('unknown')),
    })),
  }),
  gaps: v.array(v.string()),
})

const candidateReadinessEntryValidator = v.object({
  candidateRef: v.string(),
  inputIndex: nullableNumber,
  userRecordPresent: v.boolean(),
  entitlement: v.object({
    learnV2Status: v.union(v.literal('enabled'), v.literal('disabled'), v.literal('unconfigured'), v.literal('unknown')),
    learnV2Enabled: nullableBoolean,
    learnV2UpdatedAt: nullableNumber,
    adaptiveExperienceStatus: v.union(v.literal('enabled'), v.literal('disabled'), v.literal('unconfigured'), v.literal('unknown')),
    adaptiveExperienceEnabled: nullableBoolean,
    adaptiveExperienceUpdatedAt: nullableNumber,
    teachingMembershipArm: v.union(v.literal('baseline'), v.literal('treatment'), v.literal('none'), v.literal('unknown')),
    teachingMembershipEpochId: nullableString,
  }),
  tombstone: v.object({
    present: v.boolean(),
    deletionStatus: v.union(v.literal('none'), v.literal('active'), v.literal('complete')),
  }),
  acceptedT0: v.object({
    availability: v.union(v.literal('available'), v.literal('unavailable'), v.literal('unknown')),
    verifiedAcceptedCount: v.number(),
    scannedSnapshotCount: v.number(),
    scanTruncated: v.boolean(),
  }),
  exposureHistory: v.object({
    classification: v.union(v.literal('prospective_clean'), v.literal('legacy_or_exposed'), v.literal('unknown')),
    reasonCodes: v.array(v.string()),
    exposureCount: v.number(),
    pilotStimulusExposureCount: v.number(),
    activityCount: v.number(),
    opportunityCount: v.number(),
    responseSlotCount: v.number(),
    assignmentCount: v.number(),
    sessionCount: v.number(),
    attemptCount: v.number(),
    scansTruncated: v.boolean(),
  }),
  catalog: v.object({
    present: v.boolean(),
    integrity: v.union(v.literal('valid'), v.literal('missing'), v.literal('duplicate')),
    measurementCapabilityStatus: v.union(v.literal('enabled'), v.literal('disabled'), v.literal('unconfigured'), v.literal('unknown')),
    measurementCapabilityEnabled: nullableBoolean,
    catalogRevision: nullableNumber,
    instrumentationEpoch: nullableString,
    historyCompleteness: v.union(v.literal('prospective_complete'), v.literal('unknown')),
    historyBasisVersion: nullableString,
    historyCoverageWatermark: nullableString,
    createdAt: nullableNumber,
  }),
  watermark: v.object({
    present: v.boolean(),
    integrity: v.union(v.literal('valid'), v.literal('missing'), v.literal('duplicate')),
    sequence: nullableNumber,
    historyCoverage: v.union(v.literal('complete'), v.literal('unknown')),
    dueWorkThrough: nullableNumber,
    reportRevoked: booleanOrUnknown,
    updatedAt: nullableNumber,
  }),
  gaps: v.array(v.string()),
})

const candidateReadinessResultValidator = v.object({
  inventoryVersion: inventoryVersionValidator,
  asOf: v.number(),
  scopeDigest: v.string(),
  pageCursor: nullableString,
  mode: v.union(v.literal('indexed_users'), v.literal('explicit_batch')),
  pageSize: v.number(),
  skippedAfterAsOfCount: v.number(),
  candidates: v.array(candidateReadinessEntryValidator),
  summary: v.object({
    candidateCount: v.number(),
    entitledCount: v.number(),
    tombstonedCount: v.number(),
    catalogPresentCount: v.number(),
    measurementEnabledCount: v.number(),
    prospectiveCleanCount: v.number(),
    legacyOrExposedCount: v.number(),
    unknownExposureHistoryCount: v.number(),
    watermarkPresentCount: v.number(),
    watermarkCompleteCount: v.number(),
    watermarkRevokedCount: v.number(),
    acceptedT0AvailableCount: v.number(),
    candidatesWithGapsCount: v.number(),
  }),
  isDone: v.boolean(),
  nextCursor: nullableString,
})

const measurementFamilyEntryValidator = v.object({
  ownerRef: v.string(),
  familyId: v.id('learnMeasurementFamilies'),
  familyKey: v.string(),
  revision: v.number(),
  recordRevision: v.number(),
  status: v.union(
    v.literal('provisional_equivalent'),
    v.literal('empirically_supported'),
    v.literal('quarantined'),
    v.literal('retired'),
  ),
  reasonCode: v.string(),
  evidenceStatus: v.union(v.literal('available'), v.literal('evidence_unavailable')),
  invalidated: v.boolean(),
  depth: v.union(v.literal('foundational'), v.literal('working'), v.literal('advanced')),
  coreFormCount: v.union(v.literal(2), v.literal(3)),
  totalFormCount: v.number(),
  equivalenceVersion: v.string(),
  equivalencePins: v.object({
    responseModality: v.string(),
    scoreScale: v.literal('percent_0_100'),
    criteriaDigest: v.string(),
    thresholdVersion: v.string(),
  }),
  assessmentContractVersion: v.string(),
  assessmentContractDigest: v.string(),
  validationArtifactDigest: v.string(),
  validation: v.object({
    present: v.boolean(),
    decision: v.union(v.literal('pass'), v.literal('reject'), v.literal('unknown')),
    check: v.union(
      v.literal('source_key_correctness'),
      v.literal('same_case_novelty'),
      v.literal('comparable_forms'),
      v.literal('publication'),
      v.null(),
    ),
    reasonCode: nullableString,
    validatorVersion: nullableString,
    promptVersion: nullableString,
    evidenceStatus: v.union(v.literal('available'), v.literal('evidence_unavailable'), v.literal('unknown')),
    invalidated: v.boolean(),
    pinsMatch: v.boolean(),
    hasCoverageWatermark: v.boolean(),
  }),
  pilotBinding: v.object({
    isPilotBound: v.boolean(),
    pilotSpaceId: v.union(v.id('learningVoids'), v.null()),
    pilotScoped: v.boolean(),
    pilotReserve: v.boolean(),
    markerPresent: v.boolean(),
    provisionedOnly: v.boolean(),
    retiring: v.boolean(),
    evidenceWithdrawn: v.boolean(),
    activeTeachingLineageCount: v.number(),
    requiredSeparationPairCount: v.number(),
    activeSeparationProofCount: v.number(),
    separationCoverage: v.union(
      v.literal('complete'),
      v.literal('partial'),
      v.literal('none'),
      v.literal('not_applicable'),
      v.literal('unknown'),
    ),
  }),
  items: v.object({
    scannedCount: v.number(),
    publishedCount: v.number(),
    publishedCoreCount: v.number(),
    publishedReserveCount: v.number(),
    statusCounts: v.object({
      candidate: v.number(),
      quarantined: v.number(),
      published: v.number(),
      retired: v.number(),
    }),
    publishedFormLabels: v.array(v.string()),
    coreFormLabels: v.array(v.string()),
    forms: v.array(v.object({
      formLabel: v.string(),
      reserve: v.boolean(),
      status: v.union(
        v.literal('candidate'),
        v.literal('quarantined'),
        v.literal('published'),
        v.literal('retired'),
      ),
      itemRevision: v.number(),
      evidenceStatus: v.union(v.literal('available'), v.literal('evidence_unavailable')),
      invalidated: v.boolean(),
      responseSpecKind: v.union(
        v.literal('keyed'),
        v.literal('numeric'),
        v.literal('ordered'),
        v.literal('bounded_rubric'),
      ),
      responseSpecVersion: v.string(),
      generatorVersion: v.string(),
      catalogRevision: v.number(),
      hasScoringSpec: v.boolean(),
      scoringSpecRevision: v.number(),
      hasPublicationValidation: v.boolean(),
      promptDigest: v.string(),
      scoringSpecDigest: v.string(),
      supportManifestDigest: v.string(),
    })),
    itemScanTruncated: v.boolean(),
  }),
  createdAt: v.number(),
  gaps: v.array(v.string()),
})

const measurementFamiliesResultValidator = v.object({
  inventoryVersion: inventoryVersionValidator,
  asOf: v.number(),
  scopeDigest: v.string(),
  pageCursor: nullableString,
  pageSize: v.number(),
  skippedAfterAsOfCount: v.number(),
  families: v.array(measurementFamilyEntryValidator),
  summary: v.object({
    familyCount: v.number(),
    statusCounts: v.object({
      provisional_equivalent: v.number(),
      empirically_supported: v.number(),
      quarantined: v.number(),
      retired: v.number(),
    }),
    pilotBoundCount: v.number(),
    totalPublishedItemCount: v.number(),
    familiesWithGapsCount: v.number(),
  }),
  isDone: v.boolean(),
  nextCursor: nullableString,
})

const scorerAndReportRunsResultValidator = v.object({
  inventoryVersion: inventoryVersionValidator,
  asOf: v.number(),
  scopeDigest: v.string(),
  pageCursor: nullableString,
  phase: v.union(v.literal('report_runs'), v.literal('scoring_executions')),
  missingApprovalDigestCount: v.number(),
  allRunsHaveApprovalDigest: booleanOrUnknown,
  complete: v.boolean(),
  nextCursor: nullableString,
  reportRuns: v.object({
    scannedCount: v.number(),
    skippedAfterAsOfCount: v.number(),
    postAsOfSettlementCount: v.number(),
    complete: v.boolean(),
    statusCounts: v.object({
      building: v.number(),
      sealed: v.number(),
      failed: v.number(),
      stale: v.number(),
      unknown: v.number(),
    }),
    missingApprovalDigestCount: v.number(),
    presentApprovalDigestCount: v.number(),
    missingApprovalDigestRunIds: v.array(v.id('learnMeasurementReportRuns')),
    allPageRunsHaveApprovalDigest: v.boolean(),
    allRunsHaveApprovalDigest: booleanOrUnknown,
    runs: v.array(v.object({
      reportRunId: v.id('learnMeasurementReportRuns'),
      ownerRef: v.string(),
      cohortVersion: v.string(),
      epoch: v.string(),
      protocolVersion: v.string(),
      baselineSha: v.string(),
      reportVersion: v.string(),
      queryVersion: v.string(),
      adapterVersion: v.string(),
      codeVersion: v.string(),
      status: v.union(
        v.literal('building'),
        v.literal('sealed'),
        v.literal('failed'),
        v.literal('stale'),
        v.literal('unknown'),
      ),
      hasApprovalDigest: v.boolean(),
      approvalDigest: nullableString,
      sourceCoverage: v.union(v.literal('complete'), v.literal('unknown')),
      rowCount: v.number(),
      inputBytes: v.number(),
      enrollmentStartAt: v.number(),
      enrollmentEndAt: v.number(),
      cutoff: v.number(),
      createdAt: v.number(),
      reasonCode: nullableString,
      syntheticEvidence: booleanOrUnknown,
      settledAfterAsOf: v.boolean(),
    })),
  }),
  scoringExecutions: v.object({
    scannedCount: v.number(),
    skippedAfterAsOfCount: v.number(),
    postAsOfSettlementCount: v.number(),
    complete: v.boolean(),
    outcomeCounts: v.object({
      pending: v.number(),
      validated: v.number(),
      refused: v.number(),
      error: v.number(),
      reconciliation_required: v.number(),
    }),
    identityStatusCounts: v.object({
      deterministic: v.number(),
      verified: v.number(),
      unknown: v.number(),
      mismatch: v.number(),
      unverified_legacy: v.number(),
    }),
    configurations: v.array(v.object({
      configurationKey: v.string(),
      scoringKind: v.union(v.literal('deterministic'), v.literal('model')),
      configurationId: nullableString,
      configurationVersion: nullableString,
      configurationDigest: v.string(),
      frozenConfigurationDigest: v.string(),
      frozenConfigurationMatchesBinding: v.boolean(),
      bindingRequestedModel: nullableString,
      requestedModel: nullableString,
      configuredModel: nullableString,
      returnedModel: nullableString,
      observedIdentityStatus: v.union(
        v.literal('deterministic'),
        v.literal('verified'),
        v.literal('unknown'),
        v.literal('mismatch'),
        v.literal('unverified_legacy'),
      ),
      verifiedUpstream: nullableString,
      observedUpstream: nullableString,
      routingMode: v.union(v.literal('legacy_auto'), v.literal('strict'), v.null()),
      configuredEndpoint: nullableString,
      observedEndpoint: nullableString,
      observedRevision: nullableString,
      observedFingerprint: nullableString,
      observationSource: nullableString,
      observationVersion: nullableString,
      pins: v.object({
        engineVersion: nullableString,
        scorerVersion: nullableString,
        promptVersion: nullableString,
        responseSchemaVersion: nullableString,
        parserVersion: nullableString,
        guardVersion: nullableString,
        thresholdVersion: v.string(),
        thresholdPercent: v.number(),
        transitionVersion: v.string(),
        transportSettingsDigest: v.string(),
        requestSettingsDigest: nullableString,
      }),
      count: v.number(),
      outcomeCounts: v.object({
        pending: v.number(),
        validated: v.number(),
        refused: v.number(),
        error: v.number(),
        reconciliation_required: v.number(),
      }),
      evidenceStatusCounts: v.object({
        available: v.number(),
        evidence_unavailable: v.number(),
      }),
    })),
  }),
})

async function hasInventoryReadHeadroom(ctx: QueryCtx): Promise<boolean> {
  const metrics = await ctx.meta.getTransactionMetrics()
  return metrics.bytesRead.remaining >= INVENTORY_LIMITS.minTransactionBytesRemaining
    && metrics.documentsRead.remaining >= INVENTORY_LIMITS.minTransactionDocumentsRemaining
    && metrics.databaseQueries.remaining >= INVENTORY_LIMITS.minTransactionQueriesRemaining
}

async function inspectCandidateAcceptedT0(ctx: QueryCtx, userId: string, asOf: number) {
  const snapshots = await ctx.db
    .query('learnSourceSnapshots')
    .withIndex('by_userId', q => q.eq('userId', userId))
    .take(INVENTORY_LIMITS.maxCandidateSourcesScanned + 1)
  const snapshotScanTruncated = snapshots.length > INVENTORY_LIMITS.maxCandidateSourcesScanned
  const boundedSnapshots = snapshots
    .slice(0, INVENTORY_LIMITS.maxCandidateSourcesScanned)
    .filter(row => row.createdAt <= asOf && (row.acceptedAt === undefined || row.acceptedAt <= asOf))

  const candidateAccepted = boundedSnapshots.filter(row =>
    row.status === 'user_accepted'
    && (row.effectiveStatus ?? row.status) === 'user_accepted'
    && (row.evidencePurgedAt === undefined || row.evidencePurgedAt > asOf)
    && row.conflictStatus === 'clear'
    && row.rightsStatus !== 'prohibited',
  )

  const identityCheckTruncated = candidateAccepted.length > INVENTORY_LIMITS.maxCandidateIdentityChecks
  const voidCache = new Map<Id<'learningVoids'>, Doc<'learningVoids'> | null>()
  const folderAsOfCache = new Map<Id<'folders'>, boolean>()
  const liveFolders = createLiveFolderChecker(ctx, userId)
  let excerptScanTruncated = false
  let budgetTruncated = false
  let folderAndExcerptOps = 0

  const getLearningVoid = async (learningVoidId: Id<'learningVoids'>) => {
    if (voidCache.has(learningVoidId)) return voidCache.get(learningVoidId) ?? null
    const loaded = await ctx.db.get(learningVoidId)
    voidCache.set(learningVoidId, loaded)
    return loaded
  }

  const isFolderLiveAtAsOf = async (folderId: Id<'folders'>): Promise<boolean> => {
    if (folderAsOfCache.has(folderId)) return folderAsOfCache.get(folderId)!
    folderAndExcerptOps++
    const leaf = await liveFolders.getLiveFolder(folderId)
    if (!leaf) {
      folderAsOfCache.set(folderId, false)
      return false
    }
    let current: Doc<'folders'> | null = leaf
    let depth = 0
    while (current) {
      if (isCreatedAfterAsOf(current._creationTime, asOf)) {
        folderAsOfCache.set(folderId, false)
        return false
      }
      if (!current.parentId) break
      if (++depth >= MAX_FOLDER_ANCESTRY_DEPTH) {
        folderAsOfCache.set(folderId, false)
        return false
      }
      current = await liveFolders.getLiveFolder(current.parentId)
      if (!current) {
        folderAsOfCache.set(folderId, false)
        return false
      }
    }
    folderAsOfCache.set(folderId, true)
    return true
  }

  let verifiedAcceptedCount = 0
  for (const snapshot of candidateAccepted.slice(0, INVENTORY_LIMITS.maxCandidateIdentityChecks)) {
    if (
      folderAndExcerptOps >= INVENTORY_LIMITS.maxCandidateFolderAndExcerptOps
      || !(await hasInventoryReadHeadroom(ctx))
    ) {
      budgetTruncated = true
      break
    }

    const learningVoid = await getLearningVoid(snapshot.learningVoidId)
    if (
      !learningVoid
      || learningVoid.userId !== userId
      || learningVoid.status === 'archived'
      || learningVoid.createdAt > asOf
    ) {
      continue
    }
    if (!(await isFolderLiveAtAsOf(learningVoid.folderId))) continue

    const identity = await ctx.db.get(snapshot.sourceIdentityId)
    if (
      !identity
      || identity.userId !== userId
      || identity.learningVoidId !== snapshot.learningVoidId
      || isCreatedAfterAsOf(identity._creationTime, asOf)
    ) {
      continue
    }
    if (identity.tombstonedAt !== undefined && identity.tombstonedAt <= asOf) continue

    if (identity.folderDocumentId !== undefined) {
      const document = await ctx.db.get(identity.folderDocumentId)
      if (
        !document
        || document.userId !== userId
        || document.status !== 'success'
        || isCreatedAfterAsOf(document._creationTime, asOf)
        || !documentMatchesSnapshot(document, snapshot)
      ) {
        continue
      }
      if (!(await isFolderLiveAtAsOf(document.folderId))) continue
    }

    if (identity.origin === 'folder_document') {
      if (!identity.folderDocumentId || !snapshot.contentHash || !snapshot.sourceRevision) {
        continue
      }
      folderAndExcerptOps++
      const earliestPurgedExcerpt = await ctx.db
        .query('learnSourceExcerpts')
        .withIndex('by_userId_and_sourceSnapshotId_and_evidencePurgedAt', q =>
          q.eq('userId', userId).eq('sourceSnapshotId', snapshot._id).gt('evidencePurgedAt', undefined))
        .first()
      if (
        earliestPurgedExcerpt
        && earliestPurgedExcerpt.evidencePurgedAt !== undefined
        && earliestPurgedExcerpt.evidencePurgedAt <= asOf
      ) {
        continue
      }
      verifiedAcceptedCount++
      continue
    }

    if (snapshot.rightsStatus !== 'permitted') continue
    folderAndExcerptOps++
    const excerpts = await ctx.db
      .query('learnSourceExcerpts')
      .withIndex('by_userId_and_sourceSnapshotId', q =>
        q.eq('userId', userId).eq('sourceSnapshotId', snapshot._id))
      .take(INVENTORY_LIMITS.maxCandidateExcerptsPerSnapshot + 1)
    const boundedExcerpts = excerpts.slice(0, INVENTORY_LIMITS.maxCandidateExcerptsPerSnapshot)
    const hasUsableExcerpt = boundedExcerpts.some(excerpt =>
      !isCreatedAfterAsOf(excerpt._creationTime, asOf)
      && excerpt.rightsStatus === 'permitted'
      && (excerpt.evidencePurgedAt === undefined || excerpt.evidencePurgedAt > asOf)
      && Boolean(excerpt.excerpt?.trim()),
    )
    if (hasUsableExcerpt) {
      verifiedAcceptedCount++
    } else if (excerpts.length > INVENTORY_LIMITS.maxCandidateExcerptsPerSnapshot) {
      excerptScanTruncated = true
    }
  }

  const scanTruncated = snapshotScanTruncated
    || identityCheckTruncated
    || excerptScanTruncated
    || budgetTruncated
  const availability: 'available' | 'unavailable' | 'unknown' = verifiedAcceptedCount > 0
    ? 'available'
    : scanTruncated
      ? 'unknown'
      : 'unavailable'

  return {
    availability,
    verifiedAcceptedCount,
    scannedSnapshotCount: boundedSnapshots.length,
    scanTruncated,
  }
}

async function inspectCandidateReadiness(
  ctx: QueryCtx,
  userId: string,
  userRow: Doc<'users'> | null,
  inputIndex: number | null,
  asOf: number,
) {
  const [
    candidateRef,
    deletionJob,
    catalogRows,
    watermarkRows,
    acceptedT0,
    exposureRows,
    pilotStimulusExposureRows,
    activityRows,
    opportunityRows,
    responseSlotRows,
    assignmentRows,
    sessionRows,
    attemptRows,
  ] = await Promise.all([
    inventoryCandidateRef(userId),
    ctx.db.query('accountDeletionJobs').withIndex('by_userId', q => q.eq('userId', userId)).first(),
    ctx.db.query('learnAssessmentCatalogs').withIndex('by_userId', q => q.eq('userId', userId)).take(2),
    ctx.db.query('learnMeasurementSourceWatermarks').withIndex('by_userId', q => q.eq('userId', userId)).take(2),
    inspectCandidateAcceptedT0(ctx, userId, asOf),
    ctx.db.query('learnAssessmentExposures').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateExposuresScanned + 1),
    ctx.db.query('learnPilotStimulusExposures').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidatePilotStimulusExposuresScanned + 1),
    ctx.db.query('learningThreadActivities').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateActivitiesScanned + 1),
    ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateOpportunitiesScanned + 1),
    ctx.db.query('learnResponseSlots').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateResponseSlotsScanned + 1),
    ctx.db.query('learnMeasurementAssignments').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateAssignmentsScanned + 1),
    ctx.db.query('studySessions').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateSessionsScanned + 1),
    ctx.db.query('masteryAttempts').withIndex('by_userId', q => q.eq('userId', userId))
      .take(INVENTORY_LIMITS.maxCandidateAttemptsScanned + 1),
  ])

  const userRecordPresent = userRow !== null && !isCreatedAfterAsOf(userRow._creationTime, asOf)
  const entitlement = projectCandidateEntitlement(userRow, asOf)
  const observedDeletionJob = deletionJob && deletionJob.startedAt <= asOf ? deletionJob : null
  const tombstone = {
    present: observedDeletionJob !== null,
    deletionStatus: observedDeletionJob ? observedDeletionJob.status : ('none' as const),
  }
  const catalog = projectCandidateCatalog(catalogRows, asOf)
  const watermark = projectCandidateWatermark(watermarkRows, asOf)
  const exposureHistory = classifyCandidateExposureHistory({
    catalog,
    exposures: exposureRows.slice(0, INVENTORY_LIMITS.maxCandidateExposuresScanned),
    exposuresTruncated: exposureRows.length > INVENTORY_LIMITS.maxCandidateExposuresScanned,
    pilotStimulusExposures: pilotStimulusExposureRows.slice(0, INVENTORY_LIMITS.maxCandidatePilotStimulusExposuresScanned),
    pilotStimulusExposuresTruncated: pilotStimulusExposureRows.length > INVENTORY_LIMITS.maxCandidatePilotStimulusExposuresScanned,
    activities: activityRows.slice(0, INVENTORY_LIMITS.maxCandidateActivitiesScanned),
    activitiesTruncated: activityRows.length > INVENTORY_LIMITS.maxCandidateActivitiesScanned,
    opportunities: opportunityRows.slice(0, INVENTORY_LIMITS.maxCandidateOpportunitiesScanned),
    opportunitiesTruncated: opportunityRows.length > INVENTORY_LIMITS.maxCandidateOpportunitiesScanned,
    responseSlots: responseSlotRows.slice(0, INVENTORY_LIMITS.maxCandidateResponseSlotsScanned),
    responseSlotsTruncated: responseSlotRows.length > INVENTORY_LIMITS.maxCandidateResponseSlotsScanned,
    assignments: assignmentRows.slice(0, INVENTORY_LIMITS.maxCandidateAssignmentsScanned),
    assignmentsTruncated: assignmentRows.length > INVENTORY_LIMITS.maxCandidateAssignmentsScanned,
    sessions: sessionRows.slice(0, INVENTORY_LIMITS.maxCandidateSessionsScanned),
    sessionsTruncated: sessionRows.length > INVENTORY_LIMITS.maxCandidateSessionsScanned,
    attempts: attemptRows.slice(0, INVENTORY_LIMITS.maxCandidateAttemptsScanned),
    attemptsTruncated: attemptRows.length > INVENTORY_LIMITS.maxCandidateAttemptsScanned,
    asOf,
  })

  const gaps: string[] = []
  if (!userRecordPresent) gaps.push(userRow ? 'user_created_after_as_of' : 'user_record_missing')
  else {
    if (userRow?.learnV2Entitlement && userRow.learnV2Entitlement.updatedAt > asOf) {
      gaps.push('learn_v2_entitlement_updated_after_as_of')
    }
    if (userRow?.learnAdaptiveExperienceEntitlement && userRow.learnAdaptiveExperienceEntitlement.updatedAt > asOf) {
      gaps.push('adaptive_experience_entitlement_updated_after_as_of')
    }
    if (userRow?.learnTeachingMembership && userRow.learnTeachingMembership.boundAt > asOf) {
      gaps.push('teaching_membership_bound_after_as_of')
    }
  }
  if (entitlement.learnV2Status !== 'enabled') gaps.push('learn_v2_entitlement_not_enabled')
  if (tombstone.present) gaps.push('account_deletion_tombstone_present')
  if (acceptedT0.availability === 'unknown') gaps.push('t0_source_availability_unknown')
  else if (acceptedT0.availability === 'unavailable') gaps.push('accepted_t0_unavailable')
  if (acceptedT0.scanTruncated) gaps.push('t0_source_scan_truncated')
  if (exposureHistory.classification === 'unknown') gaps.push('exposure_history_unknown')
  if (exposureHistory.scansTruncated) gaps.push('exposure_history_scan_truncated')
  if (!catalog.present) gaps.push('catalog_missing')
  else if (catalog.integrity === 'duplicate') gaps.push('catalog_duplicate')
  else {
    if (catalog.measurementCapabilityStatus !== 'enabled') gaps.push('measurement_capability_not_enabled')
    if (catalog.historyCompleteness !== 'prospective_complete') gaps.push('catalog_history_completeness_unknown')
  }
  if (!watermark.present) gaps.push('watermark_missing')
  else if (watermark.integrity === 'duplicate') gaps.push('watermark_duplicate')
  else {
    if (watermark.updatedAt === null) gaps.push('watermark_updated_after_as_of')
    if (watermark.historyCoverage !== 'complete') gaps.push('watermark_history_coverage_unknown')
    if (watermark.reportRevoked === true) gaps.push('watermark_report_revoked')
    else if (watermark.reportRevoked === 'unknown') gaps.push('watermark_report_revocation_unknown')
  }
  gaps.sort()

  return {
    candidateRef,
    inputIndex,
    userRecordPresent,
    entitlement,
    tombstone,
    acceptedT0,
    exposureHistory,
    catalog,
    watermark,
    gaps,
  }
}

export const inventoryDeploymentConfiguration = internalQuery({
  args: {
    asOf: v.optional(v.number()),
  },
  returns: deploymentConfigurationResultValidator,
  handler: async (_ctx, args) => {
    const asOf = resolveAsOfTimestamp(args.asOf)
    const protocol = getFrozenLearnMeasurementProtocol()
    const { registry, saved } = await getLearnMeasurementScorer()

    return await projectDeploymentConfiguration({
      asOf,
      measurementCapabilities: LEARN_MEASUREMENT_CAPABILITIES,
      hasApprovedTeachingEpochs: HAS_APPROVED_LEARN_TEACHING_EPOCHS,
      approvedTeachingEpochs: APPROVED_LEARN_TEACHING_EPOCHS,
      priorApprovedTeachingEpochRefs: PRIOR_APPROVED_LEARN_TEACHING_EPOCH_REFS,
      teachingAdmissionControls: LEARN_TEACHING_ADMISSION_CONTROLS,
      protocol,
      scorerRegistry: registry,
      savedScorer: saved,
      reportApprovals: LEARN_REPORT_APPROVALS,
      env: process.env,
    })
  },
})

export const inventoryCandidateReadiness = internalQuery({
  args: {
    userIds: v.optional(v.array(v.string())),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    asOf: v.optional(v.number()),
  },
  returns: candidateReadinessResultValidator,
  handler: async (ctx, args) => {
    const asOf = resolveAsOfTimestamp(args.asOf)
    const pageCursor = args.cursor ?? null
    const candidates = []
    let mode: 'indexed_users' | 'explicit_batch' = 'indexed_users'
    let scopeDigest: string
    let pageSize: number
    let isDone = true
    let nextCursor: string | null = null
    let skippedAfterAsOfCount = 0

    if (args.userIds !== undefined) {
      if (pageCursor !== null) {
        throw new Error('Cannot combine explicit userIds batch with cursor pagination')
      }
      if (args.userIds.length > INVENTORY_LIMITS.maxCandidatePageSize) {
        throw new RangeError(
          `Explicit candidate batch size must not exceed ${INVENTORY_LIMITS.maxCandidatePageSize}`,
        )
      }
      mode = 'explicit_batch'
      scopeDigest = await inventoryBatchScopeDigest(args.userIds)
      pageSize = args.userIds.length
      for (let index = 0; index < args.userIds.length; index++) {
        const userId = args.userIds[index]!
        const user = await ctx.db
          .query('users')
          .withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId))
          .unique()
        candidates.push(await inspectCandidateReadiness(ctx, userId, user, index, asOf))
      }
    } else {
      scopeDigest = await inventoryScopeDigest(undefined)
      const cursorState = decodeInventoryTableCursor(pageCursor, {
        query: 'candidate_readiness',
        scopeDigest,
        asOf,
      })
      pageSize = resolveBoundedPageSize(
        args.limit,
        INVENTORY_LIMITS.defaultCandidatePageSize,
        INVENTORY_LIMITS.maxCandidatePageSize,
      )
      const page = await ctx.db
        .query('users')
        .withIndex('by_creation_time')
        .paginate({
          cursor: cursorState.tableCursor,
          numItems: pageSize,
          maximumBytesRead: INVENTORY_LIMITS.maxPaginationBytesRead,
        })
      isDone = page.isDone
      nextCursor = page.isDone
        ? null
        : encodeInventoryTableCursor({
            version: cursorState.version,
            query: 'candidate_readiness',
            tableCursor: page.continueCursor,
            scopeDigest,
            asOf,
          })
      for (const user of page.page) {
        if (isCreatedAfterAsOf(user._creationTime, asOf)) {
          skippedAfterAsOfCount++
          continue
        }
        candidates.push(await inspectCandidateReadiness(ctx, user.tokenIdentifier, user, null, asOf))
      }
    }

    const summary = {
      candidateCount: candidates.length,
      entitledCount: 0,
      tombstonedCount: 0,
      catalogPresentCount: 0,
      measurementEnabledCount: 0,
      prospectiveCleanCount: 0,
      legacyOrExposedCount: 0,
      unknownExposureHistoryCount: 0,
      watermarkPresentCount: 0,
      watermarkCompleteCount: 0,
      watermarkRevokedCount: 0,
      acceptedT0AvailableCount: 0,
      candidatesWithGapsCount: 0,
    }
    for (const candidate of candidates) {
      if (candidate.entitlement.learnV2Status === 'enabled') summary.entitledCount++
      if (candidate.tombstone.present) summary.tombstonedCount++
      if (candidate.catalog.present && candidate.catalog.integrity === 'valid') summary.catalogPresentCount++
      if (candidate.catalog.measurementCapabilityStatus === 'enabled') summary.measurementEnabledCount++
      if (candidate.exposureHistory.classification === 'prospective_clean') summary.prospectiveCleanCount++
      else if (candidate.exposureHistory.classification === 'legacy_or_exposed') summary.legacyOrExposedCount++
      else summary.unknownExposureHistoryCount++
      if (candidate.watermark.present && candidate.watermark.integrity === 'valid') summary.watermarkPresentCount++
      if (candidate.watermark.historyCoverage === 'complete') summary.watermarkCompleteCount++
      if (candidate.watermark.reportRevoked === true) summary.watermarkRevokedCount++
      if (candidate.acceptedT0.availability === 'available') summary.acceptedT0AvailableCount++
      if (candidate.gaps.length > 0) summary.candidatesWithGapsCount++
    }

    return {
      inventoryVersion: LEARN_MEASUREMENT_INVENTORY_VERSION,
      asOf,
      scopeDigest,
      pageCursor,
      mode,
      pageSize,
      skippedAfterAsOfCount,
      candidates,
      summary,
      isDone,
      nextCursor,
    }
  },
})

export const inventoryMeasurementFamilies = internalQuery({
  args: {
    userId: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    asOf: v.optional(v.number()),
  },
  returns: measurementFamiliesResultValidator,
  handler: async (ctx, args) => {
    const asOf = resolveAsOfTimestamp(args.asOf)
    const scopeDigest = await inventoryScopeDigest(args.userId)
    const pageCursor = args.cursor ?? null
    const cursorState = decodeInventoryTableCursor(pageCursor, {
      query: 'measurement_families',
      scopeDigest,
      asOf,
    })
    const pageSize = resolveBoundedPageSize(
      args.limit,
      INVENTORY_LIMITS.defaultFamilyPageSize,
      INVENTORY_LIMITS.maxFamilyPageSize,
    )
    const familyQuery = args.userId !== undefined
      ? ctx.db.query('learnMeasurementFamilies').withIndex('by_userId', q => q.eq('userId', args.userId!))
      : ctx.db.query('learnMeasurementFamilies').withIndex('by_creation_time')
    const page = await familyQuery.paginate({
      cursor: cursorState.tableCursor,
      numItems: pageSize,
      maximumBytesRead: INVENTORY_LIMITS.maxPaginationBytesRead,
    })

    const families = []
    let skippedAfterAsOfCount = 0
    for (const family of page.page) {
      if (family.createdAt > asOf) {
        skippedAfterAsOfCount++
        continue
      }
      const [itemRows, rawValidation, pilotMarker, activeProofRows, withdrawnProofRows, teachingLineageRows] = await Promise.all([
        ctx.db
          .query('learnMeasurementItems')
          .withIndex('by_userId_and_familyId_and_familyRevision_and_formLabel', q =>
            q.eq('userId', family.userId).eq('familyId', family._id).eq('familyRevision', family.revision))
          .take(INVENTORY_LIMITS.maxFamilyItemsScanned + 1),
        family.validationId ? ctx.db.get(family.validationId) : Promise.resolve(null),
        family.pilotSpaceId !== undefined
          ? ctx.db
            .query('learnPilotFolderTombstones')
            .withIndex('by_learningVoidId', q => q.eq('learningVoidId', family.pilotSpaceId))
            .unique()
          : Promise.resolve(null),
        family.pilotSpaceId !== undefined
          ? ctx.db
            .query('learnSeparationProofs')
            .withIndex('by_userId_and_pilotSpaceId_and_withdrawnAt', q =>
              q.eq('userId', family.userId).eq('pilotSpaceId', family.pilotSpaceId!).eq('withdrawnAt', undefined))
            .take(INVENTORY_LIMITS.maxFamilySeparationProofsScanned + 1)
          : Promise.resolve([]),
        family.pilotSpaceId !== undefined
          ? ctx.db
            .query('learnSeparationProofs')
            .withIndex('by_userId_and_pilotSpaceId_and_withdrawnAt', q =>
              q.eq('userId', family.userId).eq('pilotSpaceId', family.pilotSpaceId!).gt('withdrawnAt', undefined))
            .take(INVENTORY_LIMITS.maxFamilySeparationProofsScanned + 1)
          : Promise.resolve([]),
        family.pilotSpaceId !== undefined
          ? ctx.db
            .query('learnArtifactLineages')
            .withIndex('by_userId_and_pilotSpaceId_and_classification', q =>
              q.eq('userId', family.userId).eq('pilotSpaceId', family.pilotSpaceId!).eq('classification', 'teaching'))
            .take(INVENTORY_LIMITS.maxFamilyTeachingLineagesScanned + 1)
          : Promise.resolve([]),
      ])

      const validation = rawValidation && rawValidation.userId === family.userId ? rawValidation : null
      const ownedPilotMarker = pilotMarker && pilotMarker.userId === family.userId ? pilotMarker : null
      families.push(await projectMeasurementFamilyMetadata({
        family,
        items: itemRows.slice(0, INVENTORY_LIMITS.maxFamilyItemsScanned),
        itemScanTruncated: itemRows.length > INVENTORY_LIMITS.maxFamilyItemsScanned,
        validation,
        pilotMarker: ownedPilotMarker,
        activeSeparationProofs: activeProofRows.slice(0, INVENTORY_LIMITS.maxFamilySeparationProofsScanned),
        separationScanTruncated: activeProofRows.length > INVENTORY_LIMITS.maxFamilySeparationProofsScanned,
        withdrawnSeparationProofs: withdrawnProofRows.slice(0, INVENTORY_LIMITS.maxFamilySeparationProofsScanned),
        withdrawnSeparationScanTruncated: withdrawnProofRows.length > INVENTORY_LIMITS.maxFamilySeparationProofsScanned,
        teachingLineages: teachingLineageRows.slice(0, INVENTORY_LIMITS.maxFamilyTeachingLineagesScanned),
        teachingLineageScanTruncated: teachingLineageRows.length > INVENTORY_LIMITS.maxFamilyTeachingLineagesScanned,
        asOf,
      }))
    }

    const statusCounts = {
      provisional_equivalent: 0,
      empirically_supported: 0,
      quarantined: 0,
      retired: 0,
    }
    let pilotBoundCount = 0
    let totalPublishedItemCount = 0
    let familiesWithGapsCount = 0

    for (const family of families) {
      statusCounts[family.status]++
      if (family.pilotBinding.isPilotBound) pilotBoundCount++
      totalPublishedItemCount += family.items.publishedCount
      if (family.gaps.length > 0) familiesWithGapsCount++
    }

    return {
      inventoryVersion: LEARN_MEASUREMENT_INVENTORY_VERSION,
      asOf,
      scopeDigest,
      pageCursor,
      pageSize,
      skippedAfterAsOfCount,
      families,
      summary: {
        familyCount: families.length,
        statusCounts,
        pilotBoundCount,
        totalPublishedItemCount,
        familiesWithGapsCount,
      },
      isDone: page.isDone,
      nextCursor: page.isDone
        ? null
        : encodeInventoryTableCursor({
            version: cursorState.version,
            query: 'measurement_families',
            tableCursor: page.continueCursor,
            scopeDigest,
            asOf,
          }),
    }
  },
})

export const inventoryScorerAndReportRuns = internalQuery({
  args: {
    userId: v.optional(v.string()),
    cursor: v.optional(v.union(v.string(), v.null())),
    limit: v.optional(v.number()),
    asOf: v.optional(v.number()),
  },
  returns: scorerAndReportRunsResultValidator,
  handler: async (ctx, args) => {
    const asOf = resolveAsOfTimestamp(args.asOf)
    const pageSize = resolveBoundedPageSize(
      args.limit,
      INVENTORY_LIMITS.defaultRunPageSize,
      INVENTORY_LIMITS.maxRunPageSize,
    )
    const scopeDigest = await inventoryScopeDigest(args.userId)
    const pageCursor = args.cursor ?? null
    const cursorState = decodeScorerReportCursor(pageCursor, { scopeDigest, asOf })
    const resumedReportRuns = cursorState.phase !== 'report_runs' || cursorState.tableCursor !== null

    let reportRunsComplete = cursorState.phase === 'scoring_executions'
    let reportSkippedAfterAsOfCount = 0
    let reportPostAsOfSettlementCount = 0
    const reportStatusCounts = { building: 0, sealed: 0, failed: 0, stale: 0, unknown: 0 }
    let missingApprovalDigestCount = 0
    let presentApprovalDigestCount = 0
    const missingApprovalDigestRunIds: Id<'learnMeasurementReportRuns'>[] = []
    const projectedRuns = []

    let scoringExecutionsComplete = false
    let scoringSkippedAfterAsOfCount = 0
    let scoringPostAsOfSettlementCount = 0
    const scoringOutcomeCounts = {
      pending: 0,
      validated: 0,
      refused: 0,
      error: 0,
      reconciliation_required: 0,
    }
    const scoringIdentityStatusCounts = {
      deterministic: 0,
      verified: 0,
      unknown: 0,
      mismatch: 0,
      unverified_legacy: 0,
    }
    const projectedExecutions = []
    let nextCursor: string | null

    // Convex permits at most one `.paginate()` per query execution, so scan
    // report runs first and transition the opaque cursor into scoring executions.
    if (cursorState.phase === 'report_runs') {
      const runsQuery = args.userId !== undefined
        ? ctx.db.query('learnMeasurementReportRuns').withIndex('by_userId', q => q.eq('userId', args.userId!))
        : ctx.db.query('learnMeasurementReportRuns').withIndex('by_creation_time')
      const runsPage = await runsQuery.paginate({
        cursor: cursorState.tableCursor,
        numItems: pageSize,
        maximumBytesRead: INVENTORY_LIMITS.maxPaginationBytesRead,
      })
      reportRunsComplete = runsPage.isDone
      nextCursor = runsPage.isDone
        ? encodeScorerReportCursor({
            version: cursorState.version,
            phase: 'scoring_executions',
            tableCursor: null,
            scopeDigest,
            asOf,
          })
        : encodeScorerReportCursor({
            version: cursorState.version,
            phase: 'report_runs',
            tableCursor: runsPage.continueCursor,
            scopeDigest,
            asOf,
          })
      for (const run of runsPage.page) {
        if (run.createdAt > asOf) {
          reportSkippedAfterAsOfCount++
          continue
        }
        const projected = await projectReportRunMetadata(run, asOf)
        projectedRuns.push(projected)
        reportStatusCounts[projected.status]++
        if (projected.settledAfterAsOf) reportPostAsOfSettlementCount++
        if (projected.hasApprovalDigest) {
          presentApprovalDigestCount++
        } else {
          missingApprovalDigestCount++
          missingApprovalDigestRunIds.push(projected.reportRunId)
        }
      }
    } else {
      const executionsQuery = args.userId !== undefined
        ? ctx.db.query('learnScoringExecutions').withIndex('by_userId', q => q.eq('userId', args.userId!))
        : ctx.db.query('learnScoringExecutions').withIndex('by_creation_time')
      const executionsPage = await executionsQuery.paginate({
        cursor: cursorState.tableCursor,
        numItems: pageSize,
        maximumBytesRead: INVENTORY_LIMITS.maxPaginationBytesRead,
      })
      scoringExecutionsComplete = executionsPage.isDone
      nextCursor = executionsPage.isDone
        ? null
        : encodeScorerReportCursor({
            version: cursorState.version,
            phase: 'scoring_executions',
            tableCursor: executionsPage.continueCursor,
            scopeDigest,
            asOf,
          })
      for (const execution of executionsPage.page) {
        if (execution.createdAt > asOf || execution.dispatchedAt > asOf) {
          scoringSkippedAfterAsOfCount++
          continue
        }
        const projected = await projectScoringExecutionMetadata(execution, asOf)
        projectedExecutions.push(projected)
        scoringOutcomeCounts[projected.outcome]++
        scoringIdentityStatusCounts[projected.observedIdentityStatus]++
        if (projected.settledAfterAsOf) scoringPostAsOfSettlementCount++
      }
    }

    const complete = reportRunsComplete && scoringExecutionsComplete
    const allPageRunsHaveApprovalDigest = missingApprovalDigestCount === 0
    const allRunsHaveApprovalDigest: boolean | 'unknown' = missingApprovalDigestCount > 0
      ? false
      : reportRunsComplete && !resumedReportRuns
        ? true
        : 'unknown'

    return {
      inventoryVersion: LEARN_MEASUREMENT_INVENTORY_VERSION,
      asOf,
      scopeDigest,
      pageCursor,
      phase: cursorState.phase,
      missingApprovalDigestCount,
      allRunsHaveApprovalDigest,
      complete,
      nextCursor,
      reportRuns: {
        scannedCount: projectedRuns.length,
        skippedAfterAsOfCount: reportSkippedAfterAsOfCount,
        postAsOfSettlementCount: reportPostAsOfSettlementCount,
        complete: reportRunsComplete,
        statusCounts: reportStatusCounts,
        missingApprovalDigestCount,
        presentApprovalDigestCount,
        missingApprovalDigestRunIds,
        allPageRunsHaveApprovalDigest,
        allRunsHaveApprovalDigest,
        runs: projectedRuns,
      },
      scoringExecutions: {
        scannedCount: projectedExecutions.length,
        skippedAfterAsOfCount: scoringSkippedAfterAsOfCount,
        postAsOfSettlementCount: scoringPostAsOfSettlementCount,
        complete: scoringExecutionsComplete,
        outcomeCounts: scoringOutcomeCounts,
        identityStatusCounts: scoringIdentityStatusCounts,
        configurations: aggregateScoringExecutionConfigs(projectedExecutions),
      },
    }
  },
})
