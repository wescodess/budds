import { z } from 'zod'
import type { Doc, Id } from '../_generated/dataModel'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '../../shared/adaptive-v2-pilot-policy'
import { deriveLearnScorerConfiguration, type LearnScorerBinding } from '../../shared/learn-v2-measurement'
import {
  LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_VERSION,
} from '../../shared/learn-v2-measurement-report'
import {
  type LEARN_MEASUREMENT_CAPABILITIES,
  LEARN_MEASUREMENT_STORAGE_VERSION,
  LEARN_V2_POST_SEAL_STORAGE_VERSION,
} from '../../shared/learn-v2-measurement-storage-manifest'
import { measurementWindowPolicyDigest, type LearnMeasurementProtocol } from './learnV2MeasurementAssignment'
import {
  approvalDigest,
  REPORT_ADAPTER_VERSION,
  REPORT_BUILD_VERSION,
  REPORT_CODE_VERSION,
  REPORT_MAX_OWNERS,
  type LearnReportApproval,
} from './learnV2MeasurementReportAccess'
import { privacyDigest } from './learnV2ResponsePrivacy'
import { SEPARATION_LIMITS } from './learnV2SeparationPolicy'
import {
  LEARN_MASTERY_IMPLEMENTATION_PINS,
  type BoundLearnScorerConfiguration,
  type LearnScorerRegistry,
} from './learnV2ScorerConfig'
import type { LearnTeachingEpoch, LearnTeachingEpochRef } from './learnV2TeachingEpochContract'

export const LEARN_MEASUREMENT_INVENTORY_VERSION = 'learn-v2.measurement-metadata-inventory.v1' as const
export const LEARN_MEASUREMENT_INVENTORY_CURSOR_VERSION = 'learn-v2.inventory-scorer-report-cursor.v1' as const
export const LEARN_MEASUREMENT_INVENTORY_TABLE_CURSOR_VERSION = 'learn-v2.inventory-table-cursor.v1' as const

export const INVENTORY_LIMITS = Object.freeze({
  defaultCandidatePageSize: 4,
  maxCandidatePageSize: 4,
  defaultFamilyPageSize: 4,
  maxFamilyPageSize: 4,
  defaultRunPageSize: 16,
  maxRunPageSize: 32,
  maxPaginationBytesRead: 4 * 1024 * 1024,
  minTransactionBytesRemaining: 2 * 1024 * 1024,
  minTransactionDocumentsRemaining: 128,
  minTransactionQueriesRemaining: 64,
  maxCandidateSourcesScanned: 32,
  maxCandidateIdentityChecks: 16,
  maxCandidateFolderAndExcerptOps: 24,
  maxCandidateExcerptsPerSnapshot: 16,
  maxCandidateExposuresScanned: 64,
  maxCandidatePilotStimulusExposuresScanned: 8,
  maxCandidateActivitiesScanned: 16,
  maxCandidateOpportunitiesScanned: 16,
  maxCandidateResponseSlotsScanned: 16,
  maxCandidateAssignmentsScanned: 16,
  maxCandidateSessionsScanned: 32,
  maxCandidateAttemptsScanned: 8,
  maxFamilyItemsScanned: 6,
  maxFamilyTeachingLineagesScanned: SEPARATION_LIMITS.lineages,
  maxFamilySeparationProofsScanned: SEPARATION_LIMITS.lineages * SEPARATION_LIMITS.checks,
})

// Disallowed field names that must never appear anywhere in payload-free
// inventory output (prompts, learner prose, answer keys, raw snapshots, PII, secrets).
export const DISALLOWED_INVENTORY_KEYS = Object.freeze([
  'prompt',
  'declaredStimulus',
  'privateScoring',
  'referenceSolution',
  'derivation',
  'payload',
  'snapshot',
  'verdict',
  'criterionResults',
  'misconceptionTags',
  'response',
  'excerpt',
  'claim',
  'rationale',
  'operation',
  'contentCoverage',
  'transferDemand',
  'difficultyPrior',
  'rubricSnapshot',
  'assessmentRubricSnapshot',
  'feedbackProjectionJson',
  'canonicalInputSnapshot',
  'privateMetadata',
  'email',
  'name',
  'avatarUrl',
  'tokenIdentifier',
  'userId',
  'owners',
  'subjectHashes',
  'accessToken',
  'refreshToken',
  'password',
  'secret',
  'apiKey',
  'privateLocator',
  'publicLocator',
  'canonicalUrl',
  'externalKey',
  'sourceUrl',
  'filename',
  'objectKey',
  'r2Key',
  'cursor',
  'randomizationSeed',
  'bootstrapSeed',
  'stimulusHash',
  'scenarioFingerprint',
  'solutionFingerprint',
  'leaseIdentityHash',
  'upstreamRequestId',
  'generationId',
  'lastError',
] as const)

const DISALLOWED_KEY_SET: ReadonlySet<string> = new Set(DISALLOWED_INVENTORY_KEYS)

const SHA256_DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u
const SAFE_SHORT_TOKEN_PATTERN = /^[A-Za-z0-9._:/-]{1,200}$/u
const SYNTHETIC_FAMILY_REASONS = new Set(['offline_contract_only', 'fixture_only', 'fixture'])

export const INVENTORY_FIELD_ALLOWLISTS = Object.freeze({
  deploymentConfiguration: Object.freeze([
    'inventoryVersion',
    'asOf',
    'deployment',
    'capabilities',
    'credentialPresence',
    'protocol',
    'scorerRegistry',
    'reportApprovalCatalogue',
    'gaps',
  ]),
  candidateReadiness: Object.freeze([
    'candidateRef',
    'inputIndex',
    'userRecordPresent',
    'entitlement',
    'tombstone',
    'acceptedT0',
    'exposureHistory',
    'catalog',
    'watermark',
    'gaps',
  ]),
  measurementFamily: Object.freeze([
    'ownerRef',
    'familyId',
    'familyKey',
    'revision',
    'recordRevision',
    'status',
    'reasonCode',
    'evidenceStatus',
    'invalidated',
    'depth',
    'coreFormCount',
    'totalFormCount',
    'equivalenceVersion',
    'equivalencePins',
    'assessmentContractVersion',
    'assessmentContractDigest',
    'validationArtifactDigest',
    'validation',
    'pilotBinding',
    'items',
    'createdAt',
    'gaps',
  ]),
  measurementItem: Object.freeze([
    'formLabel',
    'reserve',
    'status',
    'itemRevision',
    'evidenceStatus',
    'invalidated',
    'responseSpecKind',
    'responseSpecVersion',
    'generatorVersion',
    'catalogRevision',
    'hasScoringSpec',
    'scoringSpecRevision',
    'hasPublicationValidation',
    'promptDigest',
    'scoringSpecDigest',
    'supportManifestDigest',
  ]),
  reportRun: Object.freeze([
    'reportRunId',
    'ownerRef',
    'cohortVersion',
    'epoch',
    'protocolVersion',
    'baselineSha',
    'reportVersion',
    'queryVersion',
    'adapterVersion',
    'codeVersion',
    'status',
    'hasApprovalDigest',
    'approvalDigest',
    'sourceCoverage',
    'rowCount',
    'inputBytes',
    'enrollmentStartAt',
    'enrollmentEndAt',
    'cutoff',
    'createdAt',
    'reasonCode',
    'syntheticEvidence',
    'settledAfterAsOf',
  ]),
  scorerConfigurationSummary: Object.freeze([
    'configurationKey',
    'scoringKind',
    'configurationId',
    'configurationVersion',
    'configurationDigest',
    'frozenConfigurationDigest',
    'frozenConfigurationMatchesBinding',
    'bindingRequestedModel',
    'requestedModel',
    'configuredModel',
    'returnedModel',
    'observedIdentityStatus',
    'verifiedUpstream',
    'observedUpstream',
    'routingMode',
    'configuredEndpoint',
    'observedEndpoint',
    'observedRevision',
    'observedFingerprint',
    'observationSource',
    'observationVersion',
    'pins',
    'count',
    'outcomeCounts',
    'evidenceStatusCounts',
  ]),
})

export function findDisallowedInventoryKeys(value: unknown, path = ''): string[] {
  const violations: string[] = []
  const visit = (current: unknown, currentPath: string) => {
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index++) {
        visit(current[index], `${currentPath}[${index}]`)
      }
      return
    }
    if (current === null || typeof current !== 'object') return
    for (const [key, nested] of Object.entries(current as Record<string, unknown>)) {
      const nextPath = currentPath ? `${currentPath}.${key}` : key
      if (DISALLOWED_KEY_SET.has(key)) violations.push(nextPath)
      visit(nested, nextPath)
    }
  }
  visit(value, path)
  return violations
}

export function isCreatedAfterAsOf(creationTime: number, asOf: number): boolean {
  return Math.floor(creationTime) > asOf
}

export function resolveAsOfTimestamp(asOf: number | undefined, now = Date.now()): number {
  const value = asOf ?? now
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('Invalid inventory asOf timestamp')
  }
  return value
}

export function resolveBoundedPageSize(
  limit: number | undefined,
  defaultLimit: number,
  maxLimit: number,
): number {
  const value = limit ?? defaultLimit
  if (!Number.isSafeInteger(value) || value < 1 || value > maxLimit) {
    throw new RangeError(`Inventory page size must be an integer between 1 and ${maxLimit}`)
  }
  return value
}

export async function inventoryCandidateRef(tokenIdentifier: string): Promise<string> {
  return await privacyDigest(['learn-v2.measurement-inventory-candidate.v1', tokenIdentifier])
}

