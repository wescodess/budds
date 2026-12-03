import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import { ADAPTIVE_V2_PILOT_MANIFEST, adaptiveV2PilotDecision, isFiniteAdaptiveV2PilotManifest } from '../../shared/adaptive-v2-pilot-policy'
import { pilotMarkerForOwner, pilotWriteContext } from './learnV2PilotBoundary'
import { privacyDigest } from './learnV2ResponsePrivacy'

type ReadCtx = QueryCtx | MutationCtx
type Scope = { userId: string, learningVoidId: Id<'learningVoids'> }
type Event = Doc<'learnPilotCanvasManifestEvents'>
type CanvasPins = { version: string | undefined, contract: string, evaluation: string }
const activityContract = 'learn-adaptive.activity-contract.v1'
const evaluationContract = 'learn-adaptive.evaluation.v1'
const maxEvents = 64

function currentAuthority(ctx: ReadCtx, scope: Scope, time: number) {
  return ctx.db.query('learnPilotCanvasManifestEvents').withIndex('by_userId_and_learningVoidId_and_effectiveAt', q =>
    q.eq('userId', scope.userId).eq('learningVoidId', scope.learningVoidId).lte('effectiveAt', time)).order('desc').first()
}

async function configuredAuthority(userId: string): Promise<Event['authority']> {
  const manifest = ADAPTIVE_V2_PILOT_MANIFEST
  if (!isFiniteAdaptiveV2PilotManifest(manifest)) return null
  const { version, startsAt, endsAt, modelPolicies } = manifest
  if (modelPolicies.length > 64 || modelPolicies.reduce((length, { model }) => length + model.length, 0) > 1024)
    throw new Error('Canvas manifest exceeds the journal budget')
  const start = Date.parse(startsAt)
  const models = modelPolicies.map(({ model }) => model).sort()
  const model = models[0]
  if (!model) return null
  const learnerHash = await privacyDigest(['adaptive-v2-pilot-cohort.v1', userId])
  const approved = adaptiveV2PilotDecision(process.env.LEARN_ADAPTIVE_V2_PILOT_MANIFEST, {
    model, now: start, activityContractVersion: activityContract, evaluationContractVersion: evaluationContract, learnerHash,
  }, manifest).allowed
  return approved ? { version, startsAt: start, endsAt: Date.parse(endsAt), models } : null
}

export async function writePilotCanvasManifest(ctx: MutationCtx, scope: Scope, initialize = false) {
  const marker = await pilotMarkerForOwner(ctx, scope.userId, { learningVoidId: scope.learningVoidId })
  if (!marker || marker.retirement) return null
  const effectiveAt = Date.now()
  const previous = await currentAuthority(ctx, scope, effectiveAt)
  if (initialize && previous) return previous._id
  const authority = await configuredAuthority(scope.userId)
  if (initialize && !authority) return null
  if (previous && await privacyDigest(previous.authority) === await privacyDigest(authority)) return previous._id
  const writer = pilotWriteContext(ctx, { ...scope, markerId: marker._id })
  return await writer.db.insert('learnPilotCanvasManifestEvents', { ...scope, effectiveAt, authority })
}

function allows(authority: Event['authority'] | undefined, model: string, pins: CanvasPins, at: number) {
  return !!authority && authority.version === pins.version && activityContract === pins.contract && evaluationContract === pins.evaluation
    && authority.models.includes(model) && authority.startsAt <= at && at < authority.endsAt
}

export async function pilotCanvasManifestAllows(ctx: ReadCtx, scope: Scope, model: string, pins: CanvasPins, at = Date.now()) {
  const current = await currentAuthority(ctx, scope, at)
  return allows(current?.authority, model, pins, at)
}

export async function pilotCanvasManifestCoverage(ctx: ReadCtx, row: Doc<'learnAssessmentOpportunities'>,
  requireCoverage: boolean): Promise<'covered' | 'lost' | 'incomplete'> {
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) return requireCoverage ? 'lost' : 'covered'
  const pins = { version: row.contextPins.canvas.pilotConfigurationVersion, contract: activityContract,
    evaluation: row.contextPins.canvas.evaluationVersion }
  const model = row.scoringBinding.kind === 'model' ? row.scoringBinding.requestedModel : ''
  const start = requireCoverage ? row.openAt : row.openAt - 1
  const [opening, changes] = await Promise.all([
    currentAuthority(ctx, row, start),
    ctx.db.query('learnPilotCanvasManifestEvents').withIndex('by_userId_and_learningVoidId_and_effectiveAt', q =>
      q.eq('userId', row.userId).eq('learningVoidId', row.learningVoidId).gt('effectiveAt', start).lt('effectiveAt', row.closeAt)).take(maxEvents + 1),
  ])
  if (changes.length > maxEvents) return 'incomplete'
  const journal = new Map(changes.map(change => [change.effectiveAt, change.authority]))
  const times = [start, ...journal.keys(), row.closeAt]
  let observedAuthority = requireCoverage
  for (let index = 0; index < times.length - 1; index++) {
    const from = times[index]!
    const until = times[index + 1]!
    const authority = index === 0 ? opening?.authority : journal.get(from)
    const firstAvailableAt = observedAuthority ? from : Math.max(from, authority?.startsAt ?? from)
    if (!observedAuthority) {
      if (firstAvailableAt >= until || !allows(authority, model, pins, firstAvailableAt)) continue
      observedAuthority = true
    }
    if (!allows(authority, model, pins, firstAvailableAt) || !allows(authority, model, pins, until - 1)) return 'lost'
  }
  return 'covered'
}
