import { DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { convexTest } from 'convex-test'
import { makeFunctionReference, type FunctionReturnType } from 'convex/server'
import { jsonToConvex, type JSONValue, type Value } from 'convex/values'
import { readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, test, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id, TableNames } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import { isPilotScopedTable, pilotStringTargets, retirementReferences, scopeFields } from '../../convex/lib/learnV2PilotReferences'
import { activationInventoryTables, retirementTablePolicy } from '../../convex/learnV2PilotRetirement'
import schema from '../../convex/schema'
import { seedMeasurementStorage } from '../../tests/fixtures/learn-v2-measurement-storage'
import { signMessageProvenance } from '../../shared/learn-v2-message-provenance'
import { deriveAudioOverviewJobCapability } from '../utils/audio-overview-job-auth'

const phaseGTestState = vi.hoisted(() => ({ enabled: false }))
vi.mock('../../shared/learn-phase-g-capabilities', async importOriginal => {
  const original = await importOriginal<typeof import('../../shared/learn-phase-g-capabilities')>()
  return {
    ...original,
    get HAS_PHASE_G_CAPABILITIES() { return phaseGTestState.enabled },
  }
})

const root = fileURLToPath(new URL('../../', import.meta.url))
const builders = new Set(['query', 'mutation', 'action', 'internalQuery', 'internalMutation', 'internalAction', 'httpAction'])
const pilotBuilders = new Set(['pilotQuery', 'pilotMutation', 'pilotInternalQuery', 'pilotInternalMutation'])
const unscopedSweeps = new Set(['learnActivityEventRetention.purgeExpiredLearnActivityEvents', 'learnAdaptiveContributionRetention.purgeUnavailableContributions'])
const handlerPilotContexts = new Set([
  'learnV2MeasurementItems.beginFamilyGeneration',
  'learnV2MeasurementItems.generateFamilyCandidates',
  'learnV2MeasurementItems.validateFamily',
  'learnV2MeasurementItems.publishFamily',
  'learnV2MeasurementItems.invalidateFamily',
  'learnV2MeasurementItems.getValidatedFamily',
  'learnV2MeasurementItems.getUnusedReserve',
])
const alternateAuthority = {
  accountDeletion: ['retryPendingCleanupRow'],
  audioOverviews: ['deleteFolderOverviews'],
  audioOverviewInterjectionsV2: ['expireStaleAttempt', 'claimScripting', 'startRendering', 'claimRenderingAttempt', 'publish',
    'fail', 'getForOwner', 'getForOwnerDelivery', 'getStatusForOwner'],
  audioOverviewJobs: ['getStepContext', 'request'],
  audioOverviewV2: ['appendAlignmentSegments'],
  calendarEventCleanup: ['processOne'],
  courseDeletion: ['process'],
  courses: ['deleteCourse'],
  dataExport: ['authorizePersonalExport', 'getAttemptAnswersPage', 'getCourseSourceDocsPage', 'getDocumentDownloadUrl', 'getExportMetadata', 'getResponseReceiptPage', 'getUserDataPage'],
  documentActions: ['performCleanupAttempt', 'performPilotCleanupAttempt'],
  flashcardRooms: ['createCourseScopedRoom'],
  folders: ['deleteFolder', 'resolveScope', 'setReferenceScope'],
  learnAdaptive: ['requestThreadDeletion', 'submitResponse'],
  learnAdaptiveCommands: ['detachV2CanvasHistory', 'runThreadDeletionJob'],
  learnAdaptiveCanvas: ['attachReadySession', 'attachWithinBudget', 'deliverCanvasWithinBudget', 'prepareCanvasSession', 'prepareCanvasWithinBudget', 'startCanvasSession', 'startCanvasWithinBudget', 'submitCanvasResponse', 'submitCanvasWithinBudget', 'getCanvas', 'getCanvasDelivery', 'getCanvasSubmissionAuthority', 'recordCanvasSubmissionOutcome'],
  learnM5Capstones: ['attachCapstoneDeliverable', 'awardCapstoneFromSealedDefense', 'getCapstoneWorkspaceState', 'issueCompetenceLink', 'listOwnerCompetenceLinks', 'openSealedDefenseHandoff', 'recordBridgeLocalReceipt'],
  learnPhaseGDiscoveryAction: ['discoverSources', 'verifyPromotedFolderlessSourceBlock'],
  learnPhaseGSearch: [
    'cancelUndispatchedReservation',
    'commitDiscoveryDeliveryAuthority',
    'markPermitDispatched',
    'prepareDiscoveryContext',
    'reconcileAmbiguousHold',
    'reserveAndSealDispatchPermit',
    'settleReservation',
    'verifyDiscoveryDeliveryAuthority',
  ],
  learnV2Assessments: ['deliverAssessmentStateWithinBudget', 'deliverAssessmentWithinBudget', 'getFeatureReadiness', 'grantAssessmentDelivery', 'grantWithinBudget', 'getAssessment', 'getAssessmentDelivery', 'getAssessmentState', 'getAssessmentStateDelivery', 'getPostSealTeaching'],
  learnV2Assistance: ['admitHelp', 'authorizeFileChat', 'deliverHelp', 'authorizePracticeAssistance'],
  learnV2Blueprints: ['executeBlueprintGeneration'],
  learnV2Calendar: ['projectSession'],
  learnV2Journey: ['deliverCurrentMissionWithinBudget', 'deliverMissionWithinBudget'],
  learnV2Mastery: ['acceptCompatibilityWithinBudget', 'acceptMasteryWithinBudget', 'acceptStoredTodayWithinBudget', 'recordAssistanceUse', 'recordAssistanceUseTeachingSubtransaction', 'acceptMasterySubmission', 'getMasterySubmissionScoringState', 'scoreMasterySubmission', 'beginSealedMasteryScoring', 'getSealedMasteryScoringInput', 'registerSealedMasteryScoring', 'recordMasteryScoringReceipt', 'failSealedMasteryScoring', 'getSealedMasteryAttemptOutcome', 'commitSealedMasteryAttempt', 'openIndependentApplication', 'deliverOpportunityAssistance', 'getIndependentApplicationPrompt', 'terminalizeOpportunityAuthority'],
  learnV2Measurement: ['enrollProspect'],
  learnV2MeasurementDueWork: ['applyTodayAuthorityChange', 'closeInvalidatedTodayAdmission', 'closeLegacyDelayedCheck', 'continueLegacyDelayedCloseSweep', 'materializeEligibilityWithinBudget', 'processTodayWorkBatch', 'retireVoidCheckWork', 'retryAdmissionWithinBudget', 'retryTodayCheckAdmission', 'sweepDelayedCheckEligibility', 'continueDelayedCheckSweep', 'processDelayedCheckWork', 'applyDelayedCheckWork', 'materializeDelayedCheckEligibility', 'listDelayedCheckFaults', 'requeueDelayedCheckWork'],
  learnV2MeasurementItems: ['beginFamilyGeneration', 'generateFamilyCandidates', 'validateFamily', 'publishFamily', 'invalidateFamily', 'getValidatedFamily', 'getUnusedReserve'],
  learnV2MeasurementReports: ['beginReportSnapshot', 'buildReportBatch', 'commitBuildBatch', 'dailyRefresh', 'discoverReports',
    'downloadReportPage', 'exportAggregateReport', 'exportReportPage', 'failReport', 'finalizeReport', 'getReport', 'getReportCells',
    'pinReportOwners', 'prepareComputedReport', 'purgeExpiredAccessAudits', 'readBuildState', 'readEvidenceLinkPage', 'readInventoryPage',
    'readInventoryRecord', 'readInventorySynthetic', 'readReportCells', 'readReportManifest', 'readReportView', 'readSourcePage', 'requestReport', 'saveCellPage', 'saveSourcePage',
    'sealReport', 'validateEvidenceBatch'],
  learnV2PilotRetirement: ['clearInventoryFrontier', 'deleteVoid', 'readActivationInventoryPage', 'resumeStale', 'runBatch'],
  learnV2PilotSpaces: ['assertActionTarget', 'assertRouteTarget', 'closeWithdrawnChecks', 'create', 'get', 'publishCanvasManifest', 'resumeStaleWithdrawals', 'withdrawProof'],
  learnV2Plans: ['markExpiredWithinBudget', 'markSessionMissedWithinBudget', 'reflowFutureIncomplete', 'reflowWithinBudget'],
  learnV2PostSealTeaching: ['getPostSealCitationSource', 'openPractice', 'publishFeedback', 'publishTeaching', 'purgeAccess'],
  learnV2Responses: ['acceptResponse', 'acceptResponseWithinBudget', 'deliverFormativeFeedback', 'getFormativeFeedback', 'getFormativeStageState', 'getResponseState', 'terminalizeResponse', 'terminalizeResponseWithinBudget'],
  learnV2SearchActions: ['reconcileSearchReservation', 'searchPublicWeb'],
  learnV2Retention: ['invalidateReportRows', 'deleteVoidReportRows', 'purgeResponseCopies', 'purgeLegacyObjectiveCopies', 'purgeLegacySourceCopies', 'purgeContentCopies', 'purgeScopedActivityCopies', 'purgeAdaptiveCopies', 'purgeExpiredResponseRejections', 'deleteFolderFoundation', 'purgeSourceEvidence', 'purgeFolderDocumentSources', 'purgeFolderDocumentManifestHeaders', 'purgeFolderManifestFolder'],
  learnV2SessionContent: ['commitSessionContentCandidate', 'deliverStudyWithinBudget', 'publishPilotLesson', 'startStudySession', 'startStudyWithinBudget', 'recordMeaningfulActivityStarted', 'getSessionContent', 'getSessionContentDelivery', 'executeSessionContentGeneration'],
  learnV2SourceActions: ['fetchSource', 'fetchAndPrepareSourceForReview'],
  learnV2Teaching: [
    'projectSession', 'getTreatmentSessionContentInput', 'transitionTreatmentSessionContentJob', 'recoverTreatmentSessionContentJob', 'executeTreatmentSessionContentGeneration',
    'markTreatmentBlueprintProviderDispatchStarted', 'commitTreatmentBlueprintCandidate',
    'submitMasteryAttempt', 'beginTreatmentMasteryScoring', 'getTreatmentMasteryScoringInput', 'transitionTreatmentMasteryScoringJob', 'recordTreatmentMasteryAttempt', 'recoverTreatmentMasteryScoringJob', 'recordAssistanceUseTeachingSubtransaction',
    'submitCalibrationAttempt', 'transitionTreatmentCalibrationScoring', 'getTreatmentCalibrationScoringInput',
    'scoreMasterySubmission', 'transitionTreatmentSealedMasteryScoring', 'getTreatmentSealedMasteryScoringInput', 'getTreatmentMasterySubmissionScoringState', 'recoverTreatmentDueWork',
    'publishTreatmentPostSealTeaching',
  ],
  learnV2Today: ['recordPresentationWithinBudget'],
  quizAnswerAssessments: ['listPendingForAttempt', 'listPendingForShadowAttempt', 'claimBatch', 'recordAvailable', 'recordUnavailable',
    'claimShadowBatch', 'recordShadowAvailable', 'recordShadowUnavailable'],
  quizGrading: ['dispatchBatch'],
  quizzes: ['createCourseScopedQuiz'],
}

const storedBlocks = 'stored section.contentBlocks[].entityId via assertSectionTeaching'
const indirectAuthority: Record<string, Record<string, string>> = {
  courseSections: {
    updateTitle: storedBlocks,
    updateKnowledgeType: storedBlocks,
    remove: storedBlocks,
    updateOrder: storedBlocks,
    completeSection: storedBlocks,
    setOfflineAvailable: storedBlocks,
    reviewSection: storedBlocks,
    get: storedBlocks,
    getDelivery: storedBlocks,
    listByCourse: storedBlocks,
    listByCourseDelivery: storedBlocks,
    getNextSection: storedBlocks,
    getNextSectionDelivery: storedBlocks,
    getOfflineCachePayload: storedBlocks,
    getOfflineCachePayloadDelivery: storedBlocks,
    markReady: `${storedBlocks}; contentBlocks[].entityId via assertBlockInputs`,
    getForGeneration: `${storedBlocks}; stored courseSourceDocs.documentId via teachingDocuments`,
    finalizeSectionGeneration: `${storedBlocks}; audioEntityId via assertBlockInputs; quizData.questions[].sourceDocumentId via teachingDocuments`,
  },
  quizzes: {
    createWithQuestions: 'questions[].sourceDocumentId via owned source documents and folder scope',
  },
  audioOverviewJobs: {
    adoptLegacyRequest: 'existing job and task via assertExistingReservationScope; stored task.audioOverviewRequest.documents[].documentId via teachingDocuments',
  },
  learnAdaptive: { recordContribution: 'normalized source.feature and source.id before loadContributionSource' },
}

function visit(node: ts.Node, inspect: (node: ts.Node) => void) {
  inspect(node)
  ts.forEachChild(node, child => visit(child, inspect))
}

type ArgValidator = { type: string, tableName?: string, value?: unknown, keys?: ArgValidator, values?: ArgValidator }

function* validatorPaths(shape: ArgValidator, path: string, fixture?: Input): Generator<Input> {
  const add = (target: string) => ({ path, target })
  if (shape.type === 'id' && shape.tableName && (fixture || isPilotScopedTable(shape.tableName))) yield add(shape.tableName)
  if (shape.type === 'string' && fixture) {
    if (path === fixture.path) yield add(fixture.target)
  } else if (shape.type === 'string') {
    const tables = pilotStringTargets(path)
    if (tables.length) for (const table of tables) yield add(table)
    else if (/(?:Ids?(?:Json)?|Keys?|Token|Reference|Locator)$/u.test(path)) yield add('identifier or key')
  }
  if (shape.type === 'any') yield add('opaque input')
  if (shape.type === 'array') yield* validatorPaths(shape.value as ArgValidator, path, fixture)
  if (shape.type === 'union') for (const field of shape.value as ArgValidator[]) yield* validatorPaths(field, path, fixture)
  if (shape.type === 'object') {
    const fields = shape.value as Record<string, { fieldType: ArgValidator }>
    for (const [key, field] of Object.entries(fields)) {
      const name = path ? `${path}.${key}` : key
      if (!fixture && key === 'id' && field.fieldType.type === 'string' && fields.table?.fieldType.type === 'string')
        yield { path: name, target: 'table-discriminated scope' }
      else yield* validatorPaths(field.fieldType, name, fixture)
    }
  }
  if (shape.type === 'record' && shape.keys && shape.values) {
    yield* validatorPaths(shape.keys, `${path}.$key`, fixture)
    yield* validatorPaths(shape.values, `${path}.$value`, fixture)
  }
}

type Input = { path: string, target: string, values?: Record<string, Value> }
const fixtureId = (table: string, pilot = false) => `${pilot ? '2' : '1'}${table}`

function testArguments(validator: ArgValidator, selected: Input & { id?: string }, paths: Set<string>, path = '', retirement = false): Value {
  const fixture = retirement ? selected : undefined
  if (selected.values && Object.hasOwn(selected.values, path)) return selected.values[path]!
  switch (validator.type) {
    case 'any': {
      if (!retirement || !selected.path.startsWith(`${path}.`)) return null
      paths.add(selected.path)
      return selected.path.slice(path.length + 1).split('.').reduceRight<Value>((value, key) => ({ [key]: value }), selected.id ?? fixtureId(selected.target, true))
    }
    case 'object':
      return Object.fromEntries(Object.entries(validator.value as Record<string, { fieldType: ArgValidator }>).map(([name, field]) =>
        [name, testArguments(field.fieldType, selected, paths, path ? `${path}.${name}` : name, retirement)]))
    case 'union': {
      const values = validator.value as ArgValidator[]
      const branch = values.find(value => [...validatorPaths(value, path, fixture)].some(field =>
        field.path === selected.path && field.target === selected.target)) ?? values[0]!
      return testArguments(branch, selected, paths, path, retirement)
    }
    case 'array': return [testArguments(validator.value as ArgValidator, selected, paths, path, retirement)]
    case 'record': {
      const key = testArguments(validator.keys!, selected, paths, `${path}.$key`, retirement)
      return { [String(key)]: testArguments(validator.values!, selected, paths, `${path}.$value`, retirement) }
    }
    case 'literal': return jsonToConvex(validator.value as JSONValue)
    case 'boolean': return false
    case 'number': return 1
    case 'bigint': return 1n
    case 'bytes': return new ArrayBuffer(0)
    case 'id':
    case 'string': {
      const fields = [...validatorPaths(validator, path, fixture)]
      const scoped = retirement ? fields : fields.filter(field => isPilotScopedTable(field.target) && field.target !== 'pendingCleanup')
      if (scoped.length) paths.add(path)
      const target = path === selected.path && scoped.some(field => field.target === selected.target) ? selected.target : null
      if (target) {
        const id = selected.id ?? fixtureId(target, true)
        return path.endsWith('IdsJson') ? JSON.stringify([id]) : id
      }
      return validator.type === 'id' ? fixtureId(validator.tableName!) : 'inventory-fixture'
    }
    default: return null
  }
}

test('schema scope references have a pilot retirement policy', () => {
  const policies: string[] = []
  for (const [table, definition] of Object.entries(schema.tables)) {
    const fields = [...new Set([...scopeFields(definition.validator)].flatMap(({ path, tables }) => {
      if (table === 'users' && (path === 'pilotLearningVoidId' || path.startsWith('activeTodayAdmissions.'))) return []
      if (table === 'learnMeasurementSourceWatermarks' && path === 'todayLedgerId') return []
      return tables.filter(isPilotScopedTable).map(target => `${path} -> ${target}`)
    }))].sort()
    if (!fields.length && !isPilotScopedTable(table)) continue
    const policy = retirementTablePolicy[table]
    expect(policy, table).toBeDefined()
    if (policy?.kind === 'owner') {
      const { indexes } = definition as unknown as { indexes: { indexDescriptor: string, fields: string[] }[] }
      expect(indexes.find(index => index.indexDescriptor === policy.index)?.fields[0], table).toBe('userId')
    }
    policies.push(`${table} [${policy?.kind}]${fields.length ? `\n  ${fields.join('\n  ')}` : ''}`)
  }
  expect(policies.sort().join('\n')).toMatchSnapshot()
  expect(activationInventoryTables).not.toContain('phaseGSearchReservations')
  expect(activationInventoryTables).not.toContain('phaseGSnapshotRightsKeys')
})

const modules = import.meta.glob('../../convex/**/*.{ts,js,mjs}')
const registrations = Object.fromEntries(Object.entries(modules).map(([path, loader]) => [path.replace('../../convex/', './'), loader]))
type InventoryNext = FunctionReturnType<typeof internal.learnV2PilotRetirement.readActivationInventoryPage>['next']

// These fixtures describe stored references independently of the retirement classifier.
const retirementFixtures = {
  attemptAnswers: ['attemptId', 'quizAttempts'],
  audioOverviewAlignmentSegments: ['jobId', 'audioOverviewJobs'],
  audioOverviewAlignments: ['jobId', 'audioOverviewJobs'],
  audioOverviewAudioArtifacts: ['jobId', 'audioOverviewJobs'],
  audioOverviewClaimLedgers: ['jobId', 'audioOverviewJobs'],
  audioOverviewClaimSources: ['jobId', 'audioOverviewJobs'],
  audioOverviewClaims: ['jobId', 'audioOverviewJobs'],
  audioOverviewEpisodes: ['folderId', 'folders'],
  audioOverviewInterjectionSources: ['episodeId', 'audioOverviewEpisodes'],
  audioOverviewInterjectionUtterances: ['evidenceQuotes.sourceId', 'folders'],
  audioOverviewInterjections: ['taskId', 'tasks'],
  audioOverviewInterjectionsV2: ['jobId', 'audioOverviewJobs'],
  audioOverviewJobTurns: ['jobId', 'audioOverviewJobs'],
  audioOverviewJobs: ['folderId', 'folders'],
  audioOverviewLearningObjectives: ['jobId', 'audioOverviewJobs'],
  audioOverviewOutlineSources: ['jobId', 'audioOverviewJobs'],
  audioOverviewOutlines: ['jobId', 'audioOverviewJobs'],
  audioOverviewRooms: ['folderId', 'folders'],
  audioOverviewSceneQualityGates: ['jobId', 'audioOverviewJobs'],
  audioOverviewScenes: ['jobId', 'audioOverviewJobs'],
  audioOverviewSourceManifestEntries: ['sourceId', 'folders'],
  audioOverviewSourceManifests: ['folderId', 'folders'],
  audioOverviewUploadClaims: ['taskId', 'tasks'],
  audioOverviewUtteranceClaims: ['jobId', 'audioOverviewJobs'],
  audioOverviewUtteranceSources: ['jobId', 'audioOverviewJobs'],
  audioOverviewUtterances: ['jobId', 'audioOverviewJobs'],
  audioOverviews: ['folderId', 'folders'],
  calendarEventCleanupJobs: ['courseId', 'courses'],
  calendarEvents: ['courseId', 'courses'],
  calendarProjections: ['studyPlanRevisionId', 'studyPlanRevisions'],
  calendarReconciliationProposals: ['projectionId', 'calendarProjections'],
  calendarWatchChannels: ['resourceId', 'documents'],
  conversations: ['folderId', 'folders'],
  courseDeletionJobs: ['courseId', 'courses'],
  courseSections: ['courseId', 'courses'],
  courseSourceDocs: ['folderId', 'folders'],
  courses: ['folderId', 'folders'],
  documents: ['folderId', 'folders'],
  flashcardRoomCards: ['roomId', 'flashcardRooms'],
  flashcardRoomVersions: ['roomId', 'flashcardRooms'],
  flashcardRooms: ['folderId', 'folders'],
  flashcardSets: ['folderId', 'folders'],
  flashcardVersionCards: ['roomId', 'flashcardRooms'],
  flashcards: ['setId', 'flashcardSets'],
  folderDeletionJobs: ['rootFolderId', 'folders'],
  folderDeletionQueue: ['folderId', 'folders'],
  learnActivityCommandReceipts: ['threadId', 'learningThreads'],
  learnActivityDecisions: ['threadId', 'learningThreads'],
  learnActivityEvents: ['learningVoidId', 'learningVoids'],
  learnActivityEvidenceLinks: ['threadId', 'learningThreads'],
  learnActivityOverrides: ['threadId', 'learningThreads'],
  learnAdaptiveThreadDeletionJobs: ['threadId', 'learningThreads'],
  learnArtifactCaseBindings: ['caseId', 'learnAssessmentCases'],
  learnArtifactLineageOrigins: ['lineageId', 'learnArtifactLineages'],
  learnArtifactLineages: ['pilotSpaceId', 'learningVoids'],
  learnArtifactSourceLinks: ['dependency.folderId', 'folders'],
  learnArtifactValidations: ['lineageId', 'learnArtifactLineages'],
  learnAssessmentCases: ['pilotSpaceId', 'learningVoids'],
  learnAssessmentExposures: ['learningVoidId', 'learningVoids'],
  learnAssessmentOpportunities: ['learningVoidId', 'learningVoids'],
  learnBlueprintRevisions: ['learningVoidId', 'learningVoids'],
  learnBlueprints: ['learningVoidId', 'learningVoids'],
  learnClaimSupports: ['sourceSnapshotId', 'learnSourceSnapshots'],
  learnEarnedObligations: ['learningVoidId', 'learningVoids'],
  learnFolderSourceManifestEntries: ['folderId', 'folders'],
  learnFolderSourceManifestFolders: ['folderId', 'folders'],
  learnFolderSourceManifests: ['rootFolderId', 'folders'],
  learnJobs: ['learningVoidId', 'learningVoids'],
  learnLifecycleReceipts: ['learningVoidId', 'learningVoids'],
  learnMasteryScoringRateEvents: ['jobId', 'learnJobs'],
  learnMeasurementAssignments: ['pilotSpaceId', 'learningVoids'],
  learnMeasurementClaims: ['learningVoidId', 'learningVoids'],
  learnMeasurementDueWork: ['learningVoidId', 'learningVoids'],
  learnMeasurementFamilies: ['learningVoidId', 'learningVoids'],
  learnMeasurementItems: ['learningVoidId', 'learningVoids'],
  learnMeasurementReportFacts: ['learningVoidId', 'learningVoids'],
  learnMeasurementReportRows: ['learningVoidId', 'learningVoids'],
  learnMeasurementScoringSpecs: ['learningVoidId', 'learningVoids'],
  learnMeasurementSupports: ['learningVoidId', 'learningVoids'],
  learnMeasurementTodayAuthorities: ['learningVoidId', 'learningVoids'],
  learnMeasurementTodayLedgers: ['entries.learningVoidId', 'learningVoids'],
  learnMeasurementTodayWindowEvents: ['learningVoidId', 'learningVoids'],
  learnMeasurementValidations: ['learningVoidId', 'learningVoids'],
  learnMilestones: ['blueprintRevisionId', 'learnBlueprintRevisions'],
  learnObjectivePrerequisites: ['blueprintRevisionId', 'learnBlueprintRevisions'],
  learnObjectiveSources: ['sourceSnapshotId', 'learnSourceSnapshots'],
  learnObjectives: ['blueprintRevisionId', 'learnBlueprintRevisions'],
  learnPlanAuditEvents: ['learningVoidId', 'learningVoids'],
  learnPlanCommandReceipts: ['learningVoidId', 'learningVoids'],
  learnPlanWorkPins: ['learningVoidId', 'learningVoids'],
  learnPostSealHelpReceipts: ['learningVoidId', 'learningVoids'],
  learnPostSealPracticeBindings: ['learningVoidId', 'learningVoids'],
  learnPostSealSourceLinks: ['dependency.folderId', 'folders'],
  learnPostSealTeachingSources: ['learningVoidId', 'learningVoids'],
  learnProtectedWorkLinks: ['learningVoidId', 'learningVoids'],
  learnLearnerBriefDependencies: ['learningVoidId', 'learningVoids'],
  learnLearnerBriefSnapshots: ['learningVoidId', 'learningVoids'],
  learnConceptDependencies: ['learningVoidId', 'learningVoids'],
  learnConceptMappingEvents: ['learningVoidId', 'learningVoids'],
  learnConceptMappings: ['learningVoidId', 'learningVoids'],
  learnConceptObservationLinks: ['learningVoidId', 'learningVoids'],
  learnLearnerModelEvents: ['disputedSubmissionId', 'learnResponses'],
  learnMasteryLadderAuditSlots: ['learningVoidId', 'learningVoids'],
  learnMasteryLadderDecisions: ['learningVoidId', 'learningVoids'],
  learnMasteryLadderDependencies: ['learningVoidId', 'learningVoids'],
  learnMasteryLadderRecords: ['learningVoidId', 'learningVoids'],
  learnReviewClockEvents: ['reviewItemId', 'reviewItems'],
  learnReviewClocks: ['reviewItemId', 'reviewItems'],
  learnReadinessSnapshotSources: ['learningVoidId', 'learningVoids'],
  learnReadinessSnapshots: ['learningVoidId', 'learningVoids'],
  learnResponseBodies: ['learningVoidId', 'learningVoids'],
  learnResponseCommandReceipts: ['learningVoidId', 'learningVoids'],
  learnResponseEvidenceLinks: ['dependency.folderId', 'folders'],
  learnResponseIntegrityEvents: ['learningVoidId', 'learningVoids'],
  learnResponseSlots: ['learningVoidId', 'learningVoids'],
  learnResponses: ['learningVoidId', 'learningVoids'],
  learnRevisionHandoffReceipts: ['learningVoidId', 'learningVoids'],
  learnScoringExecutions: ['learningVoidId', 'learningVoids'],
  learnSeparationProofs: ['pilotSpaceId', 'learningVoids'],
  learnSessionStates: ['sessionId', 'studySessions'],
  learnSessionTutorTurns: ['studySessionId', 'studySessions'],
  learnSessionWorkingState: ['studySessionId', 'studySessions'],
  learnSubjectPortfolioProfiles: ['learningVoidId', 'learningVoids'],
  learnMisconceptionResolutions: ['objectiveId', 'learnObjectives'],
  learnM4ConceptLabCache: ['learningVoidId', 'learningVoids'],
  learnM4MaintenanceDrillStates: ['learningVoidId', 'learningVoids'],
  learnM4MultimodalArtifacts: ['learningVoidId', 'learningVoids'],
  learnM4PhaseFDeliveredExposures: ['learningVoidId', 'learningVoids'],
  learnM4PhaseFMilestoneAssignments: ['learningVoidId', 'learningVoids'],
  learnM4PhaseFNextMoveDecisions: ['learningVoidId', 'learningVoids'],
  learnM5CapstoneArtifacts: ['learningVoidId', 'learningVoids'],
  learnM5CapstoneAwards: ['learningVoidId', 'learningVoids'],
  learnM5CapstoneLocalReceipts: ['learningVoidId', 'learningVoids'],
  learnM5CompetenceLinks: ['learningVoidId', 'learningVoids'],
  learnSourceCommandReceipts: ['learningVoidId', 'learningVoids'],
  learnSourceExcerpts: ['sourceSnapshotId', 'learnSourceSnapshots'],
  learnSourceFetchLeases: ['learningVoidId', 'learningVoids'],
  learnSourceFetchRateEvents: ['learningVoidId', 'learningVoids'],
  learnSourceIdentities: ['learningVoidId', 'learningVoids'],
  learnSourceSnapshots: ['folderId', 'folders'],
  learnVoidReplacementGuards: ['learningVoidId', 'learningVoids'],
  learningThreadActivities: ['learningVoidId', 'learningVoids'],
  learningThreadArtifacts: ['threadId', 'learningThreads'],
  learningThreadContributions: ['threadId', 'learningThreads'],
  learningThreadPreferences: ['threadId', 'learningThreads'],
  learningThreadPromotionProposals: ['learningVoidId', 'learningVoids'],
  learningThreads: ['sourceScope.sourceId', 'folders'],
  masteryAttempts: ['measurementStorage.scope.learningVoidId', 'learningVoids'],
  masteryRecords: ['lastAttemptId', 'masteryAttempts'],
  messages: ['conversationId', 'conversations'],
  pendingCleanup: ['documentId', 'documents'],
  phaseGSearchReservations: ['learningVoidId', 'learningVoids'],
  phaseGSnapshotRightsKeys: ['sourceSnapshotId', 'learnSourceSnapshots'],
  quizAnswerAssessments: ['questionSnapshot.sourceDocumentId', 'documents'],
  quizAttempts: ['quizId', 'quizzes'],
  quizQuestions: ['quizId', 'quizzes'],
  quizzes: ['folderId', 'folders'],
  reminderPolicies: ['learningVoidId', 'learningVoids'],
  reviewItems: ['courseId', 'courses'],
  searchQuotaBuckets: ['learningVoidId', 'learningVoids'],
  searchReservations: ['learningVoidId', 'learningVoids'],
  sessionContent: ['pilotSpaceId', 'learningVoids'],
  sessionContentBlocks: ['sessionContentId', 'sessionContent'],
  sessionContentClaims: ['sessionContentId', 'sessionContent'],
  studyPlanRevisions: ['learningVoidId', 'learningVoids'],
  studyPlans: ['learningVoidId', 'learningVoids'],
  studySessionRetrievalObjectives: ['objectiveId', 'learnObjectives'],
  studySessions: ['studyPlanRevisionId', 'studyPlanRevisions'],
  tasks: ['folderId', 'folders'],
  learnPilotAccessLosses: ['learningVoidId', 'learningVoids'],
  learnPilotCanvasManifestEvents: ['learningVoidId', 'learningVoids'],
} satisfies Partial<Record<TableNames, [string, TableNames]>>

const secondaryRetirementFixtures = {
  courseSections: [
    { path: 'contentBlocks.entityId', target: 'quizzes' },
  ],
  courseSourceDocs: [
    { path: 'courseId', target: 'courses' },
    { path: 'documentId', target: 'documents' },
  ],
  flashcardRoomCards: [
    { path: 'metadata.source.documentId', target: 'documents' },
  ],
  learnAssessmentOpportunities: [
    { path: 'purpose.clock.anchorEventId', target: 'learnResponses', values: { 'purpose.clock.anchorKind': 'sealed_cold' } },
    { path: 'pilotDeliverySessionId', target: 'studySessions' },
  ],
  learnJobs: [
  ],
  learnMeasurementAssignments: [
    { path: 'anchorEventId', target: 'learnResponses', values: { anchorKind: 'sealed_cold' } },
  ],
  learnMeasurementFamilies: [
    { path: 'pilotSpaceId', target: 'learningVoids' },
  ],
  learnMeasurementReportRows: [
    { path: 'snapshot.learningVoidId', target: 'learningVoids' },
  ],
  learningThreadContributions: [
    { path: 'sourceIdentity', target: 'messages', fields: { sourceFeature: 'chat' } },
    { path: 'sourceIdentity', target: 'quizzes', fields: { sourceFeature: 'quiz' } },
    { path: 'sourceIdentity', target: 'flashcardRoomVersions', fields: { sourceFeature: 'flashcards' } },
    { path: 'sourceIdentity', target: 'audioOverviews', fields: { sourceFeature: 'podcast' } },
    { path: 'sourceIdentity', target: 'documents', fields: { sourceFeature: 'documents' } },
  ],
  messages: [
    { path: 'helpScope.references.id', target: 'folders' },
    { path: 'helpScope.references.id', target: 'documents' },
    { path: 'interjectionContext.overviewId', target: 'audioOverviews' },
  ],
  pendingCleanup: [
    { path: 'documentId', target: 'audioOverviewAudioArtifacts', prefix: 'audio-artifact:' },
    { path: 'documentId', target: 'audioOverviewInterjections', prefix: 'audio-interjection-turn:' },
    { path: 'documentId', target: 'audioOverviewInterjectionsV2', prefix: 'audio-interjection:', fields: { r2Key: 'fixture/retirement/interjection-v2.mp3' } },
    { path: 'documentId', target: 'audioOverviewJobTurns', prefix: 'audio-job-turn:' },
    { path: 'documentId', target: 'audioOverviewUploadClaims', prefix: 'audio-upload:' },
  ],
  quizQuestions: [
    { path: 'sourceDocumentId', target: 'documents' },
  ],
  tasks: [
    { path: 'result.documentId', target: 'documents' },
    { path: 'result.courseId', target: 'courses' },
    { path: 'result.sectionId', target: 'courseSections' },
    { path: 'result.quizId', target: 'quizzes' },
    { path: 'result.roomId', target: 'flashcardRooms' },
    { path: 'result.roomId', target: 'audioOverviewRooms' },
    { path: 'result.versionId', target: 'flashcardRoomVersions' },
    { path: 'result.overviewId', target: 'audioOverviews' },
    { path: 'result.episodeId', target: 'audioOverviewEpisodes' },
    { path: 'result.finalArtifactId', target: 'audioOverviewAudioArtifacts' },
  ],
} satisfies Partial<Record<TableNames, (Input & { fields?: Record<string, Value>, prefix?: string })[]>>

test('the retirement classifier follows schema-declared IDs outside the primary fixture links', () => {
  const expectedTables = new Set([...Object.keys(retirementFixtures), 'folders', 'learningVoids', 'learnPilotFolderTombstones', 'learnPilotRetirementRows'])
  for (const [table, definition] of Object.entries(schema.tables)) {
    const validator = definition.validator.json as ArgValidator
    for (const field of validatorPaths(validator, '', { path: '', target: '' })) {
      if (!expectedTables.has(field.target) || table === 'folders' && field.path.startsWith('referenceScope.')
        || table === 'searchQuotaBuckets' && field.path !== 'learningVoidId'
        || table === 'users' && (field.path === 'pilotLearningVoidId' || field.path.startsWith('activeTodayAdmissions.'))
        || table === 'learnMeasurementSourceWatermarks' && field.path === 'todayLedgerId') continue
      const id = fixtureId(field.target, true)
      const row = testArguments(validator, { ...field, id }, new Set(), '', true)
      expect([...retirementReferences(table, row)], `${table}.${field.path}`).toContainEqual({ table: field.target, id })
      expect(retirementTablePolicy[table], table).toBeDefined()
    }
  }
})

async function seedInventoryRoots(ctx: Pick<MutationCtx, 'db'>, userId: string, now: number) {
  const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot', documentCount: 0 })
  const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Pilot Void', pilotScoped: true, status: 'draft', revision: 1, createdAt: now, updatedAt: now })
  await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
  const ownerId = await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Pilot owner', hasPilotAuthority: true, hasPilotContentIds: true })
  const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, pilotScoped: true, revision: 1, createdAt: now })
  const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId, pilotScoped: true,
    revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
  const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, pilotScoped: true, order: 0, title: 'Equal Groups', depth: 'working' })
  const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId, objectiveId, creationKey: 'activation-inventory' })
  const rootMembers = []
  for (const [table, rowId] of [['folders', folderId], ['learningVoids', learningVoidId], ['learnBlueprints', blueprintId],
    ['learnBlueprintRevisions', blueprintRevisionId], ['learnObjectives', objectiveId]] as const) {
    rootMembers.push(await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false }))
    await ctx.db.insert('learnPilotContentIds', { userId, rowId })
  }
  return { folderId, learningVoidId, blueprintId, blueprintRevisionId, objectiveId, markerId, rootMembers, ownerId }
}