export async function inventoryScopeDigest(userId: string | undefined): Promise<string> {
  return await privacyDigest(['learn-v2.measurement-inventory-scope.v1', userId ?? null])
}

export async function inventoryBatchScopeDigest(userIds: readonly string[]): Promise<string> {
  return await privacyDigest(['learn-v2.measurement-inventory-batch-scope.v1', ...userIds])
}

const tableCursorSchema = z.strictObject({
  version: z.literal(LEARN_MEASUREMENT_INVENTORY_TABLE_CURSOR_VERSION),
  query: z.union([z.literal('candidate_readiness'), z.literal('measurement_families')]),
  tableCursor: z.string().nullable(),
  scopeDigest: z.string().regex(SHA256_DIGEST_PATTERN),
  asOf: z.number().int().nonnegative(),
})

export type InventoryTableCursorState = z.infer<typeof tableCursorSchema>

export function encodeInventoryTableCursor(state: InventoryTableCursorState): string {
  return JSON.stringify(tableCursorSchema.parse(state))
}

export function decodeInventoryTableCursor(
  raw: string | null | undefined,
  expected: { query: InventoryTableCursorState['query'], scopeDigest: string, asOf: number },
): InventoryTableCursorState {
  if (raw === null || raw === undefined) {
    return {
      version: LEARN_MEASUREMENT_INVENTORY_TABLE_CURSOR_VERSION,
      query: expected.query,
      tableCursor: null,
      scopeDigest: expected.scopeDigest,
      asOf: expected.asOf,
    }
  }
  let parsed: InventoryTableCursorState
  try {
    parsed = tableCursorSchema.parse(JSON.parse(raw))
  } catch {
    throw new Error('Invalid inventory continuation cursor')
  }
  if (
    parsed.query !== expected.query
    || parsed.scopeDigest !== expected.scopeDigest
    || parsed.asOf !== expected.asOf
  ) {
    throw new Error('Inventory continuation cursor does not match request scope or asOf')
  }
  return parsed
}

const scorerReportCursorSchema = z.strictObject({
  version: z.literal(LEARN_MEASUREMENT_INVENTORY_CURSOR_VERSION),
  phase: z.union([z.literal('report_runs'), z.literal('scoring_executions')]),
  tableCursor: z.string().nullable(),
  scopeDigest: z.string().regex(SHA256_DIGEST_PATTERN),
  asOf: z.number().int().nonnegative(),
})

export type ScorerReportCursorState = z.infer<typeof scorerReportCursorSchema>

export function encodeScorerReportCursor(state: ScorerReportCursorState): string {
  return JSON.stringify(scorerReportCursorSchema.parse(state))
}

export function decodeScorerReportCursor(
  raw: string | null | undefined,
  expected: { scopeDigest: string, asOf: number },
): ScorerReportCursorState {
  if (raw === null || raw === undefined) {
    return {
      version: LEARN_MEASUREMENT_INVENTORY_CURSOR_VERSION,
      phase: 'report_runs',
      tableCursor: null,
      scopeDigest: expected.scopeDigest,
      asOf: expected.asOf,
    }
  }
  let parsed: ScorerReportCursorState
  try {
    parsed = scorerReportCursorSchema.parse(JSON.parse(raw))
  } catch {
    throw new Error('Invalid inventory continuation cursor')
  }
  if (parsed.scopeDigest !== expected.scopeDigest || parsed.asOf !== expected.asOf) {
    throw new Error('Inventory continuation cursor does not match request scope or asOf')
  }
  return parsed
}

export type ProjectedScorerBinding = {
  kind: 'deterministic' | 'model'
  engineVersion: string | null
  configurationId: string | null
  configurationVersion: string | null
  configurationDigest: string | null
  requestedModel: string | null
  routingMode: 'legacy_auto' | 'strict' | null
  endpoint: string | null
  scorerVersion: string | null
  promptVersion: string | null
  responseSchemaVersion: string | null
  parserVersion: string | null
  guardVersion: string | null
  thresholdVersion: string
  thresholdPercent: number
  transitionVersion: string
}

export function projectScorerBinding(binding: LearnScorerBinding): ProjectedScorerBinding {
  if (binding.kind === 'deterministic') {
    return {
      kind: 'deterministic',
      engineVersion: binding.engineVersion,
      configurationId: null,
      configurationVersion: null,
      configurationDigest: null,
      requestedModel: null,
      routingMode: null,
      endpoint: null,
      scorerVersion: null,
      promptVersion: null,
      responseSchemaVersion: null,
      parserVersion: null,
      guardVersion: null,
      thresholdVersion: binding.thresholdVersion,
      thresholdPercent: binding.thresholdPercent,
      transitionVersion: binding.transitionVersion,
    }
  }
  return {
    kind: 'model',
    engineVersion: null,
    configurationId: binding.configurationId,
    configurationVersion: binding.configurationVersion,
    configurationDigest: binding.configurationDigest,
    requestedModel: binding.requestedModel,
    routingMode: binding.routingMode,
    endpoint: binding.endpoint,
    scorerVersion: binding.scorerVersion,
    promptVersion: binding.promptVersion,
    responseSchemaVersion: binding.responseSchemaVersion,
    parserVersion: binding.parserVersion,
    guardVersion: binding.guardVersion,
    thresholdVersion: binding.thresholdVersion,
    thresholdPercent: binding.thresholdPercent,
    transitionVersion: binding.transitionVersion,
  }
}

export type ProjectedFrozenProtocol = {
  status: 'configured' | 'unconfigured'
  version: string | null
  epoch: string | null
  baselineSha: string | null
  cohortVersion: string | null
  schedulingPolicyVersion: string | null
  enrollmentStartAt: number | null
  enrollmentEndAt: number | null
  flows: Array<'v2_today' | 'v2_canvas'>
  anchorKind: 'enrollment' | 'sealed_cold' | null
  coldWindowMs: number | null
  windowHorizons: Array<7 | 30>
  windowPolicyDigest: string | null
  scoringBinding: ProjectedScorerBinding | null
}

export async function projectFrozenProtocol(
  protocol: LearnMeasurementProtocol | null,
): Promise<ProjectedFrozenProtocol> {
  if (!protocol) {
    return {
      status: 'unconfigured',
      version: null,
      epoch: null,
      baselineSha: null,
      cohortVersion: null,
      schedulingPolicyVersion: null,
      enrollmentStartAt: null,
      enrollmentEndAt: null,
      flows: [],
      anchorKind: null,
      coldWindowMs: null,
      windowHorizons: [],
      windowPolicyDigest: null,
      scoringBinding: null,
    }
  }
  return {
    status: 'configured',
    version: protocol.version,
    epoch: protocol.epoch,
    baselineSha: protocol.baselineSha,
    cohortVersion: protocol.cohortVersion,
    schedulingPolicyVersion: protocol.schedulingPolicyVersion,
    enrollmentStartAt: protocol.enrollmentStartAt,
    enrollmentEndAt: protocol.enrollmentEndAt,
    flows: [...protocol.flows],
    anchorKind: protocol.anchorKind,
    coldWindowMs: protocol.coldWindowMs,
    windowHorizons: protocol.windows.map(window => window.horizonDays),
    windowPolicyDigest: await measurementWindowPolicyDigest(protocol),
    scoringBinding: projectScorerBinding(protocol.scoringBinding),
  }
}

export type ProjectedReportApprovalEntry = {
  approvalDigest: string
  viewerPrincipalDigest: string
  principalBindingVersion: string
  grantVersion: string
  cohortVersion: string
  epoch: string
  protocolVersion: string
  baselineSha: string
  frozenAt: number
  ownerCount: number
  rosterDigest: string
  replacementPolicyKind: LearnReportApproval['replacementPolicy']['kind']
  evidenceClass: 'live' | 'synthetic' | 'unknown'
}

export async function projectReportApprovalEntry(
  approval: LearnReportApproval,
): Promise<ProjectedReportApprovalEntry> {
  return {
    approvalDigest: await approvalDigest(approval),
    viewerPrincipalDigest: await inventoryCandidateRef(approval.tokenIdentifier),
    principalBindingVersion: approval.principalBindingVersion,
    grantVersion: approval.grantVersion,
    cohortVersion: approval.cohortVersion,
    epoch: approval.epoch,
    protocolVersion: approval.protocolVersion,
    baselineSha: approval.baselineSha,
    frozenAt: approval.frozenAt,
    ownerCount: approval.owners.length,
    rosterDigest: await privacyDigest([...approval.owners].sort()),
    replacementPolicyKind: approval.replacementPolicy.kind,
    evidenceClass: approval.evidenceClass ?? 'unknown',
  }
}

function safeNonSecretModelName(value: string | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed || !SAFE_SHORT_TOKEN_PATTERN.test(trimmed)) return null
  return trimmed
}

export type DeploymentConfigurationInput = {
  asOf: number
  measurementCapabilities: typeof LEARN_MEASUREMENT_CAPABILITIES
  hasApprovedTeachingEpochs: boolean
  approvedTeachingEpochs: readonly LearnTeachingEpoch[]
  priorApprovedTeachingEpochRefs: readonly LearnTeachingEpochRef[]
  teachingAdmissionControls: Readonly<{
    phaseDAdmission?: boolean
    phaseDCanvasAdmission?: boolean
  }>
  protocol: LearnMeasurementProtocol | null
  scorerRegistry: LearnScorerRegistry
  savedScorer: BoundLearnScorerConfiguration | null
  reportApprovals: readonly LearnReportApproval[]
  env: Readonly<Record<string, string | undefined>>
}

