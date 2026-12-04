import { api, internal } from '../../../../convex/_generated/api'
import type { Backend } from '../../convex-test-adapter'
import type { Input } from '../../model'

const learner = { name: 'Ordinary learner', tokenIdentifier: 'https://fixture.invalid|today-learner' }
const missingOpportunity = '99999learnAssessmentOpportunities'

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
    return { identity: learner, args: { assessmentOpportunityId: missingOpportunity, ledgerRevision: 1 } }
  },
} satisfies Record<string, (t: Backend) => Promise<Input>>