test('activation validates the active revision against every pilot root and its live membership', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|current-revision'
  const { markerId, revisionId, membershipId, registeredId, fields, otherVoidId, otherBlueprintId, ownerId } = await t.run(async ctx => {
    const now = Date.now()
    const roots = await seedInventoryRoots(ctx, userId, now)
    const other = await seedInventoryRoots(ctx, 'https://inventory.example|foreign-revision', now)
    const fields = { userId, learningVoidId: roots.learningVoidId, blueprintId: roots.blueprintId, pilotScoped: true as const,
      revision: 2, recordRevision: 1, status: 'active' as const, createdAt: now, updatedAt: now }
    const revisionId = await ctx.db.insert('learnBlueprintRevisions', fields)
    await ctx.db.patch(roots.learningVoidId, { activeBlueprintRevisionId: revisionId })
    const membershipId = await ctx.db.insert('learnPilotRetirementRows', { markerId: roots.markerId, table: 'learnBlueprintRevisions', rowId: revisionId, deleted: false })
    const registeredId = await ctx.db.insert('learnPilotContentIds', { userId, rowId: revisionId })
    return { markerId: roots.markerId, revisionId, membershipId, registeredId, fields, otherVoidId: other.learningVoidId, otherBlueprintId: other.blueprintId, ownerId: roots.ownerId }
  })
  const read = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex: 0, cursor: null })
  expect(await read()).toMatchObject({ unresolvedRows: 0 })
  await t.run(ctx => ctx.db.patch(ownerId, { hasPilotAuthority: undefined }))
  await expect(read()).rejects.toThrow('Pilot inventory scope tags conflict')
  await t.run(ctx => ctx.db.patch(ownerId, { hasPilotAuthority: true }))
  for (const update of [{ userId: 'https://inventory.example|foreign-revision' }, { learningVoidId: otherVoidId }, { blueprintId: otherBlueprintId }]) {
    await t.run(ctx => ctx.db.patch(revisionId, { ...fields, ...update }))
    await expect(read()).rejects.toThrow('Pilot inventory active blueprint revision conflicts with roots')
  }
  await t.run(async ctx => {
    await ctx.db.patch(revisionId, fields)
    await ctx.db.patch(membershipId, { deleted: true })
  })
  await expect(read()).rejects.toThrow('Pilot inventory root membership incomplete')
  await t.run(ctx => ctx.db.delete(membershipId))
  await expect(read()).rejects.toThrow('Pilot inventory root membership incomplete')
  await t.run(async ctx => {
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'learnBlueprintRevisions', rowId: revisionId, deleted: false })
    await ctx.db.delete(registeredId)
  })
  await expect(read()).rejects.toThrow('Pilot inventory root content registry incomplete')
})

