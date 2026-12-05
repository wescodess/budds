import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { missingId, ordinarySpace, ordinaryUser } from './fixtures'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|measurement-learner' }
const userId = learner.tokenIdentifier

const REPORT_VERSION = 'learn-v2.measurement-report.v3'
const REPORT_QUERY_VERSION = 'learn-v2.measurement-report-query.v1'
const PUBLIC_API_VERSION = 'learn-v2.public-api.v1'
const RESPONSE_VERSION = 'learn-v2.responses.v1'
const POST_SEAL_VERSION = 'learn-v2.post-seal-teaching.v1'

async function signedInUser(t: Backend) {
  await ordinaryUser(t, learner)
}

function reportRunId() {
  return missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>
}

function reportGrantId() {
  return missingId('learnMeasurementReportViewerGrants') as Id<'learnMeasurementReportViewerGrants'>
}

function assessmentOpportunityId() {
  return missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>
}

function responseId() {
  return missingId('learnResponses') as Id<'learnResponses'>
}

function familyId() {
  return missingId('learnMeasurementFamilies') as Id<'learnMeasurementFamilies'>
}

function requestReportInput(withIdentity: boolean) {
  return async (t: Backend): Promise<Input> => {
    await signedInUser(t)
    return {
      ...(withIdentity ? { identity: learner } : {}),
      args: {
        version: REPORT_QUERY_VERSION,
        viewerGrantId: reportGrantId(),
        idempotencyKey: 'parity-report-req-1',
        enrollmentStartAt: CLOCK - 7 * 86_400_000,
        enrollmentEndAt: CLOCK - 86_400_000,
        cutoff: CLOCK,
      },
    }
  }
}

function runOnlyInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: { reportRunId: reportRunId() },
  }))
}

function saveSourcePageInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: {
      reportRunId: reportRunId(),
      sequence: 1,
      rows: [],
    },
  }))
}

function commitBuildBatchInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: {
      reportRunId: reportRunId(),
      ownerIndex: 0,
      after: 0,
      next: 0,
      isDone: true,
      bytes: 0,
      sequence: 1,
      rows: [],
    },
  }))
}

function prepareComputedReportInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: {
      reportRunId: reportRunId(),
      inputDigest: `sha256:${'a'.repeat(64)}`,
      rosterDigest: `sha256:${'b'.repeat(64)}`,
      bootstrapSeed: `sha256:${'c'.repeat(64)}`,
      inputBytes: 0,
      episodeCount: 0,
      sourceCoverage: 'complete',
    },
  }))
}

function saveCellPageInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: {
      reportRunId: reportRunId(),
      sequence: 1,
      cells: [],
    },
  }))
}

function sealReportInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: {
      reportRunId: reportRunId(),
      cellCount: 0,
      inputDigest: `sha256:${'a'.repeat(64)}`,
      publicationSummary: { populationAdmission: [] },
      emptyReason: 'not_admitted',
    },
  }))
}

function reportPageInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    identity: learner,
    args: {
      version: REPORT_VERSION,
      reportRunId: reportRunId(),
      cursor: null,
    },
  }))
}

function reportReferenceInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    identity: learner,
    args: {
      version: REPORT_VERSION,
      reportRunId: reportRunId(),
    },
  }))
}

function publishTeachingInput(t: Backend): Promise<Input> {
  return signedInUser(t).then(() => ({
    args: { submissionId: responseId() },
  }))
}

function sweepDueWorkInput(): Promise<Input> {
  return Promise.resolve({ args: {} })
}

