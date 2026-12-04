import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { missingId, ordinaryUser } from './fixtures'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|inert-learner' }
const userId = learner.tokenIdentifier

async function reportBatchInput(t: Backend): Promise<Input> {
  await ordinaryUser(t, learner)
  return {
    args: {
      reportRunId: missingId('learnMeasurementReportRuns') as Id<'learnMeasurementReportRuns'>,
    },
  }
}

async function purgeResponseCopiesInput(t: Backend): Promise<Input> {
  await ordinaryUser(t, learner)
  return {
    args: {
      userId,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
    },
  }
}

async function invalidateFamilyInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      familyId: missingId('learnMeasurementFamilies') as Id<'learnMeasurementFamilies'>,
      expectedRecordRevision: 1,
      reasonCode: 'retired',
    },
  }
}

async function sealedSubmissionInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
    },
  }
}

async function registerSealedScoringInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      receiptJson: '{}',
    },
  }
}

async function recordScoringReceiptInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      executionId: missingId('learnScoringExecutions') as Id<'learnScoringExecutions'>,
      resultJson: '{}',
    },
  }
}

async function failSealedScoringInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      leaseToken: 'parity_missing_lease_token',
    },
  }
}

async function commitSealedAttemptInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
      executionId: missingId('learnScoringExecutions') as Id<'learnScoringExecutions'>,
    },
  }
}

async function canvasSubmissionOutcomeInput(withIdentity: boolean): Promise<Input> {
  return {
    ...(withIdentity ? { identity: learner } : {}),
    args: {
      threadId: missingId('learningThreads') as Id<'learningThreads'>,
      activityId: 'parity_canvas_activity_01',
      submissionId: missingId('learnResponses') as Id<'learnResponses'>,
    },
  }
}

async function continueSweepInput(): Promise<Input> {
  return {
    args: {
      leaseId: 'parity_due_work_lease_01',
      target: 1_790_856_000_000,
    },
  }
}

async function dueWorkInput(): Promise<Input> {
  return {
    args: {
      userId,
      workId: missingId('learnMeasurementDueWork') as Id<'learnMeasurementDueWork'>,
      generation: 1,
    },
  }
}

async function materializeEligibilityInput(): Promise<Input> {
  return {
    args: {
      userId,
      fromCron: true,
    },
  }
}

async function requeueDueWorkInput(): Promise<Input> {
  return {
    args: {
      workIds: [missingId('learnMeasurementDueWork') as Id<'learnMeasurementDueWork'>],
    },
  }
}

export const inertWritersSetup = {
  'reports-build-batch-off': reportBatchInput,
  'scheduled-reports-build-batch-off': reportBatchInput,
  'retention-purge-response-copies': purgeResponseCopiesInput,
  'scheduled-retention-purge-response-copies': purgeResponseCopiesInput,
  'measurement-items-invalidate-family': invalidateFamilyInput,
  'scheduled-measurement-items-invalidate-family': invalidateFamilyInput,
  async 'mastery-score-submission'(t) {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.public-api.v1',
        submissionId: missingId('learnResponses') as Id<'learnResponses'>,
        idempotencyKey: 'parity_mastery_score_01',
      },
    }
  },
  'mastery-begin-sealed-scoring': sealedSubmissionInput,
  'scheduled-mastery-begin-sealed-scoring': sealedSubmissionInput,
  'mastery-register-sealed-scoring': registerSealedScoringInput,
  'scheduled-mastery-register-sealed-scoring': registerSealedScoringInput,
  'mastery-record-scoring-receipt': recordScoringReceiptInput,
  'scheduled-mastery-record-scoring-receipt': recordScoringReceiptInput,
  'mastery-fail-sealed-scoring': failSealedScoringInput,
  'scheduled-mastery-fail-sealed-scoring': failSealedScoringInput,
  'mastery-commit-sealed-attempt': commitSealedAttemptInput,
  'scheduled-mastery-commit-sealed-attempt': commitSealedAttemptInput,
  'adaptive-canvas-record-submission-outcome': () => canvasSubmissionOutcomeInput(true),
  'scheduled-adaptive-canvas-record-submission-outcome': () => canvasSubmissionOutcomeInput(false),
  'due-work-continue-sweep': continueSweepInput,
  'scheduled-due-work-continue-sweep': continueSweepInput,
  'due-work-process': dueWorkInput,
  'scheduled-due-work-process': dueWorkInput,
  'due-work-apply': dueWorkInput,
  'scheduled-due-work-apply': dueWorkInput,
  'due-work-materialize-eligibility': materializeEligibilityInput,
  'scheduled-due-work-materialize-eligibility': materializeEligibilityInput,
  async 'assistance-authorize-practice'(t) {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.post-seal-teaching.v1',
        assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'>,
        target: { responseSlotId: missingId('learnResponseSlots') as Id<'learnResponseSlots'> },
        expectedRevision: 1,
        kind: 'hint',
        idempotencyKey: 'parity_assistance_practice_01',
      },
    }
  },
  async 'cron-materialize-delayed-checks'() {
    return {}
  },
  async 'cron-purge-response-rejections'() {
    return {}
  },
  async 'cron-purge-report-access-audits'(t) {
    await t.run(async (ctx) => {
      await ctx.db.insert('learnMeasurementReportAccessAudits', {
        userId,
        reportRunId: null,
        action: 'manifest',
        status: 'disabled',
        createdAt: CLOCK - 400 * 86_400_000,
      })
    })
    return {}
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>

// Staged pending harness update: every union branch of `acceptMasterySubmission`
// requires a measurement-plane ID (`learnAssessmentOpportunities` / `learnResponseSlots`),
// so `requireOwnedResponseTarget` rejects before `disabledResponseReceipt()`, while
// `requiredMeasurementIds` in `inert.ts` currently inspects only `object` validators.
export const inertPendingHarnessSetup = {
  async 'mastery-accept-submission'(t: Backend): Promise<Input> {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        submission: {
          version: 'learn-v2.responses.v1',
          idempotencyKey: 'parity_mastery_accept_01',
          response: {
            target: { assessmentOpportunityId: missingId('learnAssessmentOpportunities') as Id<'learnAssessmentOpportunities'> },
            expectedRevision: 1,
            payload: { kind: 'text', text: 'Ordinary response' },
          },
        },
      },
    }
  },
  'due-work-requeue': requeueDueWorkInput,
  'scheduled-due-work-requeue': requeueDueWorkInput,
} satisfies Record<string, (t: Backend) => Promise<Input>>