test('activation validates sealed responses and enrollment keys on assignments and delayed clocks', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const table = 'learnMeasurementAssignments'
  const { path, target, values } = secondaryRetirementFixtures[table][0]!
  const { markerId, assignmentId, assignmentKey, opportunityId, factId, responseId, anchorAt } = await t.run(async ctx => {
    const userId = 'https://inventory.example|sealed-anchor'
    const fixture = await seedMeasurementStorage(ctx, userId)
    const { learningVoidId, objectiveId, blueprintRevisionId } = fixture.scope
    const { blueprintId } = (await ctx.db.get(blueprintRevisionId))!
    await ctx.db.patch(fixture.folderId, { pilotSpaceId: learningVoidId })
    await ctx.db.patch(learningVoidId, { pilotScoped: true })
    await ctx.db.insert('users', { tokenIdentifier: userId, name: 'Pilot owner', hasPilotAuthority: true, hasPilotContentIds: true })
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId: fixture.folderId, learningVoidId, objectiveId, creationKey: 'inventory-anchor' })
    const assignmentId = fixture.rows[table]
    const assignment = (await ctx.db.get(assignmentId))!
    const opportunityId = fixture.rows.learnAssessmentOpportunities
    const factId = fixture.rows.learnMeasurementReportFacts
    const responseId = fixture.rows[target]
    for (const [kind, rowId] of [['folders', fixture.folderId], ['learningVoids', learningVoidId], ['learnObjectives', objectiveId],
      ['learnBlueprintRevisions', blueprintRevisionId], ['learnBlueprints', blueprintId], [table, assignmentId], [target, responseId],
      ['learnAssessmentOpportunities', opportunityId], ['learnMeasurementReportFacts', factId]]) {
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: kind!, rowId: rowId!, deleted: false })
      await ctx.db.insert('learnPilotContentIds', { userId, rowId: rowId! })
    }
    await ctx.db.patch(assignmentId, { ...values, [path]: responseId, anchorAt: fixture.base.createdAt })
    return { markerId, assignmentId, assignmentKey: assignment.assignmentKey, opportunityId, factId, responseId, anchorAt: fixture.base.createdAt }
  })
  const read = (kind: TableNames = table) => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, {
    markerId, tableIndex: Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === kind), cursor: null,
  })
  expect(await read()).toMatchObject({ rowsChecked: 1, unresolvedRows: 0 })
  await t.run(ctx => ctx.db.delete(responseId))
  expect(await read()).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
  await t.run(ctx => ctx.db.patch(assignmentId, { anchorEventId: 'malformed-response-id' }))
  expect(await read()).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
  await t.run(ctx => ctx.db.patch(assignmentId, { anchorKind: 'enrollment', anchorEventId: responseId }))
  expect(await read()).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
  await t.run(ctx => ctx.db.patch(assignmentId, { anchorEventId: assignmentKey }))
  expect(await read()).toMatchObject({ rowsChecked: 1, unresolvedRows: 0 })

  const clock = (anchorEventId: string) => ({ protocolVersion: 'protocol.fixture', schedulingPolicyVersion: 'schedule.fixture', anchorKind: 'enrollment',
    anchorEventId, anchorAt, horizonDays: 7 as const, timezone: 'America/Toronto', dueLocalDate: '2026-12-09', dueAt: anchorAt, openAt: anchorAt, closeAt: anchorAt + 1000 })
  const delay = (anchorEventId: string) => t.run(ctx => ctx.db.patch(opportunityId, { phase: 'ready', submissionId: undefined, deliveryGrantId: undefined,
    purpose: { kind: 'measurement_delayed', assignmentId, horizonDays: 7, clock: clock(anchorEventId) } }))
  await delay('other-assignment-key')
  expect(await read('learnAssessmentOpportunities')).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
  await delay(assignmentKey)
  expect(await read('learnAssessmentOpportunities')).toMatchObject({ rowsChecked: 1, unresolvedRows: 0 })

  const fact = (anchorEventId: string) => t.run(ctx => ctx.db.patch(factId, { fact: { kind: 'opportunity', assessmentOpportunityId: opportunityId,
    recordRevision: 1, status: 'eligible', dueAt: anchorAt, closeAt: anchorAt + 1000, clock: clock(anchorEventId), originalSlot: true } }))
  await fact('other-assignment-key')
  expect(await read('learnMeasurementReportFacts')).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
  await fact(assignmentKey)
  expect(await read('learnMeasurementReportFacts')).toMatchObject({ rowsChecked: 1, unresolvedRows: 0 })
})

test('ordinary saved scopes and document ingestion links remain ordinary after deletion and expiry', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const pilotOwner = 'https://inventory.example|pilot-with-stale-ordinary-scope'
    const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, pilotOwner, Date.now()))
    const owner = t.withIdentity({ tokenIdentifier: 'https://inventory.example|ordinary-stale-scope' })
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary folder' })
    const id = await owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'Ordinary reference.md', text: 'Ordinary reference' })
    expect(await owner.mutation(api.folders.setReferenceScope, { folderId, scope: { fileIds: [id] } })).toEqual({ cleared: false })
    await owner.mutation(api.documents.deleteDocument, { id })
    const read = (table: TableNames) => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, cursor: null,
      tableIndex: Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === table),
    })
    expect(await t.run(ctx => ctx.db.get(folderId))).toMatchObject({ referenceScope: { fileIds: [id] } })
    expect(await t.run(ctx => ctx.db.get(id))).toBeNull()
    expect(await read('folders')).toMatchObject({ rowsChecked: 2, unresolvedRows: 0, matches: { savedScopes: 0 } })

    const learner = t.withIdentity({ tokenIdentifier: pilotOwner })
    const ordinaryFolderId = await learner.mutation(api.folders.createFolder, { name: 'Pilot owner’s ordinary folder' })
    const saved = await learner.mutation(api.documents.createDocumentFromText, { folderId: ordinaryFolderId, filename: 'Saved reference.md', text: 'Saved reference' })
    await learner.mutation(api.folders.setReferenceScope, { folderId: ordinaryFolderId, scope: { fileIds: [saved] } })
    await learner.mutation(api.documents.deleteDocument, { id: saved })
    expect(await t.run(ctx => ctx.db.get(ordinaryFolderId))).toMatchObject({ referenceScope: { fileIds: [saved] } })
    expect(await read('folders')).toMatchObject({ rowsChecked: 3, unresolvedRows: 0, matches: { savedScopes: 0 } })
    const retained = await learner.mutation(api.documents.createDocumentFromText, { folderId: ordinaryFolderId, filename: 'Ordinary note.md', text: 'Ordinary note' })
    const taskId = (await t.run(ctx => ctx.db.get(retained)))!.taskId!
    await t.mutation(internal.tasks.complete, { taskId })
    vi.setSystemTime(Date.now() + 2 * 86_400_000)
    await t.mutation(internal.tasks.cleanupTerminalTasks, {})
    expect(await t.run(ctx => ctx.db.get(taskId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(retained))).toMatchObject({ taskId })
    expect(await read('documents')).toMatchObject({ rowsChecked: 1, unresolvedRows: 0 })
  }
  finally { vi.useRealTimers() }
})

test.each(['quiz', 'course'] as const)('activation accepts the retained source ID of an ordinary %s after document deletion', async kind => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, 'https://inventory.example|source-pilot', Date.now()))
    const userId = 'https://inventory.example|source-owner'
    const owner = t.withIdentity({ tokenIdentifier: userId })
    await owner.mutation(api.users.upsertUser, {})
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary sources' })
    const documentId = await owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'Lesson.md', text: 'Ordinary source' })
    await t.mutation(internal.documents.updateDocumentStatus, { id: documentId, status: 'success' })
    const quiz = kind === 'quiz' ? await owner.mutation(api.quizzes.createWithQuestions, { folderId, title: 'Ordinary quiz', questions: [{
      order: 0, question: 'What does the source cover?', type: 'free-response', correctAnswer: 'An ordinary lesson', sourceDocumentId: documentId,
    }] }) : null
    const course = kind === 'course' ? await owner.mutation(api.courses.create, {
      sourceType: 'folder', folderId, title: 'Ordinary course', documentIds: [documentId],
    }) : null
    await owner.mutation(api.documents.deleteDocument, { id: documentId })
    await t.mutation(internal.learnV2Retention.purgeFolderDocumentSources, { userId, documentId })
    expect(await t.run(ctx => ctx.db.get(documentId))).toBeNull()
    if (quiz) expect(await t.run(ctx => ctx.db.query('quizQuestions')
      .withIndex('by_quizId', q => q.eq('quizId', quiz.quizId)).collect())).toMatchObject([{ sourceDocumentId: documentId }])
    if (course) expect(await t.run(ctx => ctx.db.query('courseSourceDocs')
      .withIndex('by_courseId', q => q.eq('courseId', course.courseId)).unique())).toMatchObject({ documentId })
    const table = kind === 'quiz' ? 'quizQuestions' : 'courseSourceDocs'
    const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === table)
    await expect(t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null }))
      .resolves.toMatchObject({ rowsChecked: 1, unresolvedRows: 0, matches: { classicOrForeignRows: 0 } })
  } finally {
    vi.useRealTimers()
  }
})

