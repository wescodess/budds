/// <reference types="vite/client" />
import { describe, expect, test } from 'vitest'
import schema from './schema'
import { artifactContentProjection } from './lib/learnV2ArtifactLineage'
import lineageSource from './lib/learnV2ArtifactLineage.ts?raw'

// Every producer field must be deliberately classified. A newly added field
// fails this guard until its content or exclusion policy is recorded here.
// Projected includes identity, joins, membership and ordering, not just text.
const coverage = {
  sessionContentBlocks: {
    projected: ['_id', 'userId', 'sessionContentId', 'order', 'kind', 'content', 'claimOrdersJson'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'The pilot boundary checks scope before projecting teaching content.',
      surfaceId: 'Phase D3 v2 surface identity is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      surfaceRole: 'Phase D3 v2 surface role metadata is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      surfacePath: 'Phase D3 v2 canonical surface path is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      provenanceTier: 'Phase D3 v2 provenance tier metadata is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      releaseBoundary: 'Phase D3 v2 release-boundary state is server disclosure policy metadata, not B1 v1 block content.',
      caseRole: 'Phase D3 v2 case-role assignment is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      caseAlias: 'Phase D3 v2 case alias is an internal candidate label outside B1 v1 block content projection.',
      targetObjectiveId: 'Phase D3 v2 per-surface target objective link is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      feedbackMode: 'Phase D3 v2 formative feedback mode is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      evaluationStatus: 'Phase D3 v2 formative evaluation status is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      richBodyJson: 'Phase D3 v2 rich-body storage is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      bindingManifestJson: 'Phase D3 v2 UTF-16 range binding manifest is internal verification metadata outside B1 v1 block projection.',
      fadedPracticeJson: 'Phase D3 v2 faded-practice payload is default-off behind Phase D epoch controls and outside B1 v1 block projection.',
      canonicalTextDigest: 'Phase D3 v2 canonical text digest is an internal integrity hash outside B1 v1 block content projection.',
    },
  },
  sessionContent: {
    projected: ['_id', 'userId', 'studySessionId', 'studyPlanRevisionId', 'blueprintRevisionId', 'objectiveId', 'revision', 'inputDigest', 'candidateDigest', 'assessmentRubricSnapshot', 'generatorVersion', 'assessmentOpportunityId', 'assessmentPurpose'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      pilotSpaceId: 'The pack proof pins this scope separately from the lesson payload.',
      providerModel: 'Provider diagnostics are not teaching content.',
      providerRequestId: 'Provider diagnostics are not teaching content.',
      modelRoutingVersion: 'Internal model routing provenance is not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      publishedAt: 'Publication time is operational, not content.',
      teachingExecutionRef: 'Internal teaching execution stamp controls arm isolation outside the teaching content projection.',
      contentVersion: 'Phase D3 v2 content contract version is default-off behind Phase D epoch controls and outside B1 v1 projection.',
      proseCoverageVersion: 'Phase D3 v2 prose-coverage version is verification policy metadata outside B1 v1 teaching projection.',
      richContentVersion: 'Phase D3 v2 rich-content contract version is default-off behind Phase D epoch controls and outside B1 v1 projection.',
      briefSnapshotId: 'Internal Learner Brief snapshot reference is non-prose generation provenance outside B1 v1 teaching projection.',
      teachingAvailability: 'Phase D3 v2 teaching availability mode is policy metadata outside B1 v1 teaching content projection.',
      assessmentEligibility: 'Phase D3 v2 assessment eligibility classification is policy metadata outside B1 v1 teaching projection.',
      retrievalApplicability: 'Phase D3 v2 retrieval applicability classification is policy metadata outside B1 v1 teaching projection.',
      verificationReceipt: 'Phase D3 v2 publication verification receipt is internal verification metadata outside B1 v1 projection.',
      remediationManifestJson: 'Phase D3 v2 remediation manifest snapshot is internal digest-verification provenance outside B1 v1 projection.',
      surfaceManifestDigest: 'Phase D3 v2 surface manifest digest is an internal integrity hash outside B1 v1 teaching projection.',
      verifierRequestDigest: 'Phase D3 v2 verifier request digest is internal verification provenance outside B1 v1 teaching projection.',
      hasLearnerBriefDependencies: 'Internal reverse-invalidation presence flag tracks Brief dependency rows outside B1 v1 teaching projection.',
      publicSourceSnapshotIds: 'Internal public web source dependency manifest enforces live downstream rights authority and rollback fail-closed reads outside B1 v1 teaching projection.',
      publicSourceAuditStatus: 'Internal downstream public-source provenance audit marker tracks enabled-mode backfill state outside B1 v1 teaching projection.',
    },
  },
  sessionContentClaims: {
    projected: ['_id', 'userId', 'sessionContentId', 'order', 'claim', 'verifierVersion', 'confidence'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'The pilot boundary checks scope before projecting teaching content.',
      provenanceTier: 'Phase D3 v2 claim provenance tier is default-off behind Phase D epoch controls and outside B1 v1 projection.',
      evidenceGroup: 'Phase D3 v2 claim evidence group is default-off behind Phase D epoch controls and outside B1 v1 projection.',
      targetObjectiveId: 'Phase D3 v2 claim target objective link is default-off behind Phase D epoch controls and outside B1 v1 projection.',
      t1AttributionDigest: 'Phase D3 v2 T1 attribution digest is an internal verification hash outside B1 v1 claim projection.',
    },
  },
  learnClaimSupports: {
    projected: ['_id', 'userId', 'sessionContentClaimId', 'sourceSnapshotId', 'entailment', 'verifierVersion', 'confidence', 'conflictStatus'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'The pilot boundary checks scope before projecting teaching content.',
      sourceExcerptId: 'The consumer returns snapshot identity, not excerpt identity; source access is checked by the manifest.',
      evidenceStatus: 'Current evidence availability is checked separately from the immutable pin.',
    },
  },
  documents: {
    projected: ['_id', 'userId', 'fileId', 'fileSize', 'r2Key', 'sourceType', 'sourceUrl', 'mimeType', 'contentHash', 'sourceRevision'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      folderId: 'Access is checked by liveFolder; a document move preserves content and history.',
      pilotScoped: 'Pilot scope is resolved by the access boundary before the content projection.',
      filename: 'Organizational filename; backing revision, hash and object identify content.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      failureReason: 'Failure diagnostics are separate from current lifecycle admission.',
      indexJobId: 'Index attempt identity does not change backing content.',
      indexingStartedAt: 'The Today ledger checks this timestamp for availability. Backing content is pinned separately.',
      hasTodayAuthorities: 'Internal marker for journaling authority loss to affected Today checks.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
    },
  },
  quizQuestions: {
    projected: ['_id', 'quizId', 'userId', 'order', 'question', 'type', 'options', 'correctAnswer', 'gradingCriteria', 'explanation', 'sourceDocumentId', 'sourceChunkContent', 'correctedAnswer', 'correctedExplanation'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      sourceFilename: 'Display filename; the source document identity and chunk content are pinned.',
      flagged: 'Moderation marker; any corrected content is pinned separately.',
      flaggedAt: 'Moderation timestamp, not content.',
    },
  },
  courseSections: {
    projected: ['_id', 'courseId', 'userId', 'order', 'title', 'knowledgeType', 'contentBlocks'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'The teaching boundary verifies the section scope separately from its payload.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      failureNotice: 'Failure diagnostics are separate from current lifecycle admission.',
      practiceScore: 'Learner progress does not change teaching content.',
      masteryLevel: 'Learner progress does not change teaching content.',
      consecutiveReviewPasses: 'Learner progress does not change teaching content.',
      reviewHistory: 'Learner progress does not change teaching content.',
      completedAt: 'Completion time is operational, not content.',
      offlineAvailable: 'Cache availability does not change teaching content.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
    },
  },
  flashcardRoomVersions: {
    projected: ['_id', 'roomId', 'userId', 'prompt'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      title: 'Room/version label is organizational; the version prompt and retained cards are pinned.',
      origin: 'Editor/generator metadata, not original disclosure lineage.',
      requestedCardCount: 'Requested count is operational; actual card membership is pinned.',
      cardCount: 'Denormalized counter; actual card membership is pinned.',
      model: 'Generation diagnostics are not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  flashcardVersionCards: {
    projected: ['_id', 'versionId', 'roomId', 'userId', 'displayOrder', 'term', 'definition', 'metadata', 'sourceDocumentId', 'sourceChunkContent'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      sourceFilename: 'Display filename; the source document identity and chunk content are pinned.',
      updatedAt: 'Update time does not change teaching content.',
    },
  },
  flashcardRoomCards: {
    projected: ['_id', 'roomId', 'userId', 'displayOrder', 'term', 'definition', 'metadata', 'sourceDocumentId', 'sourceChunkContent', 'correctedDefinition'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      sourceFilename: 'Display filename; the source document identity and chunk content are pinned.',
      updatedAt: 'Update time does not change teaching content.',
      flagged: 'Moderation marker; any corrected content is pinned separately.',
      flaggedAt: 'Moderation timestamp, not content.',
    },
  },
  audioOverviews: {
    projected: ['_id', 'userId', 'folderId', 'roomId', 'episodeId', 'finalArtifactId', 'title', 'turns', 'voiceProfile', 'hostNames', 'preferences', 'totalDurationMs', 'sourceDocumentIds', 'scopeDocIds', 'courseScoped'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      failureReason: 'Failure diagnostics are separate from current lifecycle admission.',
      model: 'Generation diagnostics are not teaching content.',
      shareToken: 'Sharing state does not change teaching content.',
      publishedAt: 'Publication time is operational, not content.',
      pilotScoped: 'Pilot scope controls admission outside the teaching projection.',
    },
  },
  audioOverviewInterjections: {
    projected: ['_id', 'userId', 'audioOverviewId', 'insertedAfterTurnIndex', 'answerTurns', 'taskId'],
    excluded: {
      _creationTime: 'Database timestamp is operational, not generated answer content.',
      question: 'Learner question remains owner work, outside teaching identity and cases.',
      model: 'Provider diagnostics do not change the generated answer.',
      chatMessageId: 'Conversation attribution is not generated answer content.',
    },
  },
  audioOverviewInterjectionsV2: {
    projected: ['_id', 'userId', 'audioOverviewId', 'episodeId', 'sourceManifestId', 'jobId', 'insertedAfterTurnIndex', 'utteranceCount', 'artifactId', 'audioProfileId', 'audioProfileVersion', 'renderer', 'hostAVoice', 'hostBVoice'],
    excluded: {
      _creationTime: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      pilotScoped: 'The access boundary checks pilot scope before projecting the answer.',
      question: 'Learner question remains owner work, outside teaching identity and cases.',
      idempotencyKey: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      model: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      status: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      quotaDate: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      budgetReservedMicrousd: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      estimatedCostMicrousd: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      scriptingClaimedAt: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      renderAttemptedAt: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      error: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      createdAt: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      updatedAt: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
      completedAt: 'Readiness, quota, retry or provider diagnostics are independent of the generated answer pin.',
    },
  },
  audioOverviewInterjectionUtterances: {
    projected: ['_id', 'interjectionId', 'episodeId', 'userId', 'order', 'speaker', 'text', 'claimText', 'evidenceQuotes'],
    excluded: {
      _creationTime: 'Server verification and generation diagnostics are not additional learner answer content.',
      claimId: 'Server verification and generation diagnostics are not additional learner answer content.',
      verificationUtteranceId: 'Server verification and generation diagnostics are not additional learner answer content.',
      verificationVersion: 'Server verification and generation diagnostics are not additional learner answer content.',
      verificationModel: 'Server verification and generation diagnostics are not additional learner answer content.',
      entailmentDecision: 'Server verification and generation diagnostics are not additional learner answer content.',
      entailmentReason: 'Server verification and generation diagnostics are not additional learner answer content.',
      createdAt: 'Server verification and generation diagnostics are not additional learner answer content.',
    },
  },
  audioOverviewInterjectionSources: {
    projected: ['interjectionId', 'utteranceId', 'manifestEntryId', 'episodeId', 'userId'],
    excluded: {
      _id: 'Link identity and insertion time are operational; resolved source membership is pinned.',
      _creationTime: 'Link identity and insertion time are operational; resolved source membership is pinned.',
      createdAt: 'Link identity and insertion time are operational; resolved source membership is pinned.',
    },
  },
  learningThreadArtifacts: {
    projected: ['_id', 'userId', 'threadId', 'activityId', 'artifactKind', 'revision', 'title', 'summary', 'r2ObjectKey'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'The pilot boundary checks scope before projecting teaching content.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      updatedAt: 'Update time does not change teaching content.',
    },
  },
  learnMeasurementItems: {
    projected: ['_id', 'userId', 'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'blueprintRecordRevision', 'assessmentContractVersion', 'assessmentContractDigest', 'depth', 'familyId', 'familyRevision', 'itemKey', 'revision', 'caseId', 'formLabel', 'reserve', 'prompt', 'declaredStimulus', 'promptDigest', 'responseSpec', 'deliveredOptions', 'scoringSpecId', 'scoringSpecRevision', 'scoringSpecDigest', 'generatorVersion', 'generationJobId', 'inputDigest', 'supportManifestDigest', 'publicationValidationId'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'Assessment admission verifies the item scope against the live Void.',
      storageVersion: 'Storage format marker, not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      evidenceStatus: 'Current evidence availability is checked separately from the immutable pin.',
      invalidatedAt: 'Revocation marker is checked separately from the immutable pin.',
      catalogRevision: 'Publication guard snapshot; current catalogue admission is checked separately.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
    },
  },
  learnMeasurementFamilies: {
    projected: ['_id', 'userId', 'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'blueprintRecordRevision', 'assessmentContractVersion', 'assessmentContractDigest', 'depth', 'familyKey', 'revision', 'recordRevision', 'equivalenceVersion', 'equivalenceDescriptor', 'coreFormCount', 'totalFormCount', 'validationId', 'validationArtifactDigest'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'Family admission verifies the family scope against the live Void.',
      hasTodayAuthorities: 'Internal marker for journaling family evidence loss to affected Today checks.',
      storageVersion: 'Storage format marker, not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      evidenceStatus: 'Current evidence availability is checked separately from the immutable pin.',
      invalidatedAt: 'Revocation marker is checked separately from the immutable pin.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      reasonCode: 'Lifecycle diagnostics are separate from immutable content.',
      pilotSpaceId: 'Family authority is verified against the live Void.',
      pilotReserve: 'Selects the optional form before staging. Published form membership is validated separately.',
    },
  },
  learnMeasurementScoringSpecs: {
    projected: ['_id', 'userId', 'learningVoidId', 'blueprintRevisionId', 'objectiveId', 'blueprintRecordRevision', 'assessmentContractVersion', 'assessmentContractDigest', 'depth', 'itemId', 'revision', 'digest', 'payload', 'referenceSolution', 'derivation', 'scoringBinding'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      pilotScoped: 'Scoring admission verifies the spec scope against the live assessment.',
      storageVersion: 'Storage format marker, not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      evidenceStatus: 'Current evidence availability is checked separately from the immutable pin.',
      invalidatedAt: 'Revocation marker is checked separately from the immutable pin.',
    },
  },
  audioOverviewEpisodes: {
    projected: ['_id', 'title', 'hostAVoice', 'hostBVoice', 'hostAName', 'hostBName', 'requestedLengthMinutes', 'complexity', 'sourceManifestId', 'outlineId', 'claimLedgerId', 'finalArtifactId', 'alignmentId'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      folderId: 'Access is checked by liveFolder; a document move preserves content and history.',
      roomId: 'Audio scope is checked separately; V2 playback identity is the episode.',
      schemaVersion: 'The V2 playback projection emits the canonical schema version 2.',
      model: 'Generation diagnostics are not teaching content.',
      audioProfileId: 'Renderer diagnostics; the actual returned voices are pinned.',
      audioProfileVersion: 'Renderer diagnostics; the actual returned voices are pinned.',
      renderer: 'Renderer diagnostics; the final media identity and checksum are pinned.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      sceneCount: 'Denormalized count; actual ordered scenes are pinned.',
      utteranceCount: 'Denormalized count; actual ordered utterances are pinned.',
      totalDurationMs: 'Playback returns the final media duration, which is pinned.',
      compatibilityOverviewId: 'The authoritative cross-pointer is checked by readAudioMedia.',
      failureReason: 'Failure diagnostics are separate from current lifecycle admission.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      updatedAt: 'Update time does not change teaching content.',
      publishedAt: 'Publication time is operational, not content.',
    },
  },
  audioOverviewAudioArtifacts: {
    projected: ['_id', 'storageProvider', 'objectKey', 'checksumSha256', 'byteLength', 'contentType', 'container', 'sampleRateHz', 'channelCount', 'bitsPerSample', 'durationMs'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      sceneId: 'Scene association is not exposed by the word-timing projection.',
      interjectionId: 'This projection is for final episode media, never an interjection.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      kind: 'Final-media kind is enforced by readAudioMedia, separately from content.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      etag: 'Provider cache metadata; content checksum and object identity are pinned.',
      rendererRequestId: 'Renderer diagnostics, not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      publishedAt: 'Publication time is operational, not content.',
    },
  },
  audioOverviewSourceManifests: {
    projected: ['revision', 'contentHash'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      folderId: 'Access is checked by liveFolder; a document move preserves content and history.',
      schemaVersion: 'The V2 playback projection emits the canonical schema version 2.',
      planFingerprint: 'Generation idempotency pin; resolved source manifest revision and hash are pinned.',
      entryCount: 'Denormalized count; actual ordered source entries are pinned.',
      frozenAt: 'Freeze time is operational; the immutable source revision and hash are pinned.',
    },
  },
  audioOverviewSourceManifestEntries: {
    projected: ['_id', 'order', 'sourceId', 'documentId', 'revision', 'contentHash', 'displayReference', 'objectKey'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      manifestId: 'Parent query scope; ordered manifest membership is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewOutlines: {
    projected: ['narrativeArc'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      learningObjectiveCount: 'Denormalized count; actual ordered objectives are pinned.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewLearningObjectives: {
    projected: ['order', 'text'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      outlineId: 'Parent query scope; ordered objectives and resolved sources are pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewOutlineSources: {
    projected: ['manifestEntryId', 'order'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      outlineId: 'Parent query scope; ordered objectives and resolved sources are pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewClaims: {
    projected: ['_id', 'claimId', 'text', 'status'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      ledgerId: 'Parent query scope; claim identity, body and resolved source joins are pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      order: 'Index order is operational where the consumer resolves links by identity.',
      verificationVersion: 'Verification diagnostics, not the returned supported content.',
      verificationModel: 'Verification diagnostics, not the returned supported content.',
      entailmentDecision: 'Verification diagnostics; returned supported-claim membership is pinned.',
      entailmentReason: 'Verification diagnostics, not the returned supported content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewClaimLedgers: {
    projected: [],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      taskId: 'Workflow parent; current artifact/source access is checked separately.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      claimCount: 'Denormalized count; actual supported claims are pinned.',
      supportedClaimCount: 'Denormalized count; actual supported claims are pinned.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewClaimSources: {
    projected: ['claimRecordId', 'manifestEntryId'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      ledgerId: 'Parent query scope; resolved supported-claim/source joins are pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewScenes: {
    projected: ['_id', 'order', 'title', 'narrativePurpose', 'targetDurationMs', 'durationMs'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      status: 'Lifecycle admission is checked separately; it is not teaching content.',
      currentAttempt: 'Render retry state; returned scene content is pinned.',
      audioArtifactId: 'Scene rendering pointer; standalone playback uses the pinned final media.',
      updatedAt: 'Update time does not change teaching content.',
    },
  },
  audioOverviewUtterances: {
    projected: ['_id', 'sceneId', 'order', 'sceneOrder', 'speaker', 'text', 'emotionalIntent', 'deliveryIntent', 'pauseAfterMs'],
    excluded: {
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      verificationUtteranceId: 'Verification identity, absent from playback; utterance content and joins are pinned.',
      verificationVersion: 'Verification diagnostics, not the returned supported content.',
      verificationModel: 'Verification diagnostics, not the returned supported content.',
      entailmentDecision: 'Verification diagnostics; returned supported-claim membership is pinned.',
      entailmentReason: 'Verification diagnostics, not the returned supported content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewUtteranceSources: {
    projected: ['utteranceId', 'manifestEntryId'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewUtteranceClaims: {
    projected: ['utteranceId', 'claimRecordId'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
  audioOverviewAlignments: {
    projected: ['status'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      artifactId: 'Current alignment/media association is checked by readAudioPlayback.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      aligner: 'Alignment diagnostics, not returned word content or timing.',
      alignerVersion: 'Alignment diagnostics, not returned word content or timing.',
      segmentCount: 'Progress count; actual completed word timings are pinned.',
      error: 'Alignment failure diagnostics, not teaching content.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
      updatedAt: 'Update time does not change teaching content.',
      completedAt: 'Completion time is operational, not content.',
    },
  },
  audioOverviewAlignmentSegments: {
    projected: ['utteranceId', 'wordIndex', 'word', 'startMs', 'endMs'],
    excluded: {
      _id: 'Internal join identity is not emitted for this row; resolved membership and teaching content are pinned.',
      _creationTime: 'Database timestamp is not content; actual returned index ordering is pinned.',
      alignmentId: 'Parent query scope; completed timings are pinned by utterance.',
      episodeId: 'Parent query scope; resolved playback membership is pinned.',
      sceneId: 'Scene association is not exposed by the word-timing projection.',
      jobId: 'Workflow parent, absent from the teaching projection.',
      userId: 'Ownership is checked separately; only resolved teaching fields are projected.',
      confidence: 'Alignment diagnostics are not returned word content or timing.',
      createdAt: 'Creation time is operational; returned content ordering is pinned separately.',
    },
  },
} as const

function fieldNames(validator: object): string[] {
  if ('fields' in validator) return Object.keys(validator.fields as object)
  if ('members' in validator) return [...new Set((validator.members as object[]).flatMap(fieldNames))]
  throw new Error('Producer schema must have an explicit object/union field classification')
}

describe.each(Object.keys(coverage) as Array<keyof typeof coverage>)('B1 projection schema coverage: %s', table => {
  test('classifies every schema field exactly once, with a reason for every exclusion', () => {
    const classification = coverage[table]
    const names = [...classification.projected, ...Object.keys(classification.excluded)]
    expect(names.length).toBe(new Set(names).size)
    expect(names.sort()).toEqual([...fieldNames(schema.tables[table].validator), '_id', '_creationTime'].sort())
    for (const reason of Object.values(classification.excluded)) expect(reason.trim().length).toBeGreaterThan(15)
  })
})

// metadata is only partially projected. Classify its children too, so a new
// nested source field cannot silently escape the pin through the parent label.
describe.each(['flashcardVersionCards', 'flashcardRoomCards'] as const)('B1 partial metadata coverage: %s', table => {
  test('classifies the source projection and its explicit diagnostic/label exclusions', () => {
    const metadata = schema.tables[table].validator.fields.metadata
    expect(fieldNames(metadata).sort()).toEqual(['model', 'origin', 'source'])
    expect(fieldNames(metadata.fields.source).sort()).toEqual(['chunkContent', 'documentId', 'filename'])
    const excluded = { model: 'Generation diagnostics are not teaching content.', origin: 'Editor metadata is not original disclosure lineage.', filename: 'Organizational source label; source identity and chunk content are projected.' }
    for (const reason of Object.values(excluded)) expect(reason.length).toBeGreaterThan(15)
  })
})

type CoveredTable = keyof typeof coverage
// Rows record every field the pure projection reads, including joins, filters and sort keys.
function projectionReads() {
  const reads = Object.fromEntries(Object.keys(coverage).map(table => [table, new Set<string>()])) as Record<CoveredTable, Set<string>>
  const row = (table: CoveredTable, fields: Record<string, unknown> = {}): never => new Proxy({ _id: `${table}-id`, userId: 'owner', ...fields }, {
    get(target, property, receiver) {
      if (typeof property === 'string') reads[table].add(property)
      return Reflect.get(target, property, receiver)
    },
    has(target, property) {
      if (typeof property === 'string') reads[table].add(property)
      return Reflect.has(target, property)
    },
  }) as never
  const cards = (table: 'flashcardVersionCards' | 'flashcardRoomCards') => [row(table, { displayOrder: 1, metadata: { source: { documentId: 'd', chunkContent: 'c' } } }), row(table, { displayOrder: 0 })]
  artifactContentProjection({ kind: 'session_block', block: row('sessionContentBlocks'), content: row('sessionContent'),
    evidence: { claims: [row('sessionContentClaims')], supports: [row('learnClaimSupports')] } })
  artifactContentProjection({ kind: 'document', document: row('documents') })
  artifactContentProjection({ kind: 'quiz_question', question: row('quizQuestions') })
  artifactContentProjection({ kind: 'section_block', section: row('courseSections'),
    linked: [{ kind: 'quiz', questions: [row('quizQuestions')] }, { kind: 'flashcard', cards: cards('flashcardRoomCards') }, null] })
  artifactContentProjection({ kind: 'flashcard_version', version: row('flashcardRoomVersions'), cards: cards('flashcardVersionCards') })
  artifactContentProjection({ kind: 'audio_overview', overview: row('audioOverviews'), playback: null })
  artifactContentProjection({ kind: 'audio_overview', overview: row('audioOverviews'), playback: {
    episode: row('audioOverviewEpisodes'), media: row('audioOverviewAudioArtifacts'), manifest: row('audioOverviewSourceManifests'),
    entries: [row('audioOverviewSourceManifestEntries', { _id: 'entry' })], outline: row('audioOverviewOutlines'), objectives: [row('audioOverviewLearningObjectives')],
    outlineSources: [row('audioOverviewOutlineSources', { manifestEntryId: 'entry' })], claims: [row('audioOverviewClaims', { _id: 'claim', status: 'supported' })],
    claimSources: [row('audioOverviewClaimSources', { claimRecordId: 'claim', manifestEntryId: 'entry' })], scenes: [row('audioOverviewScenes')],
    utterances: [row('audioOverviewUtterances', { _id: 'utterance' })], utteranceSources: [row('audioOverviewUtteranceSources', { utteranceId: 'utterance', manifestEntryId: 'entry' })],
    utteranceClaims: [row('audioOverviewUtteranceClaims', { utteranceId: 'utterance', claimRecordId: 'claim' })],
    segments: [1, 0].map(wordIndex => row('audioOverviewAlignmentSegments', { utteranceId: 'utterance', wordIndex, startMs: 0, endMs: 1 })) } })
  artifactContentProjection({ kind: 'learner_artifact', artifact: row('learningThreadArtifacts') })
  artifactContentProjection({ kind: 'measurement_item', item: row('learnMeasurementItems'), family: row('learnMeasurementFamilies'), spec: row('learnMeasurementScoringSpecs') })
  return reads
}

// Projected fields the bounded readers consume as joins, index order or a
// readiness gate before the pure projection runs.
const readerFields: Partial<Record<CoveredTable, readonly string[]>> = {
  audioOverviewInterjections: ['_id', 'userId', 'audioOverviewId', 'insertedAfterTurnIndex', 'answerTurns', 'taskId'],
  audioOverviewInterjectionsV2: ['_id', 'userId', 'audioOverviewId', 'episodeId', 'sourceManifestId', 'jobId', 'insertedAfterTurnIndex', 'utteranceCount', 'artifactId', 'audioProfileId', 'audioProfileVersion', 'renderer', 'hostAVoice', 'hostBVoice'],
  audioOverviewInterjectionUtterances: ['_id', 'interjectionId', 'episodeId', 'userId', 'order', 'speaker', 'text', 'claimText', 'evidenceQuotes'],
  audioOverviewInterjectionSources: ['interjectionId', 'utteranceId', 'manifestEntryId', 'episodeId', 'userId'],

  audioOverviews: ['episodeId', 'finalArtifactId'],
  audioOverviewEpisodes: ['sourceManifestId', 'outlineId', 'claimLedgerId', 'finalArtifactId', 'alignmentId'],
  audioOverviewSourceManifestEntries: ['order', 'objectKey'],
  audioOverviewLearningObjectives: ['order'],
  audioOverviewOutlineSources: ['order'],
  audioOverviewAlignments: ['status'],
}

describe('B2 projected fields are read', () => {
  const reads = projectionReads()
  test.each(Object.keys(coverage) as CoveredTable[])('%s: every projected field is read and no excluded field is', table => {
    const projected: readonly string[] = coverage[table].projected
    const readers = readerFields[table] ?? []
    const schemaFields = [...fieldNames(schema.tables[table].validator), '_id', '_creationTime']
    expect(projected.filter(field => !reads[table].has(field)).sort()).toEqual([...readers].sort())
    expect([...reads[table]].filter(field => schemaFields.includes(field) && !projected.includes(field))).toEqual([])
    for (const field of readers) expect(lineageSource).toMatch(new RegExp(`\\.${field}\\b|_and_${field}'`))
  })
})


test('#540 legacy answer and timing fields have an explicit nested projection', () => {
  const turns = schema.tables.audioOverviewInterjections.validator.fields.answerTurns.element
  expect(fieldNames(turns).sort()).toEqual(['speaker', 'text', 'audioFileId', 'durationMs', 'sourceIndex', 'wordTimings'].sort())
  expect(fieldNames(turns.fields.wordTimings.element).sort()).toEqual(['word', 'start', 'end'].sort())
})