export async function projectDeploymentConfiguration(input: DeploymentConfigurationInput) {
  const protocol = await projectFrozenProtocol(input.protocol)
  const approvals = await Promise.all(input.reportApprovals.map(projectReportApprovalEntry))
  const openrouterApiKeyPresent = Boolean(input.env.OPENROUTER_API_KEY?.trim())
  const cloudflareAccountIdPresent = Boolean(input.env.CF_ACCOUNT_ID?.trim())
  const cloudflareAiGatewayIdPresent = Boolean(input.env.CLOUDFLARE_AI_GATEWAY_ID?.trim())
  const measurementDeliveryProviderReady = openrouterApiKeyPresent
    && cloudflareAccountIdPresent
    && cloudflareAiGatewayIdPresent
  const cursorSigningSecretPresent = Boolean(
    input.env.NUXT_BETTER_AUTH_SECRET?.trim() || input.env.BETTER_AUTH_SECRET?.trim(),
  )

  const scorerAliases = input.scorerRegistry.identityPolicy.verifiedModelAliases.map(alias => ({
    configurationDigest: alias.configurationDigest,
    requestedModel: alias.requestedModel,
    returnedModel: alias.returnedModel,
  }))
  const scorerStatus: 'configured' | 'unconfigured' = input.scorerRegistry.epoch === 'learn-v2.unconfigured.v1'
    && scorerAliases.length === 0
    && input.savedScorer === null
    ? 'unconfigured'
    : 'configured'
  const reportCatalogueStatus: 'configured' | 'unconfigured' = approvals.length > 0
    ? 'configured'
    : 'unconfigured'

  const gaps: string[] = ['deployment_ids_unknown', 'release_shas_unknown', 'settings_revision_unknown']
  if (protocol.status === 'unconfigured') gaps.push('protocol_unconfigured')
  if (scorerStatus === 'unconfigured') gaps.push('scorer_registry_unconfigured')
  if (reportCatalogueStatus === 'unconfigured') gaps.push('report_approval_catalogue_unconfigured')
  if (!measurementDeliveryProviderReady) gaps.push('measurement_delivery_credentials_missing')
  if (!cursorSigningSecretPresent) gaps.push('cursor_signing_secret_missing')
  gaps.sort()

  return {
    inventoryVersion: LEARN_MEASUREMENT_INVENTORY_VERSION,
    asOf: input.asOf,
    deployment: {
      frontendDeploymentId: 'unknown' as const,
      backendDeploymentId: 'unknown' as const,
      frontendReleaseSha: 'unknown' as const,
      backendReleaseSha: 'unknown' as const,
      settingsRevision: 'unknown' as const,
      storageVersion: LEARN_MEASUREMENT_STORAGE_VERSION,
      postSealStorageVersion: LEARN_V2_POST_SEAL_STORAGE_VERSION,
      reportVersions: {
        reportVersion: LEARN_V2_MEASUREMENT_REPORT_VERSION,
        sourceVersion: LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION,
        queryVersion: LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
        adapterVersion: REPORT_ADAPTER_VERSION,
        buildVersion: REPORT_BUILD_VERSION,
        codeVersion: REPORT_CODE_VERSION,
      },
    },
    capabilities: {
      measurement: {
        enrollment: Boolean(input.measurementCapabilities.enrollment),
        delivery: Boolean(input.measurementCapabilities.delivery),
        responses: Boolean(input.measurementCapabilities.responses),
        scoring: Boolean(input.measurementCapabilities.scoring),
        reports: Boolean(input.measurementCapabilities.reports),
        todayCanvasChecks: Boolean(input.measurementCapabilities.todayCanvasChecks),
      },
      teachingEpochs: {
        hasApprovedTeachingEpochs: Boolean(input.hasApprovedTeachingEpochs),
        approvedTeachingEpochCount: input.approvedTeachingEpochs.length,
        priorApprovedTeachingEpochRefCount: input.priorApprovedTeachingEpochRefs.length,
        approvedEpochs: input.approvedTeachingEpochs.map(epoch => ({
          epochId: epoch.epochId,
          digest: epoch.digest,
        })),
        admissionControls: {
          phaseDAdmission: Boolean(input.teachingAdmissionControls.phaseDAdmission),
          phaseDCanvasAdmission: Boolean(input.teachingAdmissionControls.phaseDCanvasAdmission),
        },
      },
      runtimeFlags: {
        learnV2Enabled: input.env.LEARN_V2_ENABLED === 'true',
        learnV2CalendarEnabled: input.env.LEARN_V2_CALENDAR_ENABLED === 'true',
        learnV2BlueprintProviderEnabled: input.env.LEARN_V2_BLUEPRINT_PROVIDER_ENABLED === 'true',
        learnV2SessionContentProviderEnabled: input.env.LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED === 'true',
        learnV2TavilySearchEnabled: input.env.LEARN_V2_TAVILY_SEARCH_ENABLED === 'true',
        adaptiveRoutingExperimentEnabled: input.env.ADAPTIVE_ROUTING_EXPERIMENT_ENABLED === 'true',
        e2eModeEnabled: input.env.BUDDS_E2E_MODE === 'true',
        adaptivePilotManifestEnvConfigured: Boolean(input.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST?.trim()),
        adaptivePilotManifest: {
          version: ADAPTIVE_V2_PILOT_MANIFEST.version,
          pilotApproved: ADAPTIVE_V2_PILOT_MANIFEST.pilotApproved,
          gaApproved: ADAPTIVE_V2_PILOT_MANIFEST.gaApproved,
          cohortSubjectHashCount: ADAPTIVE_V2_PILOT_MANIFEST.cohort.subjectHashes.length,
          modelPolicyCount: ADAPTIVE_V2_PILOT_MANIFEST.modelPolicies.length,
          rollbackEnabled: ADAPTIVE_V2_PILOT_MANIFEST.rollback.enabled,
        },
      },
    },
    credentialPresence: {
      openrouterApiKeyPresent,
      cloudflareAccountIdPresent,
      cloudflareAiGatewayIdPresent,
      measurementDeliveryProviderReady,
      cursorSigningSecretPresent,
    },
    protocol,
    scorerRegistry: {
      status: scorerStatus,
      epoch: input.scorerRegistry.epoch,
      identityPolicyVersion: input.scorerRegistry.identityPolicy.version,
      verifiedModelAliasCount: scorerAliases.length,
      verifiedModelAliases: scorerAliases,
      savedBinding: input.savedScorer ? projectScorerBinding(input.savedScorer.binding) : null,
      implementationPins: {
        payloadBuilder: LEARN_MASTERY_IMPLEMENTATION_PINS.payloadBuilder,
        requestBuilder: LEARN_MASTERY_IMPLEMENTATION_PINS.requestBuilder,
        parser: LEARN_MASTERY_IMPLEMENTATION_PINS.parser,
        currentParser: LEARN_MASTERY_IMPLEMENTATION_PINS.currentParser,
        arithmeticAndTransition: LEARN_MASTERY_IMPLEMENTATION_PINS.arithmeticAndTransition,
        executionGuard: LEARN_MASTERY_IMPLEMENTATION_PINS.executionGuard,
        gatewayResponseReader: LEARN_MASTERY_IMPLEMENTATION_PINS.gatewayResponseReader,
        gatewaySerializer: LEARN_MASTERY_IMPLEMENTATION_PINS.gatewaySerializer,
        gatewayProvenance: LEARN_MASTERY_IMPLEMENTATION_PINS.gatewayProvenance,
        gatewayTransport: LEARN_MASTERY_IMPLEMENTATION_PINS.gatewayTransport,
        gatewayErrorPolicy: LEARN_MASTERY_IMPLEMENTATION_PINS.gatewayErrorPolicy,
      },
      configuredBaselineModels: {
        masteryModel: safeNonSecretModelName(input.env.LEARN_V2_MASTERY_MODEL),
        calibrationModel: safeNonSecretModelName(input.env.LEARN_V2_CALIBRATION_MODEL),
        blueprintModel: safeNonSecretModelName(input.env.LEARN_V2_BLUEPRINT_MODEL),
        sessionContentModel: safeNonSecretModelName(input.env.LEARN_V2_SESSION_CONTENT_MODEL),
        sessionContentVerifierModel: safeNonSecretModelName(input.env.LEARN_V2_SESSION_CONTENT_VERIFIER_MODEL),
      },
    },
    reportApprovalCatalogue: {
      status: reportCatalogueStatus,
      approvalCount: approvals.length,
      maxOwnersPerApproval: REPORT_MAX_OWNERS,
      entries: approvals,
    },
    gaps,
  }
}

export type CandidateEntitlementProjection = {
  learnV2Status: 'enabled' | 'disabled' | 'unconfigured' | 'unknown'
  learnV2Enabled: boolean | null
  learnV2UpdatedAt: number | null
  adaptiveExperienceStatus: 'enabled' | 'disabled' | 'unconfigured' | 'unknown'
  adaptiveExperienceEnabled: boolean | null
  adaptiveExperienceUpdatedAt: number | null
  teachingMembershipArm: 'baseline' | 'treatment' | 'none' | 'unknown'
  teachingMembershipEpochId: string | null
}