test('activation uses the content registry for every independently classified missing reference shape', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const pilotOwner = 'https://inventory.example|registry-pilot'
  const userId = 'https://inventory.example|registry-ordinary'
  const activeInventoryTables = new Set<TableNames>(activationInventoryTables)
  const shapes: Array<Input & { table: TableNames, prefix?: string, fields?: Record<string, Value> }> = [
    ...Object.entries(retirementFixtures)
      .filter(([table]) => activeInventoryTables.has(table as TableNames))
      .map(([table, [path, target]]) => ({ table: table as TableNames, path, target })),
    ...Object.entries(secondaryRetirementFixtures).flatMap(([table, shapes]) => shapes.map(shape => ({ table: table as TableNames, ...shape }))),
    { table: 'folders', path: 'parentId', target: 'folders' },
    { table: 'folders', path: 'referenceScope.folderIds', target: 'folders' },
    { table: 'folders', path: 'referenceScope.fileIds', target: 'documents' },
    { table: 'learningVoids', path: 'folderId', target: 'folders' },
  ]
  const rootTables = new Set(['folders', 'learningVoids', 'learnBlueprints', 'learnBlueprintRevisions', 'learnObjectives'])
  const { markerId, counts } = await t.run(async ctx => {
    const roots = await seedInventoryRoots(ctx, pilotOwner, Date.now())
    const counts = new Map<TableNames, number>()
    for (const { table, prefix = '', fields, ...shape } of shapes) {
      const id = prefix + fixtureId(shape.target, true)
      const used = new Set<string>()
      const row = testArguments(schema.tables[table].validator.json as ArgValidator, { ...shape, id }, used, '', true) as Record<string, Value>
      expect(used.has(shape.path), `${table}.${shape.path}`).toBe(true)
      if (table !== 'attemptAnswers') row.userId = userId
      await ctx.db.insert(table, { ...row, ...fields } as never)
      counts.set(table, (counts.get(table) ?? 0) + 1)
    }
    return { markerId: roots.markerId, counts: [...counts] }
  })
  const tables = activationInventoryTables
  const read = async (table: TableNames) => {
    const tableIndex = tables.indexOf(table)
    let next: InventoryNext = { tableIndex, cursor: null }
    let rowsChecked = 0, unresolvedRows = 0
    for (let page = 0; next?.tableIndex === tableIndex && page < 12; page++) {
      const result = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...next })
      rowsChecked += result.rowsChecked
      unresolvedRows += result.unresolvedRows
      next = result.next
    }
    expect(next?.tableIndex, table).not.toBe(tableIndex)
    return { rowsChecked, unresolvedRows }
  }
  for (const [table, count] of counts) {
    expect(await read(table), table).toMatchObject({ rowsChecked: count + Number(rootTables.has(table)), unresolvedRows: 0 })
  }
  await t.run(async ctx => {
    for (const target of new Set(shapes.map(shape => shape.target)))
      await ctx.db.insert('learnPilotContentIds', { userId: pilotOwner, rowId: fixtureId(target, true) })
  })
  for (const [table, count] of counts) {
    expect(await read(table), table).toMatchObject({ rowsChecked: Number(rootTables.has(table)), unresolvedRows: count })
  }
})

test('activation checks pending document cleanup after deletion and failed ingestion', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const pilotOwner = 'https://inventory.example|pilot-with-ordinary-cleanup'
    const otherOwner = 'https://inventory.example|ordinary-cleanup'
    const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, pilotOwner, Date.now()))
    for (const userId of [pilotOwner, otherOwner]) {
      const owner = t.withIdentity({ tokenIdentifier: userId })
      const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary cleanup' })
      const id = await owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'ordinary.txt', text: 'Ordinary content' })
      await t.run(ctx => ctx.db.patch(id, { r2Key: 'ordinary-cleanup-fixture' }))
      await owner.mutation(api.documents.deleteDocument, { id })
      await t.run(async ctx => {
        expect(await ctx.db.get(id)).toBeNull()
        const rows = await ctx.db.query('pendingCleanup').withIndex('by_userId', q => q.eq('userId', userId)).take(3)
        expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ documentId: id, kind: 'r2' })]))
        for (const row of rows) expect(row).not.toHaveProperty('ordinaryDocument')
      })
    }
    const owner = t.withIdentity({ tokenIdentifier: pilotOwner })
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Failed ingestion' })
    const failedId = await owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'failed.txt', text: 'Ordinary content' })
    await t.run(ctx => ctx.db.patch(failedId, { status: 'failed' }))
    await t.mutation(internal.documents.enqueueFailedDocumentCleanup, { userId: pilotOwner, documentId: failedId,
      retryR2: true, retryAiSearch: false, r2Key: 'failed-ingestion-cleanup-fixture',
    })
    await t.mutation(internal.documents.removeFailedDocument, { id: failedId })
    expect(await t.run(ctx => ctx.db.get(failedId))).toBeNull()
    const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === 'pendingCleanup')
    const inventory = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null })
    expect(await inventory()).toMatchObject({ unresolvedRows: 0, matches: { cleanupReferences: 0 } })
    await t.run(async ctx => {
      const row = (await ctx.db.query('pendingCleanup').withIndex('by_userId', q => q.eq('userId', pilotOwner)).first())!
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'documents', rowId: row.documentId, deleted: false })
    })
    const flagged = await inventory()
    expect(flagged.unresolvedRows).toBe(0)
    expect(flagged.matches.cleanupReferences).toBeGreaterThan(0)
  }
  finally { vi.useRealTimers() }
})

test('activation resumes through an ordinary saved scope that exceeds one read page', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, 'https://inventory.example|pilot-with-wide-ordinary-scope', Date.now()))
  const userId = 'https://inventory.example|wide-ordinary-scope'
  const owner = t.withIdentity({ tokenIdentifier: userId })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary scope' })
  const folderIds = await t.run(async ctx => {
    const ids: Id<'folders'>[] = []
    for (let index = 0; index < 300; index++) ids.push(await ctx.db.insert('folders', { userId, documentCount: 0, name: `Reference ${index}` }))
    return ids
  })
  expect(await owner.mutation(api.folders.setReferenceScope, { folderId, scope: { folderIds } })).toEqual({ cleared: false })
  const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === 'folders')
  let next: InventoryNext = { tableIndex, cursor: null }
  let checked = 0
  let resumedWithinRow = false
  for (let page = 0; page < 64 && next?.tableIndex === tableIndex; page++) {
    const result = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...next })
    expect(result).toMatchObject({ table: 'folders', unresolvedRows: 0, matches: { savedScopes: 0 } })
    expect(result.next).not.toEqual(next)
    checked += result.rowsChecked
    resumedWithinRow ||= !!result.next?.cursor && typeof result.next.cursor === 'object'
    next = result.next
  }
  expect(resumedWithinRow).toBe(true)
  expect(checked).toBe(folderIds.length + 2)
  expect(next?.tableIndex).toBe(tableIndex + 1)
})

test.each([[4094, 8], [4094, 5906]])('activation covers %i selected ordinary folders and %i ancestors', async (selected, ancestors) => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, 'https://inventory.example|large-ordinary-scope-pilot', Date.now()))
  const userId = 'https://inventory.example|large-ordinary-scope'
  const owner = t.withIdentity({ tokenIdentifier: userId })
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Ordinary scope' })
  const folderIds: Id<'folders'>[] = []
  for (let start = 0; start < selected; start += 512) {
    const ids = await t.run(async ctx => {
      const rows: Id<'folders'>[] = []
      const insert = (name: string, parentId?: Id<'folders'>) => ctx.db.insert('folders', { userId, documentCount: 0, name, parentId })
      for (let index = start; index < Math.min(start + 512, selected); index++) {
        const ancestor = index < ancestors - selected ? await insert('Ancestor') : undefined
        const parent = index < ancestors ? await insert('Parent', ancestor) : undefined
        rows.push(await insert('Reference', parent))
      }
      return rows
    })
    folderIds.push(...ids)
  }
  await t.run(ctx => ctx.db.patch(folderId, { referenceScope: { folderIds, fileIds: [] } }))
  const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === 'folders')
  let next: InventoryNext = { tableIndex, cursor: null }
  for (let page = 0; page < 128 && next?.tableIndex === tableIndex; page++) {
    const result = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...next })
    expect(result).toMatchObject({ table: 'folders', unresolvedRows: 0, matches: { savedScopes: 0 } })
    expect(result.next).not.toEqual(next)
    next = result.next
    if (result.rowsChecked >= 7) break
  }
  expect(typeof next?.cursor).toBe('string')
}, 60000)

async function inventoryPlanHistory(revisions: number, sessionOwner = 'https://inventory.example|long-plan-history', precedingSessions = 0, trailingSessions = 0) {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|long-plan-history'
  const now = Date.now()
  const { markerId, learningVoidId, studyPlanId, objectiveId } = await t.run(async ctx => {
    const { markerId } = await seedInventoryRoots(ctx, 'https://inventory.example|long-plan-history-pilot', now)
    const folderId = await ctx.db.insert('folders', { userId, name: 'Ordinary plan', documentCount: 0 })
    const learningVoidId = await ctx.db.insert('learningVoids', { userId, folderId, title: 'Ordinary Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    const studyPlanId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, learningVoidId, blueprintId,
      revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Ordinary objective', depth: 'working' })
    return { markerId, learningVoidId, studyPlanId, objectiveId }
  })
  let parentRevisionId: Id<'studyPlanRevisions'> | undefined
  for (let start = 1; start <= revisions; start += 500) {
    parentRevisionId = await t.run(async ctx => {
      let previous = parentRevisionId
      for (let revision = start; revision <= Math.min(start + 499, revisions); revision++) previous = await ctx.db.insert('studyPlanRevisions', {
        userId, studyPlanId, learningVoidId, revision, status: 'superseded', createdAt: now, parentRevisionId: previous,
      })
      return previous
    })
  }
  await t.run(async ctx => {
    const fields = { userId: sessionOwner, primaryObjectiveId: objectiveId, status: 'planned', revision: 1, scheduledStartAt: now, placementKind: 'learning' } as const
    const oldest = (await ctx.db.query('studyPlanRevisions').withIndex('by_userId_and_studyPlanId_and_revision', q =>
      q.eq('userId', userId).eq('studyPlanId', studyPlanId)).first())!
    for (let i = 0; i < precedingSessions; i++) await ctx.db.insert('studySessions', { ...fields, studyPlanRevisionId: oldest._id })
    await ctx.db.insert('studySessions', { ...fields, studyPlanRevisionId: parentRevisionId! })
    for (let i = 0; i < trailingSessions; i++) await ctx.db.insert('studySessions', { ...fields, studyPlanRevisionId: oldest._id })
  })
  const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === 'studySessions')
  const read = (position: InventoryNext = { tableIndex, cursor: null }) => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...position })
  const frames = () => t.run(ctx => ctx.db.query('learnPilotInventoryFrontiers').withIndex('by_markerId_and_walkId_and_depth', q =>
    q.eq('markerId', markerId)).take(128))
  return { t, read, frames, tableIndex, userId }
}

test('activation walks a 10,001-revision ordinary plan history with a bounded continuation', async () => {
  const { read, frames, tableIndex } = await inventoryPlanHistory(10_001)
  let next: InventoryNext = { tableIndex, cursor: null }
  let checked = 0, replayed = false
  for (let page = 0; page < 250 && next?.tableIndex === tableIndex; page++) {
    const result = await read(next)
    expect(result).toMatchObject({ table: 'studySessions', unresolvedRows: 0, matches: { classicOrForeignRows: 0 } })
    expect(JSON.stringify(result.next).length).toBeLessThan(64 * 1024)
    if (!replayed && typeof next.cursor === 'object' && next.cursor?.traversal?.spill) {
      expect(await read(next)).toEqual(result)
      replayed = true
    }
    checked += result.rowsChecked
    next = result.next
  }
  expect(checked).toBe(1)
  expect(replayed).toBe(true)
  expect(next?.tableIndex).toBe(tableIndex + 1)
  expect(await frames()).toMatchObject([{ depth: 0 }])
}, 180_000)

test.each([false, true])('a spilled inventory expires at its absolute deadline before cleanup, cached=%s', async cached => {
  vi.useFakeTimers()
  try {
    const startedAt = Date.now()
    const { read, frames } = await inventoryPlanHistory(700, undefined, 8)
    const prior = await read()
    expect(prior.next?.cursor).toEqual(expect.any(String))
    const first = await read(prior.next!)
    if (!first.next || typeof first.next.cursor !== 'object' || !first.next.cursor?.traversal?.spill) throw new Error('Expected a spilled inventory walk')
    let replay = first.next
    if (cached) {
      vi.setSystemTime(startedAt + 86_400_000 - 1)
      let last = await read(replay)
      expect(last.next).not.toBeNull()
      expect(await read(replay)).toEqual(last)
      for (let page = 0; page < 10 && last.next?.tableIndex === first.next.tableIndex; page++) {
        replay = last.next
        last = await read(replay)
      }
      expect(last).toMatchObject({ rowsChecked: 1, unresolvedRows: 0, next: { tableIndex: first.next.tableIndex + 1 } })
      expect(await read(replay)).toEqual(last)
    }
    vi.setSystemTime(startedAt + 86_400_000)
    expect(await frames()).toEqual(expect.arrayContaining([expect.objectContaining({ depth: 0 })]))
    expect(await read(replay)).toMatchObject({ status: 'restart_required', reasonCode: 'walk_expired', rowsChecked: 0, unresolvedRows: 1, next: null })
  } finally { vi.useRealTimers() }
}, 30_000)

test.each([0, 8])('inventory continuations preserve the spill deadline after traversal with %s trailing rows', async trailingRows => {
  vi.useFakeTimers()
  try {
    const startedAt = Date.now()
    const { read, tableIndex } = await inventoryPlanHistory(700, undefined, 0, trailingRows)
    let position: InventoryNext = { tableIndex, cursor: null }
    let page = await read(position)
    expect(page.next?.cursor).toMatchObject({ traversal: { spill: { walkId: expect.any(String) } } })
    for (let batch = 0; batch < 10 && page.rowsChecked === 0; batch++) {
      position = page.next!
      page = await read(position)
    }
    expect(page).toMatchObject({ rowsChecked: trailingRows ? 8 : 1, unresolvedRows: 0,
      next: { tableIndex: trailingRows ? tableIndex : tableIndex + 1 } })
    const postSpill = page.next!
    vi.setSystemTime(startedAt + 86_400_000 - 1)
    expect(await read(position)).toEqual(page)
    const resumed = await read(postSpill)
    expect(resumed).toMatchObject({ unresolvedRows: 0 })
    vi.setSystemTime(startedAt + 86_400_000)
    for (const expired of [postSpill, resumed.next!]) await expect(read(expired)).resolves.toMatchObject({
      status: 'restart_required', reasonCode: 'walk_expired', rowsChecked: 0, unresolvedRows: 1, next: null,
    })
  } finally { vi.useRealTimers() }
}, 30_000)

