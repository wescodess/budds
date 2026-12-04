import type { Id } from '../../../../convex/_generated/dataModel'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'
import { missingId, ordinaryCanvasGraph, ordinaryUser } from './fixtures'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|inert-learner' }
const userId = learner.tokenIdentifier

async function entitledInertCanvas(t: Backend) {
  await ordinaryUser(t, learner)
  const graph = await ordinaryCanvasGraph(t, userId)
  await t.run(async (ctx) => {
    const user = await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', userId)).unique()
    if (!user) throw new Error('Ordinary user missing')
    await ctx.db.patch(user._id, {
      learnV2Entitlement: { enabled: true, updatedAt: CLOCK },
      learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: CLOCK },
    })
  })
  return graph
}

async function beginFamilyInput(): Promise<Input> {
  return {
    args: {
      tokenIdentifier: userId,
      studySessionId: missingId('studySessions') as Id<'studySessions'>,
      expectedSessionRevision: 1,
      familyKey: 'parity.family.v1',
      revision: 1,
      coreFormCount: 2,
      equivalenceVersion: 'parity.eq.v1',
      equivalenceDescriptorJson: '{}',
      idempotencyKey: 'parity_begin_family_01',
    },
  }
}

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
  'due-work-requeue': requeueDueWorkInput,
  'scheduled-due-work-requeue': requeueDueWorkInput,
  async 'mastery-accept-submission'(t) {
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
  async 'cron-purge-report-access-audits'() {
    return {}
  },
  async 'adaptive-access-set-local-e2e'() {
    return {
      identity: learner,
      args: { enabled: true },
    }
  },
  async 'scheduled-adaptive-access-set-cohort'() {
    return {
      args: { enabled: false },
    }
  },
  'measurement-items-begin-family': beginFamilyInput,
  'scheduled-measurement-items-begin-family': beginFamilyInput,
  async 'adaptive-canvas-prepare-session'(t) {
    const graph = await entitledInertCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: graph.studySessionId,
        expectedSessionRevision: 1,
        idempotencyKey: 'parity_canvas_prepare_01',
      },
    }
  },
  async 'adaptive-canvas-start-session'(t) {
    const graph = await entitledInertCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: graph.studySessionId,
        expectedSessionRevision: 1,
        expectedContentRevision: 1,
        idempotencyKey: 'parity_canvas_start_01',
      },
    }
  },
  async 'adaptive-canvas-get-delivery'(t) {
    await entitledInertCanvas(t)
    return {
      identity: learner,
      args: {
        threadId: missingId('learningThreads') as Id<'learningThreads'>,
        idempotencyKey: 'parity_canvas_delivery_01',
      },
    }
  },
  async 'learn-v2-session-get-content-delivery'(t) {
    const graph = await entitledInertCanvas(t)
    return {
      identity: learner,
      args: {
        studySessionId: graph.studySessionId,
        idempotencyKey: 'parity_session_delivery_01',
      },
    }
  },
  async 'assistance-admit-help'(t) {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.help-admission.v1',
        kind: 'chat',
        idempotencyKey: 'parity_admit_help_01',
        scope: null,
      },
    }
  },
  async 'assistance-deliver-help'(t) {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.help-admission.v1',
        kind: 'chat',
        idempotencyKey: 'parity_deliver_help_01',
        scope: null,
      },
    }
  },
  async 'assistance-authorize-assistance'(t) {
    await ordinaryUser(t, learner)
    return {
      identity: learner,
      args: {
        version: 'learn-v2.public-api.v1',
        kind: 'chat',
        idempotencyKey: 'parity_authorize_assistance_01',
      },
    }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