export const measurementPlaneSetup = {
  // Measurement reports
  'reports-request-report': requestReportInput(true),
  async 'reports-discover-reports'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: { version: REPORT_VERSION },
    }
  },
  'reports-begin-snapshot': requestReportInput(false),
  'scheduled-reports-begin-snapshot': requestReportInput(false),
  'reports-daily-refresh': requestReportInput(false),
  'scheduled-reports-daily-refresh': requestReportInput(false),
  'reports-pin-owners': runOnlyInput,
  'scheduled-reports-pin-owners': runOnlyInput,
  'reports-read-build-state': runOnlyInput,
  async 'reports-read-inventory-page'(t) {
    await signedInUser(t)
    return {
      args: {
        reportRunId: reportRunId(),
        ownerIndex: 0,
        after: 0,
      },
    }
  },
  async 'reports-read-evidence-link-page'(t) {
    await signedInUser(t)
    return {
      args: {
        reportRunId: reportRunId(),
        ownerIndex: 0,
        submissionId: responseId(),
        cursor: null,
      },
    }
  },
  async 'reports-validate-evidence-batch'(t) {
    await signedInUser(t)
    return {
      args: {
        reportRunId: reportRunId(),
        ownerIndex: 0,
        submissionId: responseId(),
        linkIds: [],
      },
    }
  },
  'reports-save-source-page': saveSourcePageInput,
  'scheduled-reports-save-source-page': saveSourcePageInput,
  'reports-commit-build-batch': commitBuildBatchInput,
  'scheduled-reports-commit-build-batch': commitBuildBatchInput,
  'reports-prepare-computed': prepareComputedReportInput,
  'scheduled-reports-prepare-computed': prepareComputedReportInput,
  'reports-save-cell-page': saveCellPageInput,
  'scheduled-reports-save-cell-page': saveCellPageInput,
  'reports-seal-report': sealReportInput,
  'scheduled-reports-seal-report': sealReportInput,
  'reports-finalize-report': runOnlyInput,
  'scheduled-reports-finalize-report': runOnlyInput,
  'reports-get-report': reportReferenceInput,
  'reports-get-report-cells': reportPageInput,
  'reports-export-aggregate': reportPageInput,
  'reports-read-manifest': reportReferenceInput,
  async 'reports-read-view'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: { version: REPORT_VERSION },
    }
  },
  'reports-read-cells': reportPageInput,
  'reports-export-page': reportPageInput,
  'reports-download-page': reportPageInput,

  // Measurement items (queries)
  async 'measurement-items-get-validated-family'(t) {
    await signedInUser(t)
    return {
      args: {
        tokenIdentifier: userId,
        familyId: familyId(),
      },
    }
  },
  async 'measurement-items-get-unused-reserve'(t) {
    await signedInUser(t)
    return {
      args: {
        tokenIdentifier: userId,
        familyId: familyId(),
        excludedCaseIds: [],
      },
    }
  },

  // Measurement due work
  async 'due-work-list-faults'() {
    return {
      args: { state: 'parked', limit: 10 },
    }
  },
  'due-work-sweep': sweepDueWorkInput,
  'scheduled-due-work-sweep': sweepDueWorkInput,

  // Assessments
  async 'assessments-get-assessment'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: PUBLIC_API_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
      },
    }
  },
  async 'assessments-get-assessment-state'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: PUBLIC_API_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
      },
    }
  },
  async 'assessments-grant-delivery'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: PUBLIC_API_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
        expectedRevision: 1,
        idempotencyKey: 'parity-grant-del-1',
      },
    }
  },
  async 'assessments-get-post-seal-teaching'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: POST_SEAL_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
      },
    }
  },

  // Responses
  async 'responses-accept-response'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: RESPONSE_VERSION,
        idempotencyKey: 'parity-accept-resp-1',
        response: {
          target: { responseSlotId: missingId('learnResponseSlots') as Id<'learnResponseSlots'> },
          expectedRevision: 1,
          payload: { kind: 'text', text: 'Ordinary response' },
        },
      },
    }
  },
  async 'responses-get-state'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: PUBLIC_API_VERSION,
        target: { assessmentOpportunityId: assessmentOpportunityId() },
      },
    }
  },
  async 'responses-terminalize'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: PUBLIC_API_VERSION,
        target: { assessmentOpportunityId: assessmentOpportunityId() },
        expectedRevision: 1,
        idempotencyKey: 'parity-term-resp-1',
        reason: 'cancelled',
      },
    }
  },

  // Post-seal teaching
  async 'post-seal-get-citation-source'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        postSealReference: {
          version: POST_SEAL_VERSION,
          assessmentOpportunityId: assessmentOpportunityId(),
        },
        sourceRef: 'src-1',
      },
    }
  },
  async 'post-seal-open-practice'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: POST_SEAL_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
      },
    }
  },
  async 'post-seal-publish-feedback'(t) {
    await signedInUser(t)
    return {
      identity: learner,
      args: {
        version: POST_SEAL_VERSION,
        assessmentOpportunityId: assessmentOpportunityId(),
      },
    }
  },
  'post-seal-publish-teaching': publishTeachingInput,
  'scheduled-post-seal-publish-teaching': publishTeachingInput,

  // Artifact lineage queries
  async 'artifact-lineage-resolve'(t) {
    const { documentId } = await ordinarySpace(t, userId, learner)
    return {
      identity: learner,
      args: {
        reference: {
          artifact: { kind: 'document', id: documentId },
          key: 'doc-key',
          revision: 'rev-1',
          payloadDigest: `sha256:${'a'.repeat(64)}`,
        },
      },
    }
  },
  async 'artifact-lineage-resolve-for-record'(t) {
    const { documentId } = await ordinarySpace(t, userId, learner)
    return {
      identity: learner,
      args: {
        reference: {
          artifact: { kind: 'document', id: documentId },
          key: 'doc-key',
          revision: 'rev-1',
          payloadDigest: `sha256:${'a'.repeat(64)}`,
        },
        ownerRecord: { kind: 'document', id: documentId },
      },
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