test('deleting the owner of spilled references drains the cross-account walk before completion', async () => {
  vi.useFakeTimers()
  for (const key of ['CF_ACCOUNT_ID', 'CLOUDFLARE_AI_SEARCH_INSTANCE', 'CLOUDFLARE_AI_SEARCH_TOKEN', 'R2_BUCKET_NAME']) vi.stubEnv(key, 'inventory-test')
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ success: true, result: [] })))
  try {
    const sessionOwner = 'https://inventory.example|cross-account-session'
    const { t, read, frames, userId } = await inventoryPlanHistory(700, sessionOwner)
    const first = await read()
    expect(first.next).not.toBeNull()
    const spilled = (await frames()).filter(frame => frame.depth > 0)
    expect(spilled.some(frame => frame.targetKey?.startsWith('studyPlanRevisions:'))).toBe(true)
    const references = () => t.run(ctx => ctx.db.query('learnPilotInventoryWalkOwners').take(8))
    expect((await references()).map(row => row.userId)).toEqual(expect.arrayContaining([userId, sessionOwner]))
    await t.mutation(internal.accountDeletion.beginAccountDeletionForAuthUser, { userId })
    await t.action(internal.accountDeletion.drainPendingCleanup, { userId })
    let sawInvalidation = false
    for (let batch = 0; batch < 400; batch++) {
      const state = await t.query(internal.accountDeletion.getDeletionTombstone, { userId })
      if (state?.phase === 'complete') break
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
      if (state?.phase === 'waitingExternal' && !sawInvalidation && (await frames()).length) {
        expect(await read(first.next!)).toMatchObject({ status: 'restart_required', reasonCode: 'walk_unavailable' })
        sawInvalidation = true
      }
    }
    expect(await t.query(internal.accountDeletion.getDeletionTombstone, { userId })).toMatchObject({ phase: 'complete' })
    expect(sawInvalidation).toBe(true)
    expect(await frames()).toEqual([])
    expect(await references()).toEqual([])
    expect(await read(first.next!)).toMatchObject({ status: 'restart_required', rowsChecked: 0, unresolvedRows: 1, next: null })
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers() }
}, 30_000)

test('activation holds a missing or foreign content registration for any membership', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|membership-registry'
  const { markerId, rowId } = await t.run(async ctx => {
    const { markerId, learningVoidId } = await seedInventoryRoots(ctx, userId, Date.now())
    const rowId = await ctx.db.insert('studyPlans', { userId, learningVoidId, revision: 1, createdAt: Date.now() })
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'studyPlans', rowId, deleted: false })
    await ctx.db.delete(rowId)
    return { markerId, rowId }
  })
  const tableIndex = activationInventoryTables.indexOf('learnPilotRetirementRows')
  const read = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null })
  const hold = { table: 'learnPilotRetirementRows', unresolvedRows: 1, rowsChecked: 5, next: null }
  expect(await read()).toMatchObject(hold)
  const registryId = await t.run(ctx => ctx.db.insert('learnPilotContentIds', { userId: 'https://inventory.example|other-owner', rowId }))
  expect(await read()).toMatchObject(hold)
  await t.run(ctx => ctx.db.patch(registryId, { userId }))
  expect(await read()).toMatchObject({ unresolvedRows: 0, rowsChecked: 6, next: null })
})

test('activation checks ordinary audio sources without loading their completed ingestion results', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|audio-owner'
  const owner = t.withIdentity({ tokenIdentifier: userId })
  const jobSecret = 'inventory-audio-signing-fixture'
  vi.stubEnv('AUDIO_OVERVIEW_JOB_SECRET', jobSecret)
  try {
    await owner.mutation(api.users.upsertUser, {})
    const { markerId, pilotFolderId, folderId, roomId, firstIngestion } = await t.run(async ctx => {
      const now = Date.now(), contentHash = 'a'.repeat(64), result = 'x'.repeat(950 * 1024)
      const { markerId, folderId: pilotFolderId } = await seedInventoryRoots(ctx, 'https://inventory.example|audio-pilot', now)
      const folderId = await ctx.db.insert('folders', { userId, name: 'Audio sources', documentCount: 12 })
      const roomId = await ctx.db.insert('audioOverviewRooms', { userId, folderId, title: 'Audio', createdAt: now, updatedAt: now })
      const ingestionTasks: Id<'tasks'>[] = []
      for (let index = 0; index < 12; index++) {
        const taskId = await ctx.db.insert('tasks', { userId, folderId, type: 'document-ingestion', title: 'Source ingestion',
          status: 'completed', result, createdAt: now, updatedAt: now, completedAt: now })
        ingestionTasks.push(taskId)
        await ctx.db.insert('documents', { userId, folderId, taskId, filename: `source-${index}.md`, status: 'success',
          fileSize: 1, contentHash, sourceRevision: `sha256:${contentHash}` })
      }
      return { markerId, pilotFolderId, folderId, roomId, firstIngestion: ingestionTasks[0]! }
    })
    const idempotencyKey = 'ordinary_audio_inventory_1234'
    expect(await owner.mutation(api.audioOverviewJobs.request, { folderId, roomId, scope: { mode: 'folder' },
      preferences: { lengthMinutes: 5, complexity: 'beginner' }, voiceProfile: { hostA: 'asteria', hostB: 'orion' },
      hostNames: { hostA: 'Maya', hostB: 'Leo' }, idempotencyKey,
      capability: await deriveAudioOverviewJobCapability(jobSecret, userId, idempotencyKey) })).toMatchObject({ status: 'accepted' })
    const tables = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority')
    const tableIndex = tables.findIndex(([name]) => name === 'audioOverviewJobs')
    const { page, bytes } = await t.mutation(async ctx => {
      const page = await ctx.runMutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null })
      return { page, bytes: (await ctx.meta.getTransactionMetrics()).bytesRead.used }
    })
    expect(page).toMatchObject({ rowsChecked: 1, unresolvedRows: 0, matches: { classicOrForeignRows: 0 }, next: { tableIndex: tableIndex + 1 } })
    expect(bytes).toBeLessThan(512 * 1024)

    const taskPage = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, cursor: null,
      tableIndex: tables.findIndex(([name]) => name === 'tasks') })
    await t.run(async ctx => {
      const documentId = await ctx.db.insert('documents', { userId: 'https://inventory.example|audio-pilot', folderId: pilotFolderId,
        filename: 'legacy-pilot-document', fileSize: 1, status: 'success' })
      await ctx.db.patch(firstIngestion, { result: { documentId } })
    })
    expect((await taskPage()).matches.classicOrForeignRows).toBe(1)
    await t.run(ctx => ctx.db.patch(firstIngestion, { folderId: pilotFolderId, result: undefined }))
    expect((await taskPage()).matches.classicOrForeignRows).toBe(1)
  } finally { vi.unstubAllEnvs() }
})

test.each([null, 0, 11])('activation resumes within one transitive link with a pilot source at %s', async pilotIndex => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|wide-reference-owner'
  const markerId = await t.run(async ctx => {
    const pilot = await seedInventoryRoots(ctx, 'https://inventory.example|wide-reference-pilot', Date.now())
    const folderId = await ctx.db.insert('folders', { userId, name: 'Ordinary sources', documentCount: 12 })
    const sourceDocumentIds: Id<'documents'>[] = []
    const failureReason = 'x'.repeat(950 * 1024)
    for (let index = 0; index < 12; index++) sourceDocumentIds.push(await ctx.db.insert('documents', {
      userId, folderId: index === pilotIndex ? pilot.folderId : folderId, filename: `source-${index}.md`, status: 'failed', fileSize: 1, failureReason,
    }))
    const audioOverviewId = await ctx.db.insert('audioOverviews', { userId, folderId, title: 'Legacy audio', status: 'ready',
      voiceProfile: { hostA: 'asteria', hostB: 'orion' }, totalDurationMs: 0, turns: [], sourceDocumentIds })
    await ctx.db.insert('audioOverviewInterjections', { userId, audioOverviewId, insertedAfterTurnIndex: 0, question: 'A question', answerTurns: [] })
    return pilot.markerId
  })
  const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority')
    .findIndex(([name]) => name === 'audioOverviewInterjections')
  let next: InventoryNext = { tableIndex, cursor: null }
  let checked = 0, matches = 0, resumes = 0
  for (let index = 0; index < 8 && next?.tableIndex === tableIndex; index++) {
    const page = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...next })
    expect(page.unresolvedRows).toBe(0)
    expect(page.next).not.toEqual(next)
    if (page.next?.tableIndex === tableIndex) {
      expect(page.rowsChecked).toBe(0)
      expect(page.matches.classicOrForeignRows).toBe(0)
      resumes++
    }
    checked += page.rowsChecked
    matches += page.matches.classicOrForeignRows
    next = page.next
  }
  expect(resumes).toBeGreaterThan(0)
  expect(next?.tableIndex).toBe(tableIndex + 1)
  expect(checked).toBe(1)
  expect(matches).toBe(Number(pilotIndex !== null))
})

test.each(['studySessions', 'learnObjectiveSources', 'sessionContentBlocks'] as const)(
  'activation requires live stored targets on verified %s members', async (table) => {
    const [path, target] = retirementFixtures[table]
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const { markerId, targetId, targetMembershipId, memberId } = await t.run(async ctx => {
      const userId = 'https://inventory.example|dangling-reference'
      const now = Date.now()
      const { learningVoidId, objectiveId, markerId } = await seedInventoryRoots(ctx, userId, now)
      const tagged = { userId, pilotScoped: true as const }
      const studyPlanId = await ctx.db.insert('studyPlans', { ...tagged, learningVoidId, revision: 1, createdAt: now })
      const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { ...tagged, learningVoidId, studyPlanId, revision: 1, status: 'active', createdAt: now })
      const studySessionId = await ctx.db.insert('studySessions', { ...tagged, studyPlanRevisionId, primaryObjectiveId: objectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
      const sessionContentId = await ctx.db.insert('sessionContent', { userId, studySessionId, revision: 1, status: 'published', createdAt: now, pilotSpaceId: learningVoidId })
      const blockId = await ctx.db.insert('sessionContentBlocks', { ...tagged, sessionContentId, order: 0, kind: 'explanation' })
      const sourceIdentityId = await ctx.db.insert('learnSourceIdentities', { ...tagged, learningVoidId, origin: 'user_url', externalKey: 'inventory-source' })
      const sourceSnapshotId = await ctx.db.insert('learnSourceSnapshots', { ...tagged, learningVoidId, sourceIdentityId, revision: 1,
        status: 'user_accepted', rightsStatus: 'permitted', conflictStatus: 'clear', createdAt: now })
      const objectiveSourceId = await ctx.db.insert('learnObjectiveSources', { ...tagged, objectiveId, sourceSnapshotId, coverage: 'strong' })
      const members = { studyPlans: studyPlanId, studyPlanRevisions: studyPlanRevisionId, studySessions: studySessionId, sessionContent: sessionContentId,
        sessionContentBlocks: blockId, learnSourceIdentities: sourceIdentityId, learnSourceSnapshots: sourceSnapshotId, learnObjectiveSources: objectiveSourceId }
      const row = (await ctx.db.get(members[table]))!
      const targetId = ctx.db.normalizeId(target, String((row as Record<string, unknown>)[path]))!
      expect(targetId).toBe(members[target])
      const memberships = new Map<string, Id<'learnPilotRetirementRows'>>()
      for (const [table, rowId] of Object.entries(members)) {
        memberships.set(table, await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId, deleted: false }))
        await ctx.db.insert('learnPilotContentIds', { userId, rowId })
      }
      return { markerId, targetId, targetMembershipId: memberships.get(target)!, memberId: members[table] }
    })
    const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([name]) => name === table)
    const read = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null })
    expect(await read()).toMatchObject({ table, rowsChecked: 1, unresolvedRows: 0, matches: { classicOrForeignRows: 0, extraObjectives: 0 } })
    await t.run(ctx => ctx.db.patch(memberId, { pilotScoped: undefined }))
    expect(await read()).toMatchObject({ rowsChecked: 0, unresolvedRows: 1 })
    await t.run(ctx => ctx.db.patch(memberId, { pilotScoped: true }))
    await t.run(ctx => ctx.db.delete(target, targetId))
    const unresolved = { rowsChecked: 0, unresolvedRows: 1, matches: { classicOrForeignRows: 0, extraObjectives: 0 }, next: { tableIndex: tableIndex + 1 } }
    expect(await read()).toMatchObject(unresolved)
    await t.run(ctx => ctx.db.patch(targetMembershipId, { deleted: true }))
    expect(await read()).toMatchObject(unresolved)
  },
)