export function projectCandidateEntitlement(
  user: Doc<'users'> | null,
  asOf: number,
): CandidateEntitlementProjection {
  if (!user || isCreatedAfterAsOf(user._creationTime, asOf)) {
    return {
      learnV2Status: 'unknown',
      learnV2Enabled: null,
      learnV2UpdatedAt: null,
      adaptiveExperienceStatus: 'unknown',
      adaptiveExperienceEnabled: null,
      adaptiveExperienceUpdatedAt: null,
      teachingMembershipArm: 'unknown',
      teachingMembershipEpochId: null,
    }
  }
  const learnV2Raw = user.learnV2Entitlement
  const learnV2AfterAsOf = learnV2Raw !== undefined && learnV2Raw.updatedAt > asOf
  const learnV2 = learnV2Raw !== undefined && !learnV2AfterAsOf ? learnV2Raw : undefined

  const adaptiveRaw = user.learnAdaptiveExperienceEntitlement
  const adaptiveAfterAsOf = adaptiveRaw !== undefined && adaptiveRaw.updatedAt > asOf
  const adaptive = adaptiveRaw !== undefined && !adaptiveAfterAsOf ? adaptiveRaw : undefined

  const membershipRaw = user.learnTeachingMembership
  const membershipAfterAsOf = membershipRaw !== undefined && membershipRaw.boundAt > asOf
  const membership = membershipRaw !== undefined && !membershipAfterAsOf ? membershipRaw : undefined

  return {
    learnV2Status: learnV2AfterAsOf
      ? 'unknown'
      : learnV2 === undefined
        ? 'unconfigured'
        : learnV2.enabled
          ? 'enabled'
          : 'disabled',
    learnV2Enabled: learnV2 ? learnV2.enabled : null,
    learnV2UpdatedAt: learnV2 ? learnV2.updatedAt : null,
    adaptiveExperienceStatus: adaptiveAfterAsOf
      ? 'unknown'
      : adaptive === undefined
        ? 'unconfigured'
        : adaptive.enabled
          ? 'enabled'
          : 'disabled',
    adaptiveExperienceEnabled: adaptive ? adaptive.enabled : null,
    adaptiveExperienceUpdatedAt: adaptive ? adaptive.updatedAt : null,
    teachingMembershipArm: membershipAfterAsOf ? 'unknown' : membership ? membership.arm : 'none',
    teachingMembershipEpochId: membership ? membership.epochId : null,
  }
}

export type CandidateCatalogProjection = {
  present: boolean
  integrity: 'valid' | 'missing' | 'duplicate'
  measurementCapabilityStatus: 'enabled' | 'disabled' | 'unconfigured' | 'unknown'
  measurementCapabilityEnabled: boolean | null
  catalogRevision: number | null
  instrumentationEpoch: string | null
  historyCompleteness: 'prospective_complete' | 'unknown'
  historyBasisVersion: string | null
  historyCoverageWatermark: string | null
  createdAt: number | null
}

export function projectCandidateCatalog(
  catalogs: readonly Doc<'learnAssessmentCatalogs'>[],
  asOf: number,
): CandidateCatalogProjection {
  const observed = catalogs.filter(row => row.createdAt <= asOf)
  if (observed.length === 0) {
    return {
      present: false,
      integrity: 'missing',
      measurementCapabilityStatus: 'unknown',
      measurementCapabilityEnabled: null,
      catalogRevision: null,
      instrumentationEpoch: null,
      historyCompleteness: 'unknown',
      historyBasisVersion: null,
      historyCoverageWatermark: null,
      createdAt: null,
    }
  }
  if (observed.length > 1) {
    return {
      present: true,
      integrity: 'duplicate',
      measurementCapabilityStatus: 'unknown',
      measurementCapabilityEnabled: null,
      catalogRevision: null,
      instrumentationEpoch: null,
      historyCompleteness: 'unknown',
      historyBasisVersion: null,
      historyCoverageWatermark: null,
      createdAt: null,
    }
  }
  const catalog = observed[0]!
  const capability = catalog.measurementCapability
  return {
    present: true,
    integrity: 'valid',
    measurementCapabilityStatus: capability === undefined
      ? 'unconfigured'
      : capability.enabled
        ? 'enabled'
        : 'disabled',
    measurementCapabilityEnabled: capability ? capability.enabled : null,
    catalogRevision: catalog.catalogRevision,
    instrumentationEpoch: catalog.instrumentationEpoch.trim() || null,
    historyCompleteness: catalog.historyCompleteness,
    historyBasisVersion: catalog.historyBasisVersion.trim() || null,
    historyCoverageWatermark: catalog.historyCoverageWatermark.trim() || null,
    createdAt: catalog.createdAt,
  }
}

export type CandidateWatermarkProjection = {
  present: boolean
  integrity: 'valid' | 'missing' | 'duplicate'
  sequence: number | null
  historyCoverage: 'complete' | 'unknown'
  dueWorkThrough: number | null
  reportRevoked: boolean | 'unknown'
  updatedAt: number | null
}

export function projectCandidateWatermark(
  watermarks: readonly Doc<'learnMeasurementSourceWatermarks'>[],
  asOf: number,
): CandidateWatermarkProjection {
  const observed = watermarks.filter(row => row.createdAt <= asOf)
  if (observed.length === 0) {
    return {
      present: false,
      integrity: 'missing',
      sequence: null,
      historyCoverage: 'unknown',
      dueWorkThrough: null,
      reportRevoked: 'unknown',
      updatedAt: null,
    }
  }
  if (observed.length > 1) {
    return {
      present: true,
      integrity: 'duplicate',
      sequence: null,
      historyCoverage: 'unknown',
      dueWorkThrough: null,
      reportRevoked: 'unknown',
      updatedAt: null,
    }
  }
  const watermark = observed[0]!
  const reportRevoked: boolean | 'unknown' = watermark.reportRevokedAt === undefined
    ? false
    : watermark.reportRevokedAt <= asOf
      ? true
      : 'unknown'
  if (watermark.updatedAt > asOf) {
    return {
      present: true,
      integrity: 'valid',
      sequence: null,
      historyCoverage: 'unknown',
      dueWorkThrough: null,
      reportRevoked,
      updatedAt: null,
    }
  }
  return {
    present: true,
    integrity: 'valid',
    sequence: watermark.sequence,
    historyCoverage: watermark.historyCoverage,
    dueWorkThrough: watermark.dueWorkThrough,
    reportRevoked,
    updatedAt: watermark.updatedAt,
  }
}

export type ExposureHistoryClassification = 'prospective_clean' | 'legacy_or_exposed' | 'unknown'

export type CandidateExposureHistoryProjection = {
  classification: ExposureHistoryClassification
  reasonCodes: string[]
  exposureCount: number
  pilotStimulusExposureCount: number
  activityCount: number
  opportunityCount: number
  responseSlotCount: number
  assignmentCount: number
  sessionCount: number
  attemptCount: number
  scansTruncated: boolean
}

