import { expect, vi } from 'vitest'
import { api } from '~~/convex/_generated/api'
import { deliveryIdentity, publishDeliveryTeaching, syntheticDeliveryProtocol } from '../../fixtures/learn-v2-assessment-delivery'
import { canvasFamilyFixture } from '../../fixtures/learn-v2-canvas'
import { createLearnScorerRegistry, sealLearnScorerConfiguration } from '~~/convex/lib/learnV2ScorerConfig'
import { prepareAndRegisterInstructionalArtifactsForOwner } from '~~/convex/lib/learnV2ArtifactLineage'
import { privacyDigest } from '~~/convex/lib/learnV2ResponsePrivacy'
import { ADAPTIVE_V2_PILOT_MANIFEST } from '#shared/adaptive-v2-pilot-policy'
import { canvasCheckBinding } from '~/utils/learn-canvas-check'

export type CanvasCheckServerPolicy = { protocol: unknown, scorer: unknown, todayCanvas: boolean }

const originalManifest = structuredClone(ADAPTIVE_V2_PILOT_MANIFEST)

export function restoreCanvasCheckManifest() {
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, originalManifest)
}

export function scorerReply(pass: boolean) {
  return new Response(JSON.stringify({ id: 'canvas-client-synthetic-execution', model: 'synthetic/model',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify({
      criterionResults: [{ key: 'private-criterion', awarded: pass }], misconceptionTags: [] }) } }],
    usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }, openrouter_metadata: { requested: 'synthetic/model', strategy: 'direct', attempt: 1,
      endpoints: { available: [{ provider: 'Synthetic Provider', model: 'synthetic/model', selected: true }] }, pipeline: [] } }))
}

export async function canvasCheckServerFixture(policy: CanvasCheckServerPolicy, entryPoint: 'today' | 'canvas', pass: boolean,
  options: { teachingBlocks?: readonly string[] } = {}) {
  const definition = { configurationId: 'canvas-client.synthetic', configurationVersion: 'canvas-client.synthetic.v1',
    kind: 'measurement_rubric' as const, requestedModel: 'synthetic/model', endpoint: null,
    identity: { mappingVersion: 'synthetic.identity.v1', canonicalModel: 'synthetic/model', family: 'synthetic',
      snapshotAssurance: 'unknown' as const, verifiedReturnedModels: [] } }
  const saved = await sealLearnScorerConfiguration(definition)
  const baseline = { ...definition, configurationId: 'canvas-client.baseline', kind: 'legacy_baseline' as const }
  const legacy = await sealLearnScorerConfiguration(baseline)
  const registry = await createLearnScorerRegistry({ epoch: 'synthetic.epoch.v1', configurations: [
    { definition, expectedDigest: saved.binding.configurationDigest }, { definition: baseline, expectedDigest: legacy.binding.configurationDigest }],
  legacyAllowlist: [baseline.configurationId], prospectiveConfigurationId: null })
  policy.scorer = { registry, saved, legacy }
  policy.protocol = { ...syntheticDeliveryProtocol(Date.now(), true), scoringBinding: saved.binding }
  const f = await canvasFamilyFixture(saved.binding, { rubric: true, transactionLimits: true })
  const contentId = await publishDeliveryTeaching(f)
  const blocks = await f.t.run(ctx => ctx.db.query('sessionContentBlocks').withIndex('by_userId_and_sessionContentId_and_order', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier).eq('sessionContentId', contentId)).take(16))
  await f.owner.run(ctx => prepareAndRegisterInstructionalArtifactsForOwner(ctx, deliveryIdentity.tokenIdentifier, {
    artifacts: blocks.filter(block => !options.teachingBlocks || options.teachingBlocks.includes(block.kind)).map(block => ({ artifact: { kind: 'session_block', id: block._id }, key: 'whole', origins: [], sources: [{ kind: 'excerpt',
      sourceSnapshotId: f.graph.sourceSnapshotId, sourceExcerptId: f.graph.sourceExcerptId, revision: 1, recordRevision: 1,
      contentHash: f.graph.support.sourceContentHash }] })),
  }))
  for (const name of ['OPENROUTER_API_KEY', 'CF_ACCOUNT_ID', 'CLOUDFLARE_AI_GATEWAY_ID']) vi.stubEnv(name, 'synthetic-unused')
  vi.stubGlobal('fetch', vi.fn(async () => scorerReply(pass)))
  Object.assign(ADAPTIVE_V2_PILOT_MANIFEST, { pilotApproved: true, startsAt: new Date(Date.now() - 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 40 * 86_400_000).toISOString(),
    cohort: { ...originalManifest.cohort, subjectHashes: [await privacyDigest(['adaptive-v2-pilot-cohort.v1', deliveryIdentity.tokenIdentifier])] },
    modelPolicies: [{ model: 'synthetic/model', inputUsdPerMillionTokens: 0.1, outputUsdPerMillionTokens: 0.1 }],
    productControls: { ...originalManifest.productControls, maxDispatchesPerHour: 4, maxDispatchesPerDay: 8, maxConcurrent: 2, maxReservedMicroUsdPerDay: 100_000 },
    rollback: { ...originalManifest.rollback, ownerSubjectHash: await privacyDigest(['adaptive-v2-rollback-owner.tokenIdentifier-sha256.v1', deliveryIdentity.tokenIdentifier]) } })
  vi.stubEnv('LEARN_ADAPTIVE_V2_PILOT_MANIFEST', ADAPTIVE_V2_PILOT_MANIFEST.version)
  await f.t.run(async ctx => {
    const user = (await ctx.db.query('users').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', deliveryIdentity.tokenIdentifier)).unique())!
    await ctx.db.patch(user._id, { learnAdaptiveExperienceEntitlement: { enabled: true, updatedAt: Date.now() } })
  })
  if (entryPoint === 'canvas') {
    expect(await f.owner.mutation(api.learnAdaptiveCanvas.prepareCanvasSession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, idempotencyKey: 'canvas_client_prepare_12345' })).toMatchObject({ kind: 'prepared' })
  } else {
    expect(await f.owner.mutation(api.learnV2SessionContent.startStudySession, { studySessionId: f.graph.studySessionId,
      expectedSessionRevision: 2, expectedContentRevision: 1, entryPoint: 'today', idempotencyKey: 'canvas_client_today_start_12345' }))
      .toMatchObject({ status: 'assessment' })
  }
  const row = (await f.t.run(ctx => ctx.db.query('learnAssessmentOpportunities').withIndex('by_userId', q =>
    q.eq('userId', deliveryIdentity.tokenIdentifier)).take(8))).find(row => row.purpose.kind === 'measurement_cold')!
  if (row.contextPins.kind !== 'session' || !row.contextPins.canvas) throw new Error('Expected a Canvas check')
  const threadId = row.contextPins.canvas.threadId
  const projection = async () => await f.owner.query(api.learnAdaptiveCanvas.getCanvas, { threadId })
  const bind = async () => {
    const binding = canvasCheckBinding(await projection())
    if (!binding) throw new Error('Expected a bound Canvas check')
    return binding
  }
  return { ...f, row, threadId, projection, bind }
}