test('activation inventory covers every table and detects stored links across owners', { timeout: 30_000 }, async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  const userId = 'https://inventory.example|pilot'
  const foreign = 'https://inventory.example|foreign'
  const { folderId, markerId, ordinaryFolderId, rootMembers } = await t.run(async ctx => {
    const now = Date.now()
    const { folderId, markerId, rootMembers } = await seedInventoryRoots(ctx, userId, now)
    const ordinaryFolderId = await ctx.db.insert('folders', { userId: foreign, name: 'Ordinary', documentCount: 0 })
    for (let i = 0; i < 12; i++) await ctx.db.insert('tasks', { userId: foreign, folderId: ordinaryFolderId, type: 'quiz-generation',
      title: `Ordinary task ${i}`, status: 'pending', metadata: { payload: 'x'.repeat(600 * 1024) }, createdAt: now, updatedAt: now })
    return { folderId, markerId, ordinaryFolderId, rootMembers }
  })
  const scan = async () => {
    let next: InventoryNext = { tableIndex: 0, cursor: null }
    const rows = new Map<string, number>()
    const matches = { classicOrForeignRows: 0, chatSources: 0, contributionSources: 0, cleanupReferences: 0, savedScopes: 0, extraObjectives: 0 }
    let pages = 0
    while (next) {
      const page = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...next })
      expect(page.next).not.toEqual(next)
      expect(page.rowsChecked).toBeLessThanOrEqual(8)
      expect(page.unresolvedRows, page.table).toBe(0)
      rows.set(page.table, (rows.get(page.table) ?? 0) + page.rowsChecked)
      for (const key of Object.keys(matches) as (keyof typeof matches)[]) matches[key] += page.matches[key]
      next = page.next
      if (++pages > 256) throw new Error('Inventory failed to complete')
    }
    return { rows, matches }
  }
  const clean = await scan()
  expect([...clean.rows.keys()]).toEqual([...activationInventoryTables])
  expect(clean.rows.get('tasks')).toBe(12)
  expect(Object.values(clean.matches).every(count => count === 0)).toBe(true)

  const mismatched = await t.run(async ctx => {
    const now = Date.now()
    const { learningVoidId } = (await ctx.db.get(markerId))!
    const ordinaryScopeFolderId = await ctx.db.insert('folders', { userId, name: 'Ordinary objective', documentCount: 0 })
    const ordinaryVoidId = await ctx.db.insert('learningVoids', { userId, folderId: ordinaryScopeFolderId,
      title: 'Ordinary Void', status: 'draft', revision: 1, createdAt: now, updatedAt: now })
    const blueprintId = await ctx.db.insert('learnBlueprints', { userId, learningVoidId: ordinaryVoidId, revision: 1, createdAt: now })
    const blueprintRevisionId = await ctx.db.insert('learnBlueprintRevisions', { userId, blueprintId, learningVoidId: ordinaryVoidId,
      revision: 1, recordRevision: 1, status: 'draft', createdAt: now, updatedAt: now })
    const primaryObjectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId, order: 0, title: 'Other objective', depth: 'working' })
    const pilotScope = { userId, pilotScoped: true as const }
    const studyPlanId = await ctx.db.insert('studyPlans', { ...pilotScope, learningVoidId: learningVoidId!, revision: 1, createdAt: now })
    const studyPlanRevisionId = await ctx.db.insert('studyPlanRevisions', { ...pilotScope, studyPlanId, learningVoidId: learningVoidId!, revision: 1, status: 'active', createdAt: now })
    const session = await ctx.db.insert('studySessions', { ...pilotScope, studyPlanRevisionId, primaryObjectiveId, status: 'ready', revision: 1, scheduledStartAt: now })
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'studyPlans', rowId: studyPlanId, deleted: false })
    await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'studyPlanRevisions', rowId: studyPlanRevisionId, deleted: false })
    const membership = await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'studySessions', rowId: session, deleted: false })
    for (const rowId of [studyPlanId, studyPlanRevisionId, session]) await ctx.db.insert('learnPilotContentIds', { userId, rowId })
    return { session, membership }
  })
  expect(await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, {
    markerId, tableIndex: [...clean.rows.keys()].indexOf('studySessions'), cursor: null,
  })).toMatchObject({ rowsChecked: 1, unresolvedRows: 0, matches: { extraObjectives: 1, classicOrForeignRows: 0 } })
  await t.run(async ctx => { await ctx.db.delete(mismatched.session); await ctx.db.delete(mismatched.membership) })

  const secondObjective = await t.run(async ctx => {
    const marker = (await ctx.db.get(markerId))!
    const fixedObjective = (await ctx.db.get(marker.objectiveId!))!
    const objectiveId = await ctx.db.insert('learnObjectives', { userId, blueprintRevisionId: fixedObjective.blueprintRevisionId,
      order: 1, title: 'Extra objective', depth: 'working' })
    const membershipId = await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'learnObjectives', rowId: objectiveId, deleted: false })
    return { objectiveId, membershipId }
  })
  const readObjectives = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, {
    markerId, tableIndex: [...clean.rows.keys()].indexOf('learnObjectives'), cursor: null,
  })
  expect(await readObjectives()).toMatchObject({ table: 'learnObjectives', rowsChecked: 3, unresolvedRows: 0, matches: { extraObjectives: 1 } })
  await t.run(ctx => ctx.db.delete(secondObjective.membershipId))
  expect(await readObjectives()).toMatchObject({ unresolvedRows: 0, matches: { extraObjectives: 1 } })
  await t.run(ctx => ctx.db.delete(secondObjective.objectiveId))

  const { retiredTargetMembership, retiredTargetRegistry, deletedTarget } = await t.run(async ctx => {
    const conversationId = await ctx.db.insert('conversations', { userId: foreign, folderId: ordinaryFolderId, title: 'Legacy chat' })
    const documentId = await ctx.db.insert('documents', { userId: foreign, folderId, filename: 'Foreign attachment', status: 'failed', fileSize: 1 })
    const messageId = await ctx.db.insert('messages', { userId: foreign, conversationId, role: 'assistant', content: 'Legacy answer',
      helpScope: { version: 'learn-v2.message-provenance.v1', references: [{ kind: 'document', id: documentId }] } })
    const threadId = await ctx.db.insert('learningThreads', { userId: foreign, authorityKind: 'standalone', originalNeed: 'Example',
      outcome: 'Example', outcomeProvenance: 'explicit', intent: 'understand', availableTime: '15', sourceScope: { kind: 'none' }, evidenceState: 'ready',
      lifecycle: 'active', revision: 1, createdAt: Date.now(), updatedAt: Date.now() })
    await ctx.db.insert('learningThreadContributions', { userId: foreign, threadId, sourceFeature: 'chat', sourceIdentity: messageId,
      sourceRevision: 'legacy', contributionKind: 'context', provenanceVersion: 'learn-adaptive.contribution.v1', provenanceKey: 'legacy',
      classification: 'non_factual', idempotencyKeyHash: 'legacy', requestFingerprint: 'legacy', metadata: {}, sourceStatus: 'available', createdAt: Date.now() })
    const now = Date.now()
    const taskId = await ctx.db.insert('tasks', { userId: foreign, folderId: ordinaryFolderId, type: 'audio-overview-generation', title: 'Ordinary audio', status: 'completed', createdAt: now, updatedAt: now })
    const jobId = await ctx.db.insert('audioOverviewJobs', { taskId, userId: foreign, folderId: ordinaryFolderId, idempotencyKey: 'legacy-job',
      capabilityHash: 'fixture', status: 'completed', stage: 'complete', completedTurns: 0, createdAt: now, updatedAt: now })
    const job = { taskId, jobId, userId: foreign }
    const sourceManifestId = await ctx.db.insert('audioOverviewSourceManifests', { ...job, folderId: ordinaryFolderId, schemaVersion: 2,
      revision: 'v1', contentHash: 'fixture', planFingerprint: 'fixture', entryCount: 0, frozenAt: now })
    const outlineId = await ctx.db.insert('audioOverviewOutlines', { ...job, narrativeArc: 'Example', learningObjectiveCount: 0, createdAt: now })
    const claimLedgerId = await ctx.db.insert('audioOverviewClaimLedgers', { ...job, claimCount: 0, supportedClaimCount: 0, createdAt: now })
    const render = { model: 'fixture', audioProfileId: 'fixture', audioProfileVersion: 'v1', renderer: 'fixture', hostAVoice: 'A', hostBVoice: 'B' }
    const episodeId = await ctx.db.insert('audioOverviewEpisodes', { ...job, ...render, sourceManifestId, outlineId, claimLedgerId,
      folderId: ordinaryFolderId, schemaVersion: 2, title: 'Ordinary episode', requestedLengthMinutes: 5, complexity: 'beginner',
      status: 'ready', sceneCount: 0, utteranceCount: 0, createdAt: now, updatedAt: now })
    const overviewId = await ctx.db.insert('audioOverviews', { userId: foreign, folderId, title: 'Legacy overview', status: 'ready',
      turns: [], voiceProfile: { hostA: 'A', hostB: 'B' }, totalDurationMs: 0 })
    const legacyInterjection = (idempotencyKey: string) => ctx.db.insert('audioOverviewInterjectionsV2', {
      ...render, userId: foreign, audioOverviewId: overviewId, jobId, episodeId, sourceManifestId, idempotencyKey,
      question: 'Example', insertedAfterTurnIndex: 0, status: 'failed', utteranceCount: 0, createdAt: now, updatedAt: now })
    const cleanupTarget = await legacyInterjection('live-reference')
    for (const [table, rowId] of [['messages', messageId], ['audioOverviewInterjectionsV2', cleanupTarget]]) {
      const membership = await ctx.db.insert('learnPilotRetirementRows', { markerId, table: table!, rowId: rowId!, deleted: false })
      await ctx.db.delete(membership)
    }
    await ctx.db.insert('pendingCleanup', { userId: foreign, kind: 'r2', documentId: `audio-interjection:${cleanupTarget}`, attempts: 0 })
    const deletedTarget = await legacyInterjection('retired-reference')
    const member = await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'audioOverviewInterjectionsV2', rowId: deletedTarget, deleted: true })
    const retiredTargetRegistry = await ctx.db.insert('learnPilotContentIds', { userId, rowId: deletedTarget })
    await ctx.db.delete(deletedTarget)
    await ctx.db.insert('pendingCleanup', { userId: foreign, kind: 'r2', documentId: `audio-interjection:${deletedTarget}`,
      r2Key: 'inventory/retired-interjection.wav', attempts: 0 })
    await ctx.db.patch(ordinaryFolderId, { referenceScope: { folderIds: [folderId] } })
    return { retiredTargetMembership: member, retiredTargetRegistry, deletedTarget }
  })
  const dirty = await scan()
  expect(dirty.matches).toEqual({ classicOrForeignRows: 3, chatSources: 1, contributionSources: 1, cleanupReferences: 2, savedScopes: 1, extraObjectives: 0 })
  await t.run(async ctx => { await ctx.db.delete(retiredTargetMembership); await ctx.db.delete(retiredTargetRegistry) })
  const readCleanup = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, {
    markerId, tableIndex: [...dirty.rows.keys()].indexOf('pendingCleanup'), cursor: null,
  })
  expect(await readCleanup()).toMatchObject({ table: 'pendingCleanup', rowsChecked: 2, unresolvedRows: 0, matches: { cleanupReferences: 1 } })
  await t.run(ctx => ctx.db.insert('learnPilotContentIds', { userId, rowId: deletedTarget }))
  expect(await readCleanup()).toMatchObject({ table: 'pendingCleanup', rowsChecked: 1, unresolvedRows: 1, matches: { cleanupReferences: 1 } })
  await t.run(async ctx => {
    const fileIds: Id<'documents'>[] = []
    for (let i = 0; i < 513; i++) fileIds.push(await ctx.db.insert('documents', {
      userId: foreign, folderId: ordinaryFolderId, filename: `Ordinary attachment ${i}`, status: 'failed', fileSize: 1,
    }))
    await ctx.db.insert('folders', { userId: foreign, name: 'Large saved scope', documentCount: 0, referenceScope: { fileIds } })
  })
  const folderIndex = [...dirty.rows.keys()].indexOf('folders')
  let folderNext: InventoryNext = { tableIndex: folderIndex, cursor: null }
  let checked = 0
  let savedScopes = 0
  let sawReferenceCursor = false
  for (let page = 0; page < 20 && folderNext?.tableIndex === folderIndex; page++) {
    const result = await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, ...folderNext })
    expect(result).toMatchObject({ table: 'folders', unresolvedRows: 0 })
    checked += result.rowsChecked
    savedScopes += result.matches.savedScopes
    sawReferenceCursor ||= !!result.next?.cursor && typeof result.next.cursor === 'object'
    folderNext = result.next
  }
  expect(sawReferenceCursor).toBe(true)
  expect({ checked, savedScopes }).toEqual({ checked: 4, savedScopes: 1 })
  expect(folderNext?.tableIndex).toBe(folderIndex + 1)
  const checkRoots = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex: 0, cursor: null })
  for (const id of rootMembers) {
    await t.run(ctx => ctx.db.patch(id, { deleted: true }))
    await expect(checkRoots()).rejects.toThrow('Pilot inventory root membership incomplete')
    await t.run(ctx => ctx.db.patch(id, { deleted: false }))
  }
  await t.run(ctx => ctx.db.delete(rootMembers[0]!))
  await expect(checkRoots()).rejects.toThrow('Pilot inventory root membership incomplete')
})

test.each(['note', 'document', 'folder', 'other account'] as const)('activation accepts signed chat sources removed by %s deletion', async kind => {
  vi.useFakeTimers()
  const secret = 'inventory-chat-provenance-fixture'
  vi.stubEnv('NUXT_BETTER_AUTH_SECRET', secret)
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const pilotOwner = 'https://inventory.example|pilot-chat'
    const userId = kind === 'other account' ? 'https://inventory.example|other-chat' : pilotOwner
    const owner = t.withIdentity({ tokenIdentifier: userId })
    const { markerId } = await t.run(ctx => seedInventoryRoots(ctx, pilotOwner, Date.now()))
    if (kind === 'other account') await owner.mutation(api.users.upsertUser, {})
    const folderId = await owner.mutation(api.folders.createFolder, { name: 'Chat sources' })
    const chatFolder = await owner.mutation(api.folders.createFolder, { name: 'Saved chat' })
    const conversationId = await owner.mutation(api.conversations.createConversation, { folderId: chatFolder, title: 'Source answer' })
    const documentId = kind === 'note'
      ? await owner.mutation(api.documents.createDocumentFromText, { folderId, filename: 'Note.md', text: 'Ordinary note' })
      : await owner.mutation(api.documents.createDocument, { folderId, filename: 'Source.txt', fileSize: 15,
        fileId: await t.run(ctx => ctx.storage.store(new Blob(['Ordinary source'], { type: 'text/plain' }))) })
    await t.mutation(internal.documents.updateDocumentStatus, { id: documentId, status: 'success' })
    const content = 'An answer based on an ordinary source'
    const sources = [{ filename: 'Source', content: 'Ordinary source', score: 1 }]
    const provenance = await signMessageProvenance(secret, userId, content, sources, [{ kind: 'document', id: documentId }, { kind: 'folder', id: folderId }])
    const messageId = await owner.mutation(api.messages.appendMessage, { conversationId, content, sources, provenance, role: 'assistant' })
    const tableIndex = Object.entries(retirementTablePolicy).filter(([, policy]) => policy.kind !== 'authority').findIndex(([table]) => table === 'messages')
    const scan = () => t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null })
    await expect(scan()).resolves.toMatchObject({ table: 'messages', rowsChecked: 1, unresolvedRows: 0, matches: { chatSources: 0 } })
    if (kind === 'folder') await owner.mutation(api.folders.deleteFolder, { id: folderId })
    else if (kind === 'other account') {
      await t.mutation(internal.accountDeletion.deleteAccountCascade, { userId })
      await t.mutation(internal.accountDeletion.runDeletionBatch, { userId })
    } else await owner.mutation(api.documents.deleteDocument, { id: documentId })
    expect(await t.run(ctx => ctx.db.get(documentId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(messageId))).toMatchObject({ helpScope: provenance })
    await expect(scan()).resolves.toMatchObject({ table: 'messages', rowsChecked: 1, unresolvedRows: 0, matches: { chatSources: 0 } })
    if (kind === 'note') {
      const membership = await t.run(ctx => ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'documents', rowId: documentId, deleted: true }))
      await expect(scan()).resolves.toMatchObject({ unresolvedRows: 0, matches: { chatSources: 1 } })
      await t.run(async ctx => {
        await ctx.db.delete(membership)
        await ctx.db.patch(messageId, { helpScope: { ...provenance!, signature: '0'.repeat(64) } })
      })
      await expect(scan()).resolves.toMatchObject({ rowsChecked: 1, unresolvedRows: 0, matches: { chatSources: 0 } })
      await t.run(ctx => ctx.db.insert('learnPilotContentIds', { userId: pilotOwner, rowId: documentId }))
      await expect(scan()).resolves.toMatchObject({ unresolvedRows: 1, matches: { chatSources: 0 } })
    }
  } finally {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  }
})