export function classifyCandidateExposureHistory(input: {
  catalog: CandidateCatalogProjection
  exposures: readonly Pick<Doc<'learnAssessmentExposures'>, 'createdAt' | 'serverTime' | 'status'>[]
  exposuresTruncated: boolean
  pilotStimulusExposures: readonly Pick<Doc<'learnPilotStimulusExposures'>, '_creationTime'>[]
  pilotStimulusExposuresTruncated: boolean
  activities: readonly Pick<Doc<'learningThreadActivities'>, 'createdAt' | 'status' | 'submittedResponse' | 'masteryAttemptId'>[]
  activitiesTruncated: boolean
  opportunities: readonly Pick<Doc<'learnAssessmentOpportunities'>, 'createdAt'>[]
  opportunitiesTruncated: boolean
  responseSlots: readonly Pick<Doc<'learnResponseSlots'>, 'createdAt'>[]
  responseSlotsTruncated: boolean
  assignments: readonly Pick<Doc<'learnMeasurementAssignments'>, 'createdAt'>[]
  assignmentsTruncated: boolean
  sessions: readonly Pick<Doc<'studySessions'>, '_creationTime' | 'status' | 'startedSessionContentId'>[]
  sessionsTruncated: boolean
  attempts: readonly Pick<Doc<'masteryAttempts'>, 'attemptedAt'>[]
  attemptsTruncated: boolean
  asOf: number
}): CandidateExposureHistoryProjection {
  const observedExposures = input.exposures.filter(
    row => row.createdAt <= input.asOf && row.serverTime <= input.asOf,
  )
  const observedPilotStimulusExposures = input.pilotStimulusExposures.filter(
    row => !isCreatedAfterAsOf(row._creationTime, input.asOf),
  )
  const observedActivities = input.activities.filter(row => row.createdAt <= input.asOf)
  const observedOpportunities = input.opportunities.filter(row => row.createdAt <= input.asOf)
  const observedResponseSlots = input.responseSlots.filter(row => row.createdAt <= input.asOf)
  const observedAssignments = input.assignments.filter(row => row.createdAt <= input.asOf)
  const observedSessions = input.sessions.filter(row => !isCreatedAfterAsOf(row._creationTime, input.asOf))
  const observedAttempts = input.attempts.filter(row => row.attemptedAt <= input.asOf)
  const scansTruncated = input.exposuresTruncated
    || input.pilotStimulusExposuresTruncated
    || input.activitiesTruncated
    || input.opportunitiesTruncated
    || input.responseSlotsTruncated
    || input.assignmentsTruncated
    || input.sessionsTruncated
    || input.attemptsTruncated

  // Confirmed prior exposure witnesses are monotonic and classify the candidate as
  // legacy_or_exposed even if catalog metadata is missing or another scan truncated.
  const priorExposureReasons: string[] = []
  if (observedPilotStimulusExposures.length > 0) {
    priorExposureReasons.push('prior_pilot_stimulus_exposure')
  }
  if (observedExposures.some(row => row.status !== 'requested_denied' && row.status !== 'unknown' && row.status !== 'possible')) {
    priorExposureReasons.push('prior_assessment_exposure')
  }
  if (input.catalog.present && input.catalog.integrity === 'valid' && input.catalog.createdAt !== null) {
    const catalogCreatedAt = input.catalog.createdAt
    if (observedSessions.some(row => Math.floor(row._creationTime) < catalogCreatedAt)) {
      priorExposureReasons.push('pre_catalog_session_history')
    }
    if (observedActivities.some(row => row.createdAt < catalogCreatedAt)) {
      priorExposureReasons.push('pre_catalog_canvas_activity')
    }
  }
  if (observedActivities.some(
    row => row.status !== 'eligible' || row.submittedResponse !== undefined || row.masteryAttemptId !== undefined,
  )) {
    priorExposureReasons.push('prior_canvas_activity')
  }
  if (observedOpportunities.length > 0) {
    priorExposureReasons.push('prior_assessment_opportunity')
  }
  if (observedResponseSlots.length > 0) {
    priorExposureReasons.push('prior_response_slot')
  }
  if (observedAssignments.length > 0) {
    priorExposureReasons.push('prior_measurement_assignment')
  }
  if (observedSessions.some(
    row => row.startedSessionContentId !== undefined || ['in_progress', 'completed', 'missed'].includes(row.status),
  )) {
    priorExposureReasons.push('prior_session_activity')
  }
  if (observedAttempts.length > 0) {
    priorExposureReasons.push('prior_mastery_attempt')
  }

  const baseCounts = {
    exposureCount: observedExposures.length,
    pilotStimulusExposureCount: observedPilotStimulusExposures.length,
    activityCount: observedActivities.length,
    opportunityCount: observedOpportunities.length,
    responseSlotCount: observedResponseSlots.length,
    assignmentCount: observedAssignments.length,
    sessionCount: observedSessions.length,
    attemptCount: observedAttempts.length,
    scansTruncated,
  }

  if (priorExposureReasons.length > 0) {
    return {
      classification: 'legacy_or_exposed',
      reasonCodes: priorExposureReasons.sort(),
      ...baseCounts,
    }
  }

  const reasons: string[] = []
  if (!input.catalog.present || input.catalog.integrity !== 'valid') {
    reasons.push(input.catalog.integrity === 'duplicate' ? 'catalog_duplicate' : 'catalog_missing')
  } else {
    if (input.catalog.historyCompleteness !== 'prospective_complete') reasons.push('catalog_history_incomplete')
    if (!input.catalog.instrumentationEpoch) reasons.push('missing_instrumentation_epoch')
    if (!input.catalog.historyBasisVersion) reasons.push('missing_history_basis_version')
    if (!input.catalog.historyCoverageWatermark) reasons.push('missing_history_coverage_watermark')
  }

  if (input.exposuresTruncated) reasons.push('exposure_scan_truncated')
  if (input.pilotStimulusExposuresTruncated) reasons.push('pilot_stimulus_exposure_scan_truncated')
  if (input.activitiesTruncated) reasons.push('activity_scan_truncated')
  if (input.opportunitiesTruncated) reasons.push('opportunity_scan_truncated')
  if (input.responseSlotsTruncated) reasons.push('response_slot_scan_truncated')
  if (input.assignmentsTruncated) reasons.push('assignment_scan_truncated')
  if (input.sessionsTruncated) reasons.push('session_scan_truncated')
  if (input.attemptsTruncated) reasons.push('attempt_scan_truncated')
  if (observedExposures.some(row => row.status === 'unknown' || row.status === 'possible')) {
    reasons.push('uncertain_exposure_status')
  }

  if (reasons.length > 0) {
    return {
      classification: 'unknown',
      reasonCodes: reasons.sort(),
      ...baseCounts,
    }
  }

  return {
    classification: 'prospective_clean',
    reasonCodes: [],
    ...baseCounts,
  }
}

export type ProjectedMeasurementItem = {
  formLabel: string
  reserve: boolean
  status: Doc<'learnMeasurementItems'>['status']
  itemRevision: number
  evidenceStatus: Doc<'learnMeasurementItems'>['evidenceStatus']
  invalidated: boolean
  responseSpecKind: Doc<'learnMeasurementItems'>['responseSpec']['kind']
  responseSpecVersion: string
  generatorVersion: string
  catalogRevision: number
  hasScoringSpec: boolean
  scoringSpecRevision: number
  hasPublicationValidation: boolean
  promptDigest: string
  scoringSpecDigest: string
  supportManifestDigest: string
}

export function projectMeasurementItemMetadata(
  item: Doc<'learnMeasurementItems'>,
  asOf: number,
): ProjectedMeasurementItem {
  // Explicit allowlist: prompt, declaredStimulus, privateScoring, referenceSolution,
  // and derivation are intentionally never read or emitted.
  return {
    formLabel: item.formLabel,
    reserve: item.reserve,
    status: item.status,
    itemRevision: item.revision,
    evidenceStatus: item.evidenceStatus,
    invalidated: item.invalidatedAt !== undefined && item.invalidatedAt <= asOf,
    responseSpecKind: item.responseSpec.kind,
    responseSpecVersion: item.responseSpec.version,
    generatorVersion: item.generatorVersion,
    catalogRevision: item.catalogRevision,
    hasScoringSpec: item.scoringSpecId !== undefined,
    scoringSpecRevision: item.scoringSpecRevision,
    hasPublicationValidation: item.publicationValidationId !== undefined,
    promptDigest: item.promptDigest,
    scoringSpecDigest: item.scoringSpecDigest,
    supportManifestDigest: item.supportManifestDigest,
  }
}

export type ProjectedMeasurementFamily = {
  ownerRef: string
  familyId: Id<'learnMeasurementFamilies'>
  familyKey: string
  revision: number
  recordRevision: number
  status: Doc<'learnMeasurementFamilies'>['status']
  reasonCode: string
  evidenceStatus: Doc<'learnMeasurementFamilies'>['evidenceStatus']
  invalidated: boolean
  depth: Doc<'learnMeasurementFamilies'>['depth']
  coreFormCount: 2 | 3
  totalFormCount: number
  equivalenceVersion: string
  equivalencePins: {
    responseModality: string
    scoreScale: 'percent_0_100'
    criteriaDigest: string
    thresholdVersion: string
  }
  assessmentContractVersion: string
  assessmentContractDigest: string
  validationArtifactDigest: string
  validation: {
    present: boolean
    decision: 'pass' | 'reject' | 'unknown'
    check: Doc<'learnMeasurementValidations'>['check'] | null
    reasonCode: string | null
    validatorVersion: string | null
    promptVersion: string | null
    evidenceStatus: Doc<'learnMeasurementValidations'>['evidenceStatus'] | 'unknown'
    invalidated: boolean
    pinsMatch: boolean
    hasCoverageWatermark: boolean
  }
  pilotBinding: {
    isPilotBound: boolean
    pilotSpaceId: Id<'learningVoids'> | null
    pilotScoped: boolean
    pilotReserve: boolean
    markerPresent: boolean
    provisionedOnly: boolean
    retiring: boolean
    evidenceWithdrawn: boolean
    activeTeachingLineageCount: number
    requiredSeparationPairCount: number
    activeSeparationProofCount: number
    separationCoverage: 'complete' | 'partial' | 'none' | 'not_applicable' | 'unknown'
  }
  items: {
    scannedCount: number
    publishedCount: number
    publishedCoreCount: number
    publishedReserveCount: number
    statusCounts: {
      candidate: number
      quarantined: number
      published: number
      retired: number
    }
    publishedFormLabels: string[]
    coreFormLabels: string[]
    forms: ProjectedMeasurementItem[]
    itemScanTruncated: boolean
  }
  createdAt: number
  gaps: string[]
}

