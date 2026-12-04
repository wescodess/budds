import type { Id } from '../_generated/dataModel'
import type { QueryCtx } from '../_generated/server'

const MAX_MANIFEST_ENTRIES = 50
const MAX_SCENES = 24
const MAX_UTTERANCES = 400
const MAX_SOURCES_PER_UTTERANCE = 12
const MAX_LEARNING_OBJECTIVES = 12
const MAX_CLAIMS = 500
const MAX_CLAIMS_PER_UTTERANCE = 20
const MAX_SCENE_ATTEMPTS = 5
const MAX_INTERJECTION_ARTIFACTS = 20
const MAX_ARTIFACTS = MAX_SCENES * MAX_SCENE_ATTEMPTS + MAX_INTERJECTION_ARTIFACTS + 2

async function takeBounded<T>(promise: Promise<T[]>, maximum: number, label: string): Promise<T[]> {
  const rows = await promise
  if (rows.length > maximum) throw new Error(`${label} exceeds the supported bound`)
  return rows
}

export async function readAudioOverviewWorkflow(ctx: QueryCtx, jobId: Id<'audioOverviewJobs'>) {
  const manifest = await ctx.db
    .query('audioOverviewSourceManifests')
    .withIndex('by_jobId', q => q.eq('jobId', jobId))
    .unique()
  const episode = await ctx.db
    .query('audioOverviewEpisodes')
    .withIndex('by_jobId', q => q.eq('jobId', jobId))
    .unique()
  if (!manifest || !episode) return null

  const [
    entries,
    outlines,
    learningObjectives,
    outlineSources,
    claimLedgers,
    claims,
    claimSources,
    scenes,
    utterances,
    utteranceSources,
    utteranceClaims,
    artifacts,
    qualityGates,
    alignments,
  ] = await Promise.all([
    takeBounded(ctx.db.query('audioOverviewSourceManifestEntries').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_MANIFEST_ENTRIES + 1), MAX_MANIFEST_ENTRIES, 'Source manifest'),
    takeBounded(ctx.db.query('audioOverviewOutlines').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(2), 1, 'Outline list'),
    takeBounded(ctx.db.query('audioOverviewLearningObjectives').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_LEARNING_OBJECTIVES + 1), MAX_LEARNING_OBJECTIVES, 'Learning objective list'),
    takeBounded(ctx.db.query('audioOverviewOutlineSources').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_MANIFEST_ENTRIES + 1), MAX_MANIFEST_ENTRIES, 'Outline source list'),
    takeBounded(ctx.db.query('audioOverviewClaimLedgers').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(2), 1, 'Claim ledger list'),
    takeBounded(ctx.db.query('audioOverviewClaims').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_CLAIMS + 1), MAX_CLAIMS, 'Claim list'),
    takeBounded(ctx.db.query('audioOverviewClaimSources').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_CLAIMS * MAX_SOURCES_PER_UTTERANCE + 1), MAX_CLAIMS * MAX_SOURCES_PER_UTTERANCE, 'Claim source list'),
    takeBounded(ctx.db.query('audioOverviewScenes').withIndex('by_jobId_and_order', q => q.eq('jobId', jobId)).take(MAX_SCENES + 1), MAX_SCENES, 'Scene list'),
    takeBounded(ctx.db.query('audioOverviewUtterances').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_UTTERANCES + 1), MAX_UTTERANCES, 'Utterance list'),
    takeBounded(ctx.db.query('audioOverviewUtteranceSources').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_UTTERANCES * MAX_SOURCES_PER_UTTERANCE + 1), MAX_UTTERANCES * MAX_SOURCES_PER_UTTERANCE, 'Utterance source list'),
    takeBounded(ctx.db.query('audioOverviewUtteranceClaims').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_UTTERANCES * MAX_CLAIMS_PER_UTTERANCE + 1), MAX_UTTERANCES * MAX_CLAIMS_PER_UTTERANCE, 'Utterance claim list'),
    takeBounded(ctx.db.query('audioOverviewAudioArtifacts').withIndex('by_jobId_and_objectKey', q => q.eq('jobId', jobId)).take(MAX_ARTIFACTS + 1), MAX_ARTIFACTS, 'Artifact list'),
    takeBounded(ctx.db.query('audioOverviewSceneQualityGates').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(MAX_SCENES * MAX_SCENE_ATTEMPTS + 1), MAX_SCENES * MAX_SCENE_ATTEMPTS, 'Quality gate list'),
    takeBounded(ctx.db.query('audioOverviewAlignments').withIndex('by_jobId', q => q.eq('jobId', jobId)).take(2), 1, 'Alignment list'),
  ])
  return {
    episode,
    manifest,
    entries,
    outline: outlines[0] ?? null,
    learningObjectives,
    outlineSources,
    claimLedger: claimLedgers[0] ?? null,
    claims,
    claimSources,
    scenes,
    utterances,
    utteranceSources,
    utteranceClaims,
    artifacts,
    qualityGates,
    alignment: alignments[0] ?? null,
  }
}