test('registered retirement handles every scoped table and independent secondary references', { timeout: 45_000 }, async () => {
  vi.useFakeTimers()
  vi.stubEnv('R2_BUCKET_NAME', 'inventory-fixture')
  vi.stubEnv('R2_ENDPOINT', 'https://inventory.example')
  vi.stubEnv('R2_ACCESS_KEY_ID', 'fixture')
  vi.stubEnv('R2_SECRET_ACCESS_KEY', 'fixture')
  const retryKey = 'fixture/retirement/interjection-v2.mp3'
  let failed = false
  const send = vi.spyOn(S3Client.prototype, 'send').mockImplementation((command) => {
    if (!(command instanceof DeleteObjectCommand)) return Promise.reject(new Error('Unexpected cleanup command'))
    if (!failed && command.input.Key === retryKey) {
      failed = true
      return Promise.reject(new Error('Synthetic deletion failure'))
    }
    return Promise.resolve({} as never)
  })
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const userId = 'https://inventory.example|retirement-owner'
    const { folderId, learningVoidId, markerId, rows, cleanup, fileId, interjectionCleanup, rendering } = await t.run(async ctx => {
      const folderId = await ctx.db.insert('folders', { userId, name: 'Pilot folder', documentCount: 0 })
      const learningVoidId = await ctx.db.insert('learningVoids', {
        userId, folderId, title: 'Pilot Void', status: 'draft', revision: 1, createdAt: Date.now(), updatedAt: Date.now(),
      })
      await ctx.db.patch(folderId, { pilotSpaceId: learningVoidId })
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId })
      const rows = new Map<string, string>([['folders', folderId], ['learningVoids', learningVoidId]])
      expect(Object.keys(retirementFixtures).sort()).toEqual(Object.entries(retirementTablePolicy)
        .filter(([table, policy]) => policy.kind !== 'authority' && !rows.has(table)).map(([table]) => table).sort())
      const outstanding = new Map(Object.entries(retirementFixtures) as [TableNames, [string, TableNames]][])
      const insert = async (table: TableNames, selected: Input & { id: string }, fields?: Record<string, Value>) => {
        const paths = new Set<string>()
        const row = testArguments(schema.tables[table].validator.json as ArgValidator, selected, paths, '', true) as Record<string, Value>
        delete row.pilotScoped
        expect(paths.has(selected.path), `${table}.${selected.path}`).toBe(true)
        if (table === 'attemptAnswers') row.questionId = rows.get('quizQuestions') ?? row.questionId!
        else row.userId = userId
        if (table === 'documents') {
          row.status = 'failed'
          delete row.r2Key
        }
        if (table === 'audioOverviewAudioArtifacts') row.status = 'deleted'
        if (table === 'pendingCleanup') {
          row.kind = 'r2'
          delete row.r2Key
          delete row.learningThreadArtifactId
          delete row.pilotRetirementId
          row.attempts = 0
        }
        return await ctx.db.insert(table, { ...row, ...fields } as never)
      }
      while (outstanding.size) {
        const count = outstanding.size
        for (const [table, [path, target]] of outstanding) {
          const id = rows.get(target)
          if (!id) continue
          rows.set(table, await insert(table, { path, target, id }))
          outstanding.delete(table)
        }
        if (count === outstanding.size) throw new Error(`Retirement fixture cannot reach ${[...outstanding.keys()].join(', ')}`)
      }
      const seeded = [...rows]
      for (const [name, shapes] of Object.entries(secondaryRetirementFixtures)) {
        const table = name as TableNames
        for (const { prefix = '', fields, ...shape } of shapes as (Input & { prefix?: string, fields?: Record<string, Value> })[]) {
          const id = await insert(table, { ...shape, id: `${prefix}${rows.get(shape.target)!}` }, fields)
          seeded.push([table, id])
        }
      }
      const cleanup = seeded.filter(([table]) => table === 'pendingCleanup').map(([, id]) => ctx.db.normalizeId('pendingCleanup', id)!)
      const cleanupRows = await Promise.all(cleanup.map(id => ctx.db.get(id)))
      const interjectionCleanup = cleanupRows.find(row => row?.r2Key === retryKey)!._id
      const { _id, _creationTime, ...interjection } = (await ctx.db.get(ctx.db.normalizeId('audioOverviewInterjectionsV2', rows.get('audioOverviewInterjectionsV2')!)!))!
      const claimedAt = Date.now()
      const interjectionId = await ctx.db.insert('audioOverviewInterjectionsV2', { ...interjection, status: 'rendering', renderAttemptedAt: claimedAt,
        artifactId: undefined, audioOverviewId: ctx.db.normalizeId('audioOverviews', rows.get('audioOverviews')!)!, idempotencyKey: 'in-flight-render' })
      seeded.push(['audioOverviewInterjectionsV2', interjectionId])
      const rendering = { interjectionId, claimedAt, r2Key: `audio-overviews/jobs/${interjection.jobId}/interjections/${interjectionId}.wav` }
      const fileId = await ctx.storage.store(new Blob(['retirement fixture']))
      await ctx.db.patch(cleanup[0]!, { kind: 'convex-storage', fileId })
      return { folderId, learningVoidId, markerId, rows: seeded, cleanup, fileId, interjectionCleanup, rendering }
    })
    await t.withIdentity({ tokenIdentifier: userId }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    expect(await t.mutation(internal.audioOverviewInterjectionsV2.expireStaleAttempt, {
      interjectionId: rendering.interjectionId, phase: 'rendering', claimedAt: rendering.claimedAt,
    })).toEqual({ expired: false })
    const renderCleanup = () => t.run(ctx => ctx.db.query('pendingCleanup').withIndex('by_r2Key', q => q.eq('r2Key', rendering.r2Key)).unique())
    expect(await renderCleanup()).toBeNull()
    let checkedPendingCleanup = false
    for (let batch = 0; batch < 1024; batch++) {
      const marker = await t.run(ctx => ctx.db.get(markerId))
      if (!marker) break
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId })
      if (!checkedPendingCleanup && marker.retirement?.phase === 'finish') {
        expect(await t.run(ctx => ctx.db.get(markerId))).not.toBeNull()
        for (const id of cleanup) expect(await t.run(ctx => ctx.db.get(id)), id).toMatchObject({ pilotRetirementId: markerId })
        expect(await renderCleanup()).toMatchObject({ pilotRetirementId: markerId, r2Key: rendering.r2Key })
        await t.action(internal.accountDeletion.drainPendingCleanup, { userId })
        const retry = await t.run(ctx => ctx.db.get(interjectionCleanup))
        expect(retry).toMatchObject({ attempts: 1, pilotRetirementId: markerId, r2Key: retryKey })
        expect(send.mock.calls.map(([command]) => (command as DeleteObjectCommand).input.Key).sort()).toEqual([retryKey, rendering.r2Key].sort())
        expect(await renderCleanup()).toBeNull()
        await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId })
        expect(await t.run(ctx => ctx.db.get(markerId))).not.toBeNull()
        expect(await t.run(ctx => ctx.db.get(folderId))).toMatchObject({ pilotSpaceId: learningVoidId })
        vi.setSystemTime(retry!.nextAttemptAt!)
        await t.action(internal.accountDeletion.drainPendingCleanup, { userId })
        expect(send).toHaveBeenCalledTimes(3)
        const requests = send.mock.calls.map(([command]) => (command as DeleteObjectCommand).input)
        expect(requests.every(request => request.Bucket === 'inventory-fixture')).toBe(true)
        expect(requests.map(request => request.Key).sort()).toEqual([retryKey, retryKey, rendering.r2Key].sort())
        expect(await t.run(ctx => ctx.db.get(interjectionCleanup))).toBeNull()
        checkedPendingCleanup = true
      }
    }
    await t.run(async ctx => {
      expect((await ctx.db.get(markerId))?.retirement, 'retirement worker finished').toBeUndefined()
      for (const [table, id] of rows) {
        const row = await ctx.db.get(ctx.db.normalizeId(table as TableNames, id)!)
        if (table === 'learnMeasurementReportFacts') {
          expect(row).toMatchObject({ fact: { kind: 'scope_retired' } })
          expect(row).not.toHaveProperty('learningVoidId')
        }
        else if (table === 'phaseGSearchReservations') {
          // With Phase G off, pilot retirement skips phaseGSearchReservations completely for exact dev parity.
          expect(row).toMatchObject({ userId })
        }
        else expect(row, table).toBeNull()
      }
      expect(await ctx.db.query('learnPilotRetirementRows').first()).toBeNull()
      expect(await ctx.db.system.get(fileId)).toBeNull()
    })
    expect(checkedPendingCleanup).toBe(true)
  }
  finally { send.mockRestore(); vi.unstubAllEnvs(); vi.useRealTimers() }
})

test('phase G pilot retirement preserves dev verify-to-finish parity when off and anonymizes reservations when enabled', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const baseOwnerTableCount = Object.entries(retirementTablePolicy)
      .filter(([table, policy]) => policy.kind === 'owner' && table !== 'phaseGSearchReservations' && table !== 'phaseGSnapshotRightsKeys')
      .length

    // 1. With Phase G off, resuming verify at the final 24 base tables transitions straight to finish in 1 batch.
    phaseGTestState.enabled = false
    const offUser = 'https://inventory.example|phase-g-off-verify'
    const offMarker = await t.run(async (ctx) => {
      const { markerId } = await seedInventoryRoots(ctx, offUser, Date.now())
      await ctx.db.patch(markerId, {
        retirement: { phase: 'verify', table: baseOwnerTableCount - 24, cursor: null, found: false },
      })
      return markerId
    })
    await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId: offMarker, userId: offUser })
    const afterOffBatch = await t.run(ctx => ctx.db.get(offMarker))
    expect(afterOffBatch?.retirement).toMatchObject({ phase: 'finish', table: 0 })

    // 2. With Phase G enabled and owner.hasPhaseGSearchRecords === true, retirement anonymizes scoped reservations.
    phaseGTestState.enabled = true
    const onUser = 'https://inventory.example|phase-g-on-retirement'
    const { markerId, learningVoidId, reservationId } = await t.run(async (ctx) => {
      const now = Date.now()
      const { markerId, learningVoidId } = await seedInventoryRoots(ctx, onUser, now)
      const existingUser = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', onUser)).unique()
      if (existingUser) await ctx.db.patch(existingUser._id, { hasPhaseGSearchRecords: true })
      else await ctx.db.insert('users', { tokenIdentifier: onUser, name: 'Phase G Pilot Owner', hasPhaseGSearchRecords: true })
      const budgetPeriodId = await ctx.db.insert('phaseGSearchBudgetPeriods', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        productMonthKey: '2026-12',
        ceilingMicroUsd: 25_000_000,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        ledgerStatus: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const providerWindowId = await ctx.db.insert('phaseGSearchProviderWindows', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        provider: 'web_exa_lite',
        providerAccountKey: 'default',
        providerWindowKey: '2026-12',
        windowStartsAt: now,
        windowEndsAt: now + 86_400_000,
        maxRequests: 100,
        maxSpendMicroUsd: 25_000_000,
        reservedRequests: 0,
        consumedRequests: 1,
        reservedMicroUsd: 0,
        consumedMicroUsd: 4_000,
        unresolvedHoldCount: 0,
        status: 'active',
        revision: 1,
        createdAt: now,
        updatedAt: now,
      })
      const reservationId = await ctx.db.insert('phaseGSearchReservations', {
        storageVersion: 'learn-v2.phase-g-storage.v1',
        userId: onUser,
        learningVoidId,
        lane: 'web_exa_lite',
        provider: 'web_exa_lite',
        providerAccountKey: 'default',
        budgetPeriodId,
        providerWindowId,
        productMonthKey: '2026-12',
        providerWindowKey: '2026-12',
        providerWindowEndsAt: now + 86_400_000,
        maxChargeMicroUsd: 4_000,
        heldMicroUsd: 4_000,
        settledMicroUsd: 0,
        status: 'ambiguous_hold',
        dispatchState: 'dispatched',
        reconciliationRequired: true,
        permitNonceHash: `sha256:${'a'.repeat(64)}`,
        idempotencyKeyHash: `sha256:${'b'.repeat(64)}`,
        queryDigest: `sha256:${'c'.repeat(64)}`,
        revision: 2,
        createdAt: now,
        updatedAt: now,
        expiresAt: now + 60_000,
      })
      return { markerId, learningVoidId, reservationId }
    })
    await t.withIdentity({ tokenIdentifier: onUser }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    for (let batch = 0; batch < 1024; batch++) {
      if (!(await t.run(ctx => ctx.db.get(markerId)))) break
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId: onUser })
    }
    const anonymized = await t.run(ctx => ctx.db.get(reservationId))
    expect(anonymized).toMatchObject({ userId: '__learn_phase_g_deleted_owner__' })
    expect(anonymized).not.toHaveProperty('learningVoidId')
    expect(anonymized).not.toHaveProperty('blueprintRevisionId')
    expect(anonymized).not.toHaveProperty('idempotencyKeyHash')
    expect(anonymized).not.toHaveProperty('queryDigest')
  }
  finally {
    phaseGTestState.enabled = false
    vi.useRealTimers()
  }
})

test('retirement clears expired membership during deletion and verifies live members before finishing', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const userId = 'https://inventory.example|expiry-retirement'
    const { markerId, learningVoidId, expiredId, expiredMembership, liveId } = await t.run(async ctx => {
      const now = Date.now()
      const { markerId, learningVoidId } = await seedInventoryRoots(ctx, userId, now)
      const insertReceipt = async (key: string, expiresAt: number) => await ctx.db.insert('learnResponseCommandReceipts', {
        userId, learningVoidId, storageVersion: 'learn-v2.measurement-storage.v1', createdAt: now,
        commandVersion: 'accept.v1', idempotencyKeyHash: key, requestDigest: key, expiresAt, result: { kind: 'rejected', reasonCode: 'fixture_expiry' },
      })
      const expiredId = await insertReceipt('expired', now - 1)
      const liveId = await insertReceipt('live', now + 60_000)
      const expiredMembership = await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'learnResponseCommandReceipts', rowId: expiredId, deleted: false })
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'learnResponseCommandReceipts', rowId: liveId, deleted: true })
      return { markerId, learningVoidId, expiredId, expiredMembership, liveId }
    })
    await t.withIdentity({ tokenIdentifier: userId }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    const marker = () => t.run(ctx => ctx.db.get(markerId))
    const batch = () => t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId })
    for (let i = 0; i < 128 && (await marker())?.retirement?.phase === 'discover'; i++) await batch()
    expect((await marker())?.retirement?.phase).toBe('delete')
    expect(await t.mutation(internal.learnV2Retention.purgeExpiredResponseRejections, {})).toEqual({ deleted: 1 })
    expect(await t.run(ctx => ctx.db.get(expiredId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(expiredMembership))).not.toBeNull()

    for (let i = 0; i < 16 && (await marker())?.retirement?.phase === 'delete'; i++) await batch()
    expect((await marker())?.retirement?.phase).toBe('verify')
    expect(await t.run(ctx => ctx.db.get(expiredMembership))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(liveId))).not.toBeNull()

    for (let i = 0; i < 128 && await marker(); i++) await batch()
    expect(await marker()).toBeNull()
    expect(await t.run(ctx => ctx.db.get(liveId))).toBeNull()
    expect(await t.run(ctx => ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId)).first())).toBeNull()
  }
  finally { vi.useRealTimers() }
})

test('malformed membership holds activation and retirement clears it without following its row ID', async () => {
  vi.useFakeTimers()
  try {
    const t = convexTest({ schema, modules: registrations, transactionLimits: true })
    const userId = 'https://inventory.example|malformed-membership'
    const { markerId, learningVoidId, ordinaryFolder, ordinaryDoc } = await t.run(async ctx => {
      const { markerId, learningVoidId } = await seedInventoryRoots(ctx, userId, Date.now())
      const ordinaryFolder = await ctx.db.insert('folders', { userId, name: 'Ordinary folder', documentCount: 1 })
      const ordinaryDoc = await ctx.db.insert('documents', { userId, folderId: ordinaryFolder, filename: 'Ordinary document', status: 'failed', fileSize: 1 })
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'documents', rowId: ordinaryFolder, deleted: false })
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'unknown_table', rowId: ordinaryDoc, deleted: false })
      return { markerId, learningVoidId, ordinaryFolder, ordinaryDoc }
    })
    const tableIndex = activationInventoryTables.indexOf('learnPilotRetirementRows')
    expect(await t.mutation(internal.learnV2PilotRetirement.readActivationInventoryPage, { markerId, tableIndex, cursor: null }))
      .toMatchObject({ table: 'learnPilotRetirementRows', rowsChecked: 5, unresolvedRows: 2, next: null })

    await t.withIdentity({ tokenIdentifier: userId }).mutation(api.learnV2PilotRetirement.deleteVoid, { learningVoidId })
    await t.finishAllScheduledFunctions(vi.runAllTimers, 1_000)
    expect(await t.run(ctx => ctx.db.get(markerId))).toBeNull()
    expect(await t.run(ctx => ctx.db.query('learnPilotRetirementRows').withIndex('by_markerId_and_rowId', q => q.eq('markerId', markerId)).first())).toBeNull()
    expect(await t.run(ctx => ctx.db.get(ordinaryFolder))).not.toBeNull()
    expect(await t.run(ctx => ctx.db.get(ordinaryDoc))).not.toBeNull()
  }
  finally { vi.useRealTimers() }
})

test('verification resumes through later membership slices after the parent is gone', async () => {
  const t = convexTest({ schema, modules: registrations, transactionLimits: true })
  vi.useFakeTimers()
  try {
    const userId = 'https://inventory.example|continuation-owner'
    const { markerId, taskId } = await t.run(async ctx => {
      const folderId = ctx.db.normalizeId('folders', fixtureId('folders', true))!
      const oldChildFolder = ctx.db.normalizeId('folders', '3folders')!
      const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId,
        retirement: { phase: 'verify', table: 0, cursor: null, found: false } })
      for (let i = 0; i < 1024; i++) await ctx.db.insert('learnPilotRetirementRows', {
        markerId, table: 'documents', rowId: i.toString().padStart(32, '0'), deleted: true,
      })
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table: 'folders', rowId: oldChildFolder, deleted: true })
      const taskId = await ctx.db.insert('tasks', { userId, folderId: oldChildFolder, type: 'quiz-generation',
        title: 'Late legacy task', status: 'pending', createdAt: Date.now(), updatedAt: Date.now() })
      return { markerId, taskId }
    })
    let advanced = false
    for (let batch = 0; batch < 80; batch++) {
      const marker = await t.run(ctx => ctx.db.get(markerId))
      if (!marker) break
      if (marker.retirement?.memberAfter) advanced = true
      await t.mutation(internal.learnV2PilotRetirement.runBatch, { markerId, userId })
    }
    expect(advanced).toBe(true)
    expect(await t.run(ctx => ctx.db.get(taskId))).toBeNull()
    expect(await t.run(ctx => ctx.db.get(markerId))).toBeNull()
  }
  finally { vi.useRealTimers() }
})