export async function projectMeasurementFamilyMetadata(input: {
  family: Doc<'learnMeasurementFamilies'>
  items: readonly Doc<'learnMeasurementItems'>[]
  itemScanTruncated: boolean
  validation: Doc<'learnMeasurementValidations'> | null
  pilotMarker: Doc<'learnPilotFolderTombstones'> | null
  activeSeparationProofs: readonly Doc<'learnSeparationProofs'>[]
  separationScanTruncated: boolean
  withdrawnSeparationProofs: readonly Doc<'learnSeparationProofs'>[]
  withdrawnSeparationScanTruncated: boolean
  teachingLineages: readonly Doc<'learnArtifactLineages'>[]
  teachingLineageScanTruncated: boolean
  asOf: number
}): Promise<ProjectedMeasurementFamily> {
  const { family, asOf } = input
  const observedItems = input.items
    .filter(item => item.createdAt <= asOf)
    .sort((left, right) => left.formLabel.localeCompare(right.formLabel))
  const forms = observedItems.map(item => projectMeasurementItemMetadata(item, asOf))

  const statusCounts = { candidate: 0, quarantined: 0, published: 0, retired: 0 }
  const publishedFormLabels: string[] = []
  const coreFormLabels: string[] = []
  let publishedCoreCount = 0
  let publishedReserveCount = 0
  let hasUnavailablePublishedItem = false

  for (const form of forms) {
    statusCounts[form.status]++
    if (form.status === 'published') {
      publishedFormLabels.push(form.formLabel)
      const usable = form.evidenceStatus === 'available' && !form.invalidated
      if (!usable) {
        hasUnavailablePublishedItem = true
      } else if (form.reserve) {
        publishedReserveCount++
      } else {
        publishedCoreCount++
        coreFormLabels.push(form.formLabel)
      }
    }
  }

  const familyValidation = input.validation && input.validation.createdAt <= asOf ? input.validation : null
  const validationInvalidated = familyValidation !== null
    && familyValidation.invalidatedAt !== undefined
    && familyValidation.invalidatedAt <= asOf
  const validationPinsMatch = familyValidation !== null
    && familyValidation.subject.kind === 'family'
    && familyValidation.subject.familyId === family._id
    && familyValidation.check === 'comparable_forms'
    && familyValidation.subjectRevision === family.revision
    && familyValidation.harnessArtifactDigest === family.validationArtifactDigest
  const validationHasCoverageWatermark = familyValidation !== null
    && familyValidation.coverageWatermark.trim().length > 0
  const familyInvalidated = family.invalidatedAt !== undefined && family.invalidatedAt <= asOf
  const isPilotBound = family.pilotSpaceId !== undefined

  const activeTeachingLineages = isPilotBound
    ? input.teachingLineages.filter(lineage =>
        lineage.createdAt <= asOf
        && lineage.pilotSpaceId === family.pilotSpaceId
        && lineage.nextId === undefined
        && lineage.evidenceStatus === 'available'
        && (lineage.invalidatedAt === undefined || lineage.invalidatedAt > asOf),
      )
    : []
  const activeTeachingLineageIds = new Set(activeTeachingLineages.map(lineage => lineage._id))
  const observedItemById = new Map(observedItems.map(item => [item._id, item]))
  const coveredPairKeys = new Set<string>()

  const pilotMarker = isPilotBound ? input.pilotMarker : null
  const markerEvidenceWithdrawn = pilotMarker?.evidenceWithdrawnAt !== undefined
    && pilotMarker.evidenceWithdrawnAt <= asOf
  const proofEvidenceWithdrawn = isPilotBound
    && input.withdrawnSeparationProofs.some(
      proof => proof.withdrawnAt !== undefined && proof.withdrawnAt <= asOf,
    )
  const pilotEvidenceWithdrawn = markerEvidenceWithdrawn || proofEvidenceWithdrawn

  let separationCoverage: ProjectedMeasurementFamily['pilotBinding']['separationCoverage'] = 'not_applicable'
  const requiredSeparationPairCount = isPilotBound
    ? activeTeachingLineages.length * observedItems.length
    : 0
  if (isPilotBound) {
    // Both currently unwithdrawn proofs and proofs withdrawn strictly after asOf were active at asOf.
    const candidateProofs = [
      ...input.activeSeparationProofs,
      ...input.withdrawnSeparationProofs,
    ]
    for (const proof of candidateProofs) {
      if (proof.createdAt > asOf) continue
      if (proof.withdrawnAt !== undefined && proof.withdrawnAt <= asOf) continue
      if (proof.pilotSpaceId !== family.pilotSpaceId) continue
      if (proof.decision !== 'pass' || proof.coverage !== 'complete') continue
      if (proof.check.familyId !== family._id || proof.check.familyRevision !== family.revision) continue
      const observedItem = observedItemById.get(proof.check.itemId)
      if (!observedItem || proof.check.itemRevision !== observedItem.revision) continue
      if (!activeTeachingLineageIds.has(proof.teaching.lineageId)) continue
      coveredPairKeys.add(`${proof.teaching.lineageId}:${observedItem._id}`)
    }

    const anyScanTruncated = input.separationScanTruncated
      || input.withdrawnSeparationScanTruncated
      || input.teachingLineageScanTruncated
      || input.itemScanTruncated
    if (anyScanTruncated) {
      separationCoverage = 'unknown'
    } else if (requiredSeparationPairCount === 0 || coveredPairKeys.size === 0) {
      separationCoverage = 'none'
    } else if (coveredPairKeys.size >= requiredSeparationPairCount) {
      separationCoverage = 'complete'
    } else {
      separationCoverage = 'partial'
    }
  }

  const gaps: string[] = []
  if (family.evidenceStatus !== 'available' || familyInvalidated) gaps.push('family_evidence_unavailable')
  if (!familyValidation) gaps.push('missing_family_validation')
  else {
    if (familyValidation.decision !== 'pass' || validationInvalidated || familyValidation.evidenceStatus !== 'available') {
      gaps.push('family_validation_not_passed')
    }
    if (!validationPinsMatch) {
      gaps.push('family_validation_pins_mismatch')
    }
    if (!validationHasCoverageWatermark) {
      gaps.push('family_validation_missing_coverage_watermark')
    }
    if (familyValidation.reasonCode !== 'validated_inventory') {
      gaps.push('family_validation_non_validated_reason')
    }
  }
  if (SYNTHETIC_FAMILY_REASONS.has(family.reasonCode)) gaps.push('synthetic_family_reason')
  if (input.itemScanTruncated) gaps.push('family_item_bound_exceeded')
  if (hasUnavailablePublishedItem) gaps.push('published_item_evidence_unavailable')
  if (publishedCoreCount < family.coreFormCount) gaps.push('incomplete_published_core_forms')
  if (forms.length !== family.totalFormCount) gaps.push('total_form_count_mismatch')
  if (isPilotBound) {
    if (!pilotMarker) gaps.push('pilot_marker_missing')
    if (pilotMarker?.retirement) gaps.push('pilot_retiring')
    if (pilotEvidenceWithdrawn) gaps.push('pilot_evidence_withdrawn')
    if (separationCoverage !== 'complete') gaps.push('pilot_separation_incomplete')
  }
  gaps.sort()

  return {
    ownerRef: await inventoryCandidateRef(family.userId),
    familyId: family._id,
    familyKey: family.familyKey,
    revision: family.revision,
    recordRevision: family.recordRevision,
    status: family.status,
    reasonCode: family.reasonCode,
    evidenceStatus: family.evidenceStatus,
    invalidated: familyInvalidated,
    depth: family.depth,
    coreFormCount: family.coreFormCount,
    totalFormCount: family.totalFormCount,
    equivalenceVersion: family.equivalenceVersion,
    equivalencePins: {
      responseModality: family.equivalenceDescriptor.responseModality,
      scoreScale: family.equivalenceDescriptor.scoreScale,
      criteriaDigest: family.equivalenceDescriptor.criteriaDigest,
      thresholdVersion: family.equivalenceDescriptor.thresholdVersion,
    },
    assessmentContractVersion: family.assessmentContractVersion,
    assessmentContractDigest: family.assessmentContractDigest,
    validationArtifactDigest: family.validationArtifactDigest,
    validation: familyValidation
      ? {
          present: true,
          decision: familyValidation.decision,
          check: familyValidation.check,
          reasonCode: familyValidation.reasonCode,
          validatorVersion: familyValidation.validatorVersion,
          promptVersion: familyValidation.promptVersion,
          evidenceStatus: familyValidation.evidenceStatus,
          invalidated: validationInvalidated,
          pinsMatch: validationPinsMatch,
          hasCoverageWatermark: validationHasCoverageWatermark,
        }
      : {
          present: false,
          decision: 'unknown',
          check: null,
          reasonCode: null,
          validatorVersion: null,
          promptVersion: null,
          evidenceStatus: 'unknown',
          invalidated: false,
          pinsMatch: false,
          hasCoverageWatermark: false,
        },
    pilotBinding: {
      isPilotBound,
      pilotSpaceId: family.pilotSpaceId ?? null,
      pilotScoped: family.pilotScoped === true,
      pilotReserve: family.pilotReserve === true,
      markerPresent: pilotMarker !== null,
      provisionedOnly: pilotMarker?.provisionedOnly === true,
      retiring: pilotMarker?.retirement !== undefined,
      evidenceWithdrawn: pilotEvidenceWithdrawn,
      activeTeachingLineageCount: activeTeachingLineages.length,
      requiredSeparationPairCount,
      activeSeparationProofCount: coveredPairKeys.size,
      separationCoverage,
    },
    items: {
      scannedCount: forms.length,
      publishedCount: statusCounts.published,
      publishedCoreCount,
      publishedReserveCount,
      statusCounts,
      publishedFormLabels,
      coreFormLabels,
      forms,
      itemScanTruncated: input.itemScanTruncated,
    },
    createdAt: family.createdAt,
    gaps,
  }
}

function parseReportSyntheticEvidence(rawCursor: string | undefined): boolean | 'unknown' {
  if (!rawCursor) return 'unknown'
  try {
    const parsed: unknown = JSON.parse(rawCursor)
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      if (typeof record.syntheticEvidence === 'boolean') return record.syntheticEvidence
      const summary = record.publicationSummary
      if (summary && typeof summary === 'object' && typeof (summary as Record<string, unknown>).syntheticEvidence === 'boolean') {
        return (summary as Record<string, unknown>).syntheticEvidence as boolean
      }
    }
  } catch {
    return 'unknown'
  }
  return 'unknown'
}

export type ProjectedReportRun = {
  reportRunId: Id<'learnMeasurementReportRuns'>
  ownerRef: string
  cohortVersion: string
  epoch: string
  protocolVersion: string
  baselineSha: string
  reportVersion: string
  queryVersion: string
  adapterVersion: string
  codeVersion: string
  status: Doc<'learnMeasurementReportRuns'>['status'] | 'unknown'
  hasApprovalDigest: boolean
  approvalDigest: string | null
  sourceCoverage: Doc<'learnMeasurementReportRuns'>['sourceCoverage']
  rowCount: number
  inputBytes: number
  enrollmentStartAt: number
  enrollmentEndAt: number
  cutoff: number
  createdAt: number
  reasonCode: string | null
  syntheticEvidence: boolean | 'unknown'
  settledAfterAsOf: boolean
}

