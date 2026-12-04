import { api, internal } from '../../../../convex/_generated/api'
import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|today-learner' }
const missingOpportunity = '99999learnAssessmentOpportunities'
const presentation = { assessmentOpportunityId: missingOpportunity, ledgerRevision: 1 }
const planExpiry = { learningVoidId: '99999learningVoids', idempotencyKey: 'parity-plan-expiry' }
const sessionMissed = { studySessionId: '99999studySessions', expectedSessionRevision: 1, idempotencyKey: 'parity-session-missed' }
const planReflow = { studyPlanRevisionId: '99999studyPlanRevisions', expectedPlanRecordRevision: 1, idempotencyKey: 'parity-plan-reflow' }

async function entitledLearner(t: Backend) {
  await t.withIdentity(learner).mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: learner.tokenIdentifier, enabled: true })
}

export const setup = {
  async 'coverage-cron-disabled'(t) {
    await entitledLearner(t)
    return {}
  },
  async 'check-presentation-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentation }
  },
  async 'access-availability-disabled'() {
    return { args: { enabled: true } }
  },
  async 'scheduled-access-availability-disabled'() {
    return { args: { enabled: true } }
  },
  async 'access-coverage-disabled'() {
    return { args: {} }
  },
  async 'scheduled-access-coverage-disabled'() {
    return { args: {} }
  },
  async 'presentation-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: presentation }
  },
  async 'scheduled-presentation-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: presentation }
  },
  async 'plan-expiry-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: planExpiry }
  },
  async 'scheduled-plan-expiry-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: planExpiry }
  },
  async 'session-missed-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: sessionMissed }
  },
  async 'scheduled-session-missed-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: sessionMissed }
  },
  async 'plan-reflow-budget-disabled'(t) {
    await entitledLearner(t)
    return { identity: learner, args: planReflow }
  },
  async 'scheduled-plan-reflow-budget-disabled'(t) {
    await entitledLearner(t)
    return { args: planReflow }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