test('all registered Convex generators and reads use the shared boundary or a reviewed authority path', { timeout: 90_000 }, async () => {
  const t = convexTest(schema, registrations)
  const userId = 'https://inventory.example|owner'
  const owner = t.withIdentity({ tokenIdentifier: userId })
  await t.run(async ctx => {
    const folderId = ctx.db.normalizeId('folders', fixtureId('folders', true))!
    const learningVoidId = ctx.db.normalizeId('learningVoids', fixtureId('learningVoids', true))!
    const markerId = await ctx.db.insert('learnPilotFolderTombstones', { userId, folderId, learningVoidId,
      retirement: { phase: 'delete', table: 0, found: false, cursor: null } })
    for (const table of Object.keys(schema.tables).filter(isPilotScopedTable))
      await ctx.db.insert('learnPilotRetirementRows', { markerId, table, rowId: fixtureId(table, true), deleted: true })
  })
  let secondaryProbes = 0
  const expected = [...unscopedSweeps, ...Object.entries(alternateAuthority).flatMap(([module, names]) => names.map(name => `${module}.${name}`))]
  const raw: string[] = []
  const convex = resolve(root, 'convex')
  const files = ts.sys.readDirectory(convex, ['.ts', '.js', '.mjs'], ['_generated', '**/*.test.ts'], ['**/*'])
  const guardedRegistrations: string[] = []
  const sessionContentWriters: string[] = []
  for (const path of files) {
    const file = relative(convex, path)
    const module = file.replace(/\.(?:[jt]s|mjs)$/u, '')
    if (module === 'lib/pilotSpaceFunctions' || module === 'http' || module === 'convex.config') continue
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const imports = new Map<string, 'guarded' | 'specific' | 'unscoped'>()
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const name = statement.moduleSpecifier.text
      if (!name.endsWith('/pilotSpaceFunctions') && !name.endsWith('/_generated/server') && name !== 'convex/server') continue
      const bindings = statement.importClause?.namedBindings
      if (!bindings) continue
      expect(ts.isNamedImports(bindings), path).toBe(true)
      if (!ts.isNamedImports(bindings)) continue
      for (const specifier of bindings.elements) {
        const builder = (specifier.propertyName ?? specifier.name).text
        if (name.endsWith('/pilotSpaceFunctions')) {
          if (pilotBuilders.has(builder)) imports.set(specifier.name.text, 'specific')
          else if (builders.has(builder)) imports.set(specifier.name.text, 'guarded')
        } else if (/^(?:(?:internal)?[Aa]ction|httpAction)(?:Generic)?$/u.test(builder)) {
          imports.set(specifier.name.text, 'specific')
        } else if (builders.has(builder) || /^(?:query|mutation)Generic$/u.test(builder)) imports.set(specifier.name.text, 'unscoped')
      }
    }
    const guarded = new Set<string>()
    const registered = new Set<string>()
    visit(source, node => {
      if (!ts.isCallExpression(node)) return
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'insert'
        && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && node.arguments[0].text === 'sessionContent') sessionContentWriters.push(module)
      if (!ts.isIdentifier(node.expression)) return
      const policy = imports.get(node.expression.text)
      if (!policy) return
      if (!ts.isVariableDeclaration(node.parent) || !ts.isIdentifier(node.parent.name)) throw new Error(`Unclassified registration in ${module}`)
      const name = node.parent.name.text
      if (policy === 'unscoped' && !unscopedSweeps.has(`${module}.${name}`)) {
        if (!handlerPilotContexts.has(`${module}.${name}`)) throw new Error(`${module}.${name} is missing the pilot marker context`)
        let wrapsContext = false
        visit(node, inner => {
          if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && inner.expression.text === 'pilotMarkerReadContext') wrapsContext = true
        })
        if (!wrapsContext) throw new Error(`${module}.${name} is missing an in-handler pilotMarkerReadContext`)
      }
      registered.add(name)
      if (policy === 'guarded') guarded.add(name)
      else raw.push(`${module}.${name}`)
    })
    const load = modules[`../../convex/${file}`]
    if (!load) throw new Error(`Registration inventory cannot load ${file}`)
    const runtime = await load() as Record<string, unknown>
    const exports = Object.entries(runtime).flatMap(([name, value]) => {
      if (typeof value !== 'function' || !('exportArgs' in value) || typeof value.exportArgs !== 'function') return []
      return [{ name, args: JSON.parse(value.exportArgs()) as ArgValidator, value }]
    })
    expect(exports.map(({ name }) => name).sort(), module).toEqual([...registered].sort())
    for (const name of Object.keys(indirectAuthority[module] ?? {})) expect(guarded.has(name), `${module}.${name}`).toBe(true)
    for (const { name, args, value } of exports) {
      if (!guarded.has(name)) continue
      const fields = [...new Map([...validatorPaths(args, '')].filter(field =>
        isPilotScopedTable(field.target) && field.target !== 'pendingCleanup').map(field => [`${field.path}:${field.target}`, field])).values()]
      for (const field of fields) {
        const paths = new Set<string>()
        const input = testArguments(args, field, paths)
        if (paths.size < 2 || !paths.has(field.path)) continue
        if (input && typeof input === 'object' && args.type === 'object') {
          const fields = args.value as Record<string, { fieldType: ArgValidator }>
          for (const key of ['tokenIdentifier', 'userId', 'ownerId']) if (fields[key]?.fieldType.type === 'string') Object.assign(input, { [key]: userId })
        }
        const invoke = 'isAction' in value ? owner.action.bind(owner) : 'isMutation' in value ? owner.mutation.bind(owner) : owner.query.bind(owner)
        await expect(invoke(makeFunctionReference(`${module}:${name}`) as never, input as never),
          `${module}.${name} ${field.path}`).rejects.toThrow('pilot_space_generation_off')
        secondaryProbes++
      }
    }
    if (exports.length) guardedRegistrations.push([module, ...exports.sort((left, right) => left.name.localeCompare(right.name)).map(({ name, args }) => {
      const fields = [...new Set([...validatorPaths(args as ArgValidator, '')].map(({ path, target }) => `${path} -> ${target}`))].sort()
      const stored = indirectAuthority[module]?.[name]
      const policy = unscopedSweeps.has(`${module}.${name}`) ? 'ordinary sweep' : guarded.has(name) ? 'shared guard' : 'specific authority'
      return `  ${name} [${policy}]${fields.length ? `: ${fields.join(', ')}` : ''}${stored ? ` (${stored})` : ''}`
    })].join('\n'))
  }
  expect(secondaryProbes).toBeGreaterThan(100)
  expect(raw.sort()).toEqual(expected.sort())
  expect(sessionContentWriters.sort()).toEqual(['learnAdaptiveCanvas', 'learnV2SessionContent', 'learnV2SessionContent', 'learnV2SessionContent', 'lib/learnV2DelayedDelivery'])
  expect(guardedRegistrations.sort().join('\n\n')).toMatchSnapshot()
})

const routes = {
  'api/audio-overview/generate.post.ts': 'api.audioOverviewJobs.request',
  'api/audio-overview/interject.post.ts': 'createHelpAdmissionGuard',
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': 'api.audioOverviewInterjectionsV2.getStatusForOwner',
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': 'api.audioOverviewInterjectionsV2.resolveMediaForOwnerPreparation',
  'api/audio-overview/jobs/step.post.ts': 'api.audioOverviewJobs.getStepContext',
  'api/audio-overview/media/[artifactId].get.ts': 'api.audioOverviewV2.resolveMediaForOwnerPreparation',
  'api/audio-overview/public/[token]/media.get.ts': 'api.audioOverviewV2.resolveMediaByShareToken',
  'api/calendar/callback.get.ts': 'api.calendarConnections',
  'api/calendar/connect.get.ts': 'GOOGLE_AUTH_URL',
  'api/calendar/disconnect.post.ts': 'api.calendarEvents.disconnectCalendar',
  'api/calendar/sync.post.ts': 'api.calendarEvents.syncCalendar',
  'api/chat/general.post.ts': 'createHelpAdmissionGuard',
  'api/course/generate-outline.post.ts': 'createTeachingHelpGuard',
  'api/course/generate-section.post.ts': 'createTeachingHelpGuard',
  'api/e2e/session.post.ts': 'session',
  'api/export/me.get.ts': 'api.dataExport.getUserDataPage',
  'api/flashcards/generate.post.ts': 'createTeachingHelpGuard',
  'api/learn-v2/calendar/callback.get.ts': 'api.calendarConnections.upsertConnection',
  'api/learn-v2/calendar/connect.get.ts': 'defineLearnV2Handler',
  'api/learn-v2/calendar/disconnect.post.ts': 'api.calendarEvents.disconnectCalendar',
  'api/learn/m3/billing/checkout.post.ts': 'invokeConvexBillingBridge',
  'api/learn/m3/billing/portal.post.ts': 'invokeConvexBillingBridge',
  'api/learn/m3/billing/webhooks/stripe.post.ts': 'invokeConvexBillingBridge',
  'api/learn/m3/byok/credentials.post.ts': 'invokeConvexByokBridge',
  'api/learn/m3/byok/credentials/revoke.post.ts': 'invokeConvexByokBridge',
  'api/learn/m3/byok/openrouter/callback.post.ts': 'invokeConvexByokBridge',
  'api/learn/m3/byok/openrouter/start.post.ts': 'invokeConvexByokBridge',
  'api/learn/section-cache-payload.get.ts': 'api.courseSections.getOfflineCachePayloadDelivery',
  'api/learn/tutor.post.ts': 'api.learnM2Tutor.getSessionTutorContext',
  'api/learn/v2/competence/verify.get.ts': 'api.learnM5Capstones.verifyCompetenceLink',
  'api/mcp/oauth/authorize.get.ts': 'api.learnM3OAuth.getHarnessOAuthConsentContext',
  'api/mcp/oauth/authorize.post.ts': 'api.learnM3OAuth.createHarnessOAuthAuthorization',
  'api/mcp/oauth/register.post.ts': 'invokeConvexM3Bridge',
  'api/mcp/oauth/revoke.post.ts': 'api.learnM3OAuth.revokeHarnessOAuthGrant',
  'api/mcp/oauth/token.post.ts': 'invokeConvexM3Bridge',
  'api/mcp/v1.post.ts': 'invokeConvexM3Bridge',
  'api/quiz/assess-attempt.post.ts': 'createPilotInputGuard',
  'api/quiz/generate.post.ts': 'createTeachingHelpGuard',
  'api/quiz/topics.post.ts': 'createTeachingHelpGuard',
  'api/rag/chat.post.ts': 'createHelpAdmissionGuard',
  'api/rag/search.post.ts': 'createHelpAdmissionGuard',
  'routes/.well-known/oauth-authorization-server.get.ts': 'isLearnM3RemoteMcpEnabled',
  'routes/.well-known/oauth-protected-resource.get.ts': 'isLearnM3RemoteMcpEnabled',
}

const nitroInputs: Record<string, Record<string, string>> = {
  'api/audio-overview/generate.post.ts': { folderId: 'reservation scope', taskId: 'reservation scope and legacy adoption', roomId: 'reservation scope', 'scope.documentIds': 'reservation source scope' },
  'api/audio-overview/interject.post.ts': { overviewId: 'help admission' },
  'api/audio-overview/interjections/[interjectionId]/index.delete.ts': { interjectionId: 'Convex query and mutation' },
  'api/audio-overview/interjections/[interjectionId]/media.get.ts': { interjectionId: 'Convex owner media' },
  'api/audio-overview/jobs/step.post.ts': { jobId: 'getStepContext', 'artifact.sceneId': 'getStepContext secondary input' },
  'api/audio-overview/media/[artifactId].get.ts': { artifactId: 'Convex owner media' },
  'api/audio-overview/public/[token]/media.get.ts': { token: 'Convex share-token lookup and stored target' },
  'api/calendar/callback.get.ts': { code: 'OAuth code', state: 'OAuth state', error: 'OAuth error' },
  'api/chat/general.post.ts': { target: 'help admission' },
  'api/course/generate-outline.post.ts': { courseId: 'teaching guard', taskId: 'pilot inputs' },
  'api/course/generate-section.post.ts': { courseId: 'teaching guard', sectionId: 'pilot inputs', taskId: 'pilot inputs' },
  'api/flashcards/generate.post.ts': { folderId: 'teaching guard', roomId: 'pilot inputs', taskId: 'pilot inputs' },
  'api/learn-v2/calendar/callback.get.ts': { code: 'OAuth code', state: 'OAuth state', error: 'OAuth error' },
  'api/learn/section-cache-payload.get.ts': { sectionId: 'Convex replay scope', courseId: 'Convex replay scope', folderId: 'Convex replay scope' },
  'api/learn/tutor.post.ts': { studySessionId: 'Convex session tutor scope', submissionId: 'Convex evidence link check' },
  'api/quiz/assess-attempt.post.ts': { attemptId: 'Convex attempt lookup' },
  'api/quiz/generate.post.ts': { folderId: 'teaching guard', resourceIds: 'teaching scope and pilot inputs', taskId: 'pilot inputs' },
  'api/quiz/topics.post.ts': { folderId: 'teaching guard', resourceIds: 'teaching scope and pilot inputs' },
  'api/rag/chat.post.ts': { folderId: 'help admission', 'scope.folderIds': 'help admission and folder scope', 'scope.fileIds': 'help admission and document scope' },
  'api/rag/search.post.ts': { folderId: 'help admission' },
}

function nitroInputFields(source: ts.SourceFile) {
  const aliases = new Map(source.statements.filter(ts.isTypeAliasDeclaration).map(statement => [statement.name.text, statement.type]))
  const fields = new Set<string>()
  const queries = new Set<string>()
  const field = (node: ts.TypeNode, path = '') => {
    if (ts.isTypeLiteralNode(node)) {
      for (const member of node.members) {
        if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name) || !member.type) continue
        const name = path ? `${path}.${member.name.text}` : member.name.text
        if (pilotStringTargets(name).length || /(?:Id|Ids|Target|Reference|Token)$/u.test(name) || name === 'target') fields.add(name)
        else field(member.type, name)
      }
    }
    else if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const alias = aliases.get(node.typeName.text)
      if (alias) field(alias, path)
    }
    else if (ts.isUnionTypeNode(node)) for (const member of node.types) field(member, path)
    else if (ts.isArrayTypeNode(node)) field(node.elementType, path)
  }
  visit(source, node => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
    if (node.expression.text === 'readBody' && node.typeArguments?.[0]) field(node.typeArguments[0])
    if (node.expression.text === 'getRouterParam' && node.arguments[1] && ts.isStringLiteral(node.arguments[1])) fields.add(node.arguments[1].text)
    if (node.expression.text === 'getQuery' && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) queries.add(node.parent.name.text)
  })
  visit(source, node => {
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && queries.has(node.expression.text)) fields.add(node.name.text)
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      const input = ts.isAsExpression(node.initializer) ? node.initializer.expression : node.initializer
      if (ts.isIdentifier(input) && queries.has(input.text)) {
        for (const element of node.name.elements) fields.add((element.propertyName ?? element.name).getText(source))
      }
    }
  })
  fields.delete('idempotencyKey')
  fields.delete('artifact.audioProfileId')
  return [...fields].sort()
}

test('each Nitro API route has an audited scope boundary or a non-teaching purpose', () => {
  const server = resolve(root, 'server')
  const files = ts.sys.readDirectory(server, ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx'], ['**/*.test.ts'], ['api/**/*', 'routes/**/*', 'routes/.well-known/**/*'])
  expect(files.map(path => relative(server, path)).sort()).toEqual(Object.keys(routes).sort())
  for (const [path, boundary] of Object.entries(routes)) {
    const source = readFileSync(resolve(server, path), 'utf8')
    expect(source, path).toContain(boundary)
    expect(nitroInputFields(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)), path).toEqual(Object.keys(nitroInputs[path] ?? {}).sort())
    if (!path.includes('/calendar/') && !path.startsWith('api/e2e/')) expect(source, path).toContain('export default definePilotRoute(')
  }
})

test('Convex HTTP registers only auth, the calendar webhook, and the M3 MCP/BYOK/Billing bridges', async () => {
  vi.stubEnv('SITE_URL', 'https://inventory.example')
  vi.stubEnv('BETTER_AUTH_SECRET', 'inventory-test-secret-only-00000000')
  try {
    const { default: http } = await import('../../convex/http')
    expect(http.getRoutes().map(([path, method]) => `${method} ${path}`).sort()).toEqual([
      'GET /.well-known/openid-configuration',
      'GET /api/auth/*',
      'POST /api/auth/*',
      'POST /learn-m3/billing/bridge',
      'POST /learn-m3/byok/bridge',
      'POST /learn-m3/mcp/bridge',
      'POST /learn-v2/calendar/webhook',
    ])
  } finally {
    vi.unstubAllEnvs()
  }
})