export async function projectReportRunMetadata(
  run: Doc<'learnMeasurementReportRuns'>,
  asOf: number,
): Promise<ProjectedReportRun> {
  const normalizedDigest = typeof run.approvalDigest === 'string' && SHA256_DIGEST_PATTERN.test(run.approvalDigest)
    ? run.approvalDigest
    : null
  const settledAfterAsOf = run.extractionStartedAt > asOf
    || (run.extractionEndedAt !== undefined && run.extractionEndedAt > asOf)
  return {
    reportRunId: run._id,
    ownerRef: await inventoryCandidateRef(run.userId),
    cohortVersion: run.cohortVersion,
    epoch: run.epoch,
    protocolVersion: run.protocolVersion,
    baselineSha: run.baselineSha,
    reportVersion: run.reportVersion,
    queryVersion: run.queryVersion,
    adapterVersion: run.adapterVersion,
    codeVersion: run.codeVersion,
    status: settledAfterAsOf ? 'unknown' : run.status,
    hasApprovalDigest: normalizedDigest !== null,
    approvalDigest: normalizedDigest,
    sourceCoverage: settledAfterAsOf ? 'unknown' : run.sourceCoverage,
    rowCount: run.rowCount,
    inputBytes: run.inputBytes,
    enrollmentStartAt: run.enrollmentStartAt,
    enrollmentEndAt: run.enrollmentEndAt,
    cutoff: run.cutoff,
    createdAt: run.createdAt,
    reasonCode: settledAfterAsOf ? null : (run.reasonCode ?? null),
    syntheticEvidence: settledAfterAsOf ? 'unknown' : parseReportSyntheticEvidence(run.cursor),
    settledAfterAsOf,
  }
}

function extractSafeSnapshotPins(snapshot: string): { requestSettingsDigest: string | null, configuredModel: string | null } {
  try {
    const parsed: unknown = JSON.parse(snapshot)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { requestSettingsDigest: null, configuredModel: null }
    }
    const record = parsed as Record<string, unknown>
    const components = record.components
    const rawDigest = components && typeof components === 'object' && !Array.isArray(components)
      ? (components as Record<string, unknown>).requestSettingsDigest
      : undefined
    const requestSettingsDigest = typeof rawDigest === 'string' && SHA256_DIGEST_PATTERN.test(rawDigest)
      ? rawDigest
      : null
    const rawModel = record.requestedModel
    const configuredModel = typeof rawModel === 'string' && SAFE_SHORT_TOKEN_PATTERN.test(rawModel)
      ? rawModel
      : null
    return { requestSettingsDigest, configuredModel }
  } catch {
    return { requestSettingsDigest: null, configuredModel: null }
  }
}

export type ProjectedScoringExecutionRow = {
  configurationKey: string
  scoringKind: 'deterministic' | 'model'
  configurationId: string | null
  configurationVersion: string | null
  configurationDigest: string
  frozenConfigurationDigest: string
  frozenConfigurationMatchesBinding: boolean
  bindingRequestedModel: string | null
  requestedModel: string | null
  configuredModel: string | null
  returnedModel: string | null
  observedIdentityStatus: 'deterministic' | 'verified' | 'unknown' | 'mismatch' | 'unverified_legacy'
  verifiedUpstream: string | null
  observedUpstream: string | null
  routingMode: 'legacy_auto' | 'strict' | null
  configuredEndpoint: string | null
  observedEndpoint: string | null
  observedRevision: string | null
  observedFingerprint: string | null
  observationSource: string | null
  observationVersion: string | null
  pins: {
    engineVersion: string | null
    scorerVersion: string | null
    promptVersion: string | null
    responseSchemaVersion: string | null
    parserVersion: string | null
    guardVersion: string | null
    thresholdVersion: string
    thresholdPercent: number
    transitionVersion: string
    transportSettingsDigest: string
    requestSettingsDigest: string | null
  }
  outcome: Doc<'learnScoringExecutions'>['outcome']
  evidenceStatus: Doc<'learnScoringExecutions'>['evidenceStatus']
  settledAfterAsOf: boolean
}

export type ScorerConfigurationCountEntry = Omit<ProjectedScoringExecutionRow, 'outcome' | 'evidenceStatus' | 'settledAfterAsOf'> & {
  count: number
  outcomeCounts: {
    pending: number
    validated: number
    refused: number
    error: number
    reconciliation_required: number
  }
  evidenceStatusCounts: {
    available: number
    evidence_unavailable: number
  }
}

export async function projectScoringExecutionMetadata(
  execution: Doc<'learnScoringExecutions'>,
  asOf: number,
): Promise<ProjectedScoringExecutionRow> {
  const binding = execution.scoringBinding
  let configurationDigest: string
  try {
    configurationDigest = (await deriveLearnScorerConfiguration(binding)).configurationDigest
  } catch {
    configurationDigest = binding.kind === 'model' ? binding.configurationDigest : 'unknown'
  }
  const snapshotPins = extractSafeSnapshotPins(execution.frozenConfiguration.snapshot)
  const observed = execution.observedIdentity
  const isModel = binding.kind === 'model'
  const isModelObserved = observed.status !== 'deterministic'
  const observedAfterAsOf = isModelObserved && observed.observedAt > asOf
  const committedAfterAsOf = execution.committedAt !== undefined && execution.committedAt > asOf
  const settledAfterAsOf = observedAfterAsOf || committedAfterAsOf
  const canUseObservedIdentity = isModelObserved && !settledAfterAsOf

  const base = {
    scoringKind: binding.kind,
    configurationId: isModel ? binding.configurationId : null,
    configurationVersion: isModel ? binding.configurationVersion : null,
    configurationDigest,
    frozenConfigurationDigest: execution.frozenConfiguration.digest,
    frozenConfigurationMatchesBinding: isModel
      ? execution.frozenConfiguration.digest === binding.configurationDigest
      : execution.frozenConfiguration.digest === configurationDigest,
    bindingRequestedModel: isModel ? binding.requestedModel : null,
    requestedModel: canUseObservedIdentity
      ? observed.requestedScorerModel
      : isModel
        ? binding.requestedModel
        : null,
    configuredModel: snapshotPins.configuredModel,
    returnedModel: canUseObservedIdentity ? observed.returnedScorerModel : null,
    observedIdentityStatus: observed.status === 'deterministic'
      ? 'deterministic' as const
      : settledAfterAsOf
        ? 'unknown' as const
        : observed.status,
    verifiedUpstream: canUseObservedIdentity && observed.status === 'verified' ? observed.servingProvider : null,
    observedUpstream: canUseObservedIdentity ? observed.servingProvider : null,
    routingMode: isModel ? binding.routingMode : null,
    configuredEndpoint: isModel ? binding.endpoint : null,
    observedEndpoint: canUseObservedIdentity ? observed.endpoint : null,
    observedRevision: canUseObservedIdentity ? observed.revision : null,
    observedFingerprint: canUseObservedIdentity ? observed.fingerprint : null,
    observationSource: canUseObservedIdentity ? observed.observationSource : null,
    observationVersion: canUseObservedIdentity ? observed.observationVersion : null,
    pins: {
      engineVersion: binding.kind === 'deterministic' ? binding.engineVersion : null,
      scorerVersion: isModel ? binding.scorerVersion : null,
      promptVersion: isModel ? binding.promptVersion : null,
      responseSchemaVersion: isModel ? binding.responseSchemaVersion : null,
      parserVersion: isModel ? binding.parserVersion : null,
      guardVersion: isModel ? binding.guardVersion : null,
      thresholdVersion: binding.thresholdVersion,
      thresholdPercent: binding.thresholdPercent,
      transitionVersion: binding.transitionVersion,
      transportSettingsDigest: execution.transportSettingsDigest,
      requestSettingsDigest: snapshotPins.requestSettingsDigest,
    },
  }

  return {
    configurationKey: await privacyDigest(base),
    ...base,
    outcome: settledAfterAsOf ? 'pending' : execution.outcome,
    evidenceStatus: execution.evidenceStatus,
    settledAfterAsOf,
  }
}

export function aggregateScoringExecutionConfigs(
  rows: readonly ProjectedScoringExecutionRow[],
): ScorerConfigurationCountEntry[] {
  const byKey = new Map<string, ScorerConfigurationCountEntry>()
  for (const row of rows) {
    let entry = byKey.get(row.configurationKey)
    if (!entry) {
      const { outcome: _outcome, evidenceStatus: _evidenceStatus, settledAfterAsOf: _settled, ...config } = row
      entry = {
        ...config,
        count: 0,
        outcomeCounts: {
          pending: 0,
          validated: 0,
          refused: 0,
          error: 0,
          reconciliation_required: 0,
        },
        evidenceStatusCounts: {
          available: 0,
          evidence_unavailable: 0,
        },
      }
      byKey.set(row.configurationKey, entry)
    }
    entry.count++
    entry.outcomeCounts[row.outcome]++
    entry.evidenceStatusCounts[row.evidenceStatus]++
  }
  return [...byKey.values()].sort((left, right) => left.configurationKey.localeCompare(right.configurationKey))
}

export type ScorerAndReportInventoryPage = {
  inventoryVersion: typeof LEARN_MEASUREMENT_INVENTORY_VERSION
  asOf: number
  scopeDigest: string
  pageCursor: string | null
  phase: 'report_runs' | 'scoring_executions'
  missingApprovalDigestCount: number
  allRunsHaveApprovalDigest: boolean | 'unknown'
  complete: boolean
  nextCursor: string | null
  reportRuns: {
    scannedCount: number
    skippedAfterAsOfCount: number
    postAsOfSettlementCount: number
    complete: boolean
    statusCounts: {
      building: number
      sealed: number
      failed: number
      stale: number
      unknown: number
    }
    missingApprovalDigestCount: number
    presentApprovalDigestCount: number
    missingApprovalDigestRunIds: Id<'learnMeasurementReportRuns'>[]
    allPageRunsHaveApprovalDigest: boolean
    allRunsHaveApprovalDigest: boolean | 'unknown'
    runs: ProjectedReportRun[]
  }
  scoringExecutions: {
    scannedCount: number
    skippedAfterAsOfCount: number
    postAsOfSettlementCount: number
    complete: boolean
    outcomeCounts: {
      pending: number
      validated: number
      refused: number
      error: number
      reconciliation_required: number
    }
    identityStatusCounts: {
      deterministic: number
      verified: number
      unknown: number
      mismatch: number
      unverified_legacy: number
    }
    configurations: ScorerConfigurationCountEntry[]
  }
}

export function mergeScorerAndReportInventoryPages(
  pages: readonly ScorerAndReportInventoryPage[],
): {
  inventoryVersion: typeof LEARN_MEASUREMENT_INVENTORY_VERSION
  asOf: number
  scopeDigest: string
  complete: boolean
  reportRunsComplete: boolean
  scoringExecutionsComplete: boolean
  totalReportRunsScanned: number
  totalReportRunsSkippedAfterAsOfCount: number
  totalReportRunsPostAsOfSettlementCount: number
  totalMissingApprovalDigestCount: number
  missingApprovalDigestRunIds: Id<'learnMeasurementReportRuns'>[]
  allRunsHaveApprovalDigest: boolean | 'unknown'
  reportStatusCounts: { building: number, sealed: number, failed: number, stale: number, unknown: number }
  totalScoringExecutionsScanned: number
  totalScoringExecutionsSkippedAfterAsOfCount: number
  totalScoringExecutionsPostAsOfSettlementCount: number
  scoringOutcomeCounts: { pending: number, validated: number, refused: number, error: number, reconciliation_required: number }
  scoringIdentityStatusCounts: { deterministic: number, verified: number, unknown: number, mismatch: number, unverified_legacy: number }
  configurations: ScorerConfigurationCountEntry[]
} {
  if (pages.length === 0) {
    throw new Error('Cannot merge empty inventory page sequence')
  }
  const firstPage = pages[0]!
  if (firstPage.pageCursor !== null) {
    throw new Error('Inventory page sequence must begin with the initial page (pageCursor: null)')
  }
  if (firstPage.phase !== 'report_runs') {
    throw new Error('Inventory page sequence must begin with the report_runs phase')
  }
  const expectedVersion = firstPage.inventoryVersion
  const expectedAsOf = firstPage.asOf
  const expectedScopeDigest = firstPage.scopeDigest

  const reportStatusCounts = { building: 0, sealed: 0, failed: 0, stale: 0, unknown: 0 }
  const scoringOutcomeCounts = { pending: 0, validated: 0, refused: 0, error: 0, reconciliation_required: 0 }
  const scoringIdentityStatusCounts = { deterministic: 0, verified: 0, unknown: 0, mismatch: 0, unverified_legacy: 0 }
  const missingRunIds: Id<'learnMeasurementReportRuns'>[] = []
  const configMap = new Map<string, ScorerConfigurationCountEntry>()

  let totalReportRunsScanned = 0
  let totalReportRunsSkippedAfterAsOfCount = 0
  let totalReportRunsPostAsOfSettlementCount = 0
  let totalMissingApprovalDigestCount = 0
  let totalScoringExecutionsScanned = 0
  let totalScoringExecutionsSkippedAfterAsOfCount = 0
  let totalScoringExecutionsPostAsOfSettlementCount = 0
  let reportRunsComplete = false
  let scoringExecutionsComplete = false

  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]!
    if (page.inventoryVersion !== expectedVersion) {
      throw new Error('Inventory page sequence has mismatched inventoryVersion')
    }
    if (page.asOf !== expectedAsOf) {
      throw new Error('Inventory page sequence has mismatched asOf timestamp')
    }
    if (page.scopeDigest !== expectedScopeDigest) {
      throw new Error('Inventory page sequence has mismatched scopeDigest')
    }
    if (index > 0) {
      const previous = pages[index - 1]!
      if (previous.nextCursor === null) {
        throw new Error('Inventory page sequence continues past completion')
      }
      if (page.pageCursor !== previous.nextCursor) {
        throw new Error('Inventory page sequence has broken, duplicate, or out-of-order cursor chain')
      }
    }

    totalReportRunsScanned += page.reportRuns.scannedCount
    totalReportRunsSkippedAfterAsOfCount += page.reportRuns.skippedAfterAsOfCount
    totalReportRunsPostAsOfSettlementCount += page.reportRuns.postAsOfSettlementCount
    totalMissingApprovalDigestCount += page.reportRuns.missingApprovalDigestCount
    missingRunIds.push(...page.reportRuns.missingApprovalDigestRunIds)
    reportStatusCounts.building += page.reportRuns.statusCounts.building
    reportStatusCounts.sealed += page.reportRuns.statusCounts.sealed
    reportStatusCounts.failed += page.reportRuns.statusCounts.failed
    reportStatusCounts.stale += page.reportRuns.statusCounts.stale
    reportStatusCounts.unknown += page.reportRuns.statusCounts.unknown
    if (page.phase === 'report_runs' && page.reportRuns.complete) reportRunsComplete = true

    totalScoringExecutionsScanned += page.scoringExecutions.scannedCount
    totalScoringExecutionsSkippedAfterAsOfCount += page.scoringExecutions.skippedAfterAsOfCount
    totalScoringExecutionsPostAsOfSettlementCount += page.scoringExecutions.postAsOfSettlementCount
    scoringOutcomeCounts.pending += page.scoringExecutions.outcomeCounts.pending
    scoringOutcomeCounts.validated += page.scoringExecutions.outcomeCounts.validated
    scoringOutcomeCounts.refused += page.scoringExecutions.outcomeCounts.refused
    scoringOutcomeCounts.error += page.scoringExecutions.outcomeCounts.error
    scoringOutcomeCounts.reconciliation_required += page.scoringExecutions.outcomeCounts.reconciliation_required
    scoringIdentityStatusCounts.deterministic += page.scoringExecutions.identityStatusCounts.deterministic
    scoringIdentityStatusCounts.verified += page.scoringExecutions.identityStatusCounts.verified
    scoringIdentityStatusCounts.unknown += page.scoringExecutions.identityStatusCounts.unknown
    scoringIdentityStatusCounts.mismatch += page.scoringExecutions.identityStatusCounts.mismatch
    scoringIdentityStatusCounts.unverified_legacy += page.scoringExecutions.identityStatusCounts.unverified_legacy
    if (page.phase === 'scoring_executions' && page.scoringExecutions.complete) scoringExecutionsComplete = true

    for (const config of page.scoringExecutions.configurations) {
      const existing = configMap.get(config.configurationKey)
      if (!existing) {
        configMap.set(config.configurationKey, {
          ...config,
          pins: { ...config.pins },
          outcomeCounts: { ...config.outcomeCounts },
          evidenceStatusCounts: { ...config.evidenceStatusCounts },
        })
      } else {
        existing.count += config.count
        existing.outcomeCounts.pending += config.outcomeCounts.pending
        existing.outcomeCounts.validated += config.outcomeCounts.validated
        existing.outcomeCounts.refused += config.outcomeCounts.refused
        existing.outcomeCounts.error += config.outcomeCounts.error
        existing.outcomeCounts.reconciliation_required += config.outcomeCounts.reconciliation_required
        existing.evidenceStatusCounts.available += config.evidenceStatusCounts.available
        existing.evidenceStatusCounts.evidence_unavailable += config.evidenceStatusCounts.evidence_unavailable
      }
    }
  }

  const complete = reportRunsComplete && scoringExecutionsComplete
  const allRunsHaveApprovalDigest: boolean | 'unknown' = totalMissingApprovalDigestCount > 0
    ? false
    : reportRunsComplete
      ? true
      : 'unknown'

  return {
    inventoryVersion: expectedVersion,
    asOf: expectedAsOf,
    scopeDigest: expectedScopeDigest,
    complete,
    reportRunsComplete,
    scoringExecutionsComplete,
    totalReportRunsScanned,
    totalReportRunsSkippedAfterAsOfCount,
    totalReportRunsPostAsOfSettlementCount,
    totalMissingApprovalDigestCount,
    missingApprovalDigestRunIds: missingRunIds,
    allRunsHaveApprovalDigest,
    reportStatusCounts,
    totalScoringExecutionsScanned,
    totalScoringExecutionsSkippedAfterAsOfCount,
    totalScoringExecutionsPostAsOfSettlementCount,
    scoringOutcomeCounts,
    scoringIdentityStatusCounts,
    configurations: [...configMap.values()].sort((left, right) => left.configurationKey.localeCompare(right.configurationKey)),
  }
}
