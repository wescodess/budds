import { readConfiguredRuntimeValue } from './runtime-config'
import { deterministicLearnV2FolderEvidence } from './learn-v2-e2e-fixtures'
export class LearnFolderEvidenceError extends Error {}

const MAX_RESPONSE_BYTES = 512_000
const MAX_RESULTS = 32
const MAX_SOURCE_EXCERPT_CHARS = 4_000
const MAX_TOTAL_EXCERPT_CHARS = 32_000

export type FolderEvidenceSource = {
  alias: string
  documentId: string
  contentHash: string
  sourceRevision: string
}

function documentFilters(sources: FolderEvidenceSource[]): Record<string, unknown> {
  const documentIds = [...new Set(sources.map(source => source.documentId))]
  if (documentIds.length === 1) {
    return { type: 'eq', key: 'documentid', value: filterValue(documentIds[0]!) }
  }
  return {
    type: 'or',
    filters: documentIds.map(documentId => ({
      type: 'eq',
      key: 'documentid',
      value: filterValue(documentId),
    })),
  }
}

type AiSearchEnvelope = {
  success?: boolean
  result?: {
    data?: Array<{
      content?: Array<{ text?: unknown, score?: unknown }>
      attributes?: {
        file?: {
          userid?: unknown
          documentid?: unknown
          contenthash?: unknown
          contentHash?: unknown
          sourcerevision?: unknown
          sourceRevision?: unknown
        }
      }
    }>
  }
}

function filterValue(value: string) {
  const encoder = new TextEncoder()
  let result = ''
  for (const character of value) {
    if (encoder.encode(result + character).byteLength > 64) break
    result += character
  }
  return result
}

async function boundedJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw new LearnFolderEvidenceError('Folder evidence response exceeded its byte limit')
  if (!response.body) throw new LearnFolderEvidenceError('Folder evidence response body unavailable')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        throw new LearnFolderEvidenceError('Folder evidence response exceeded its byte limit')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  }
  finally {
    reader.releaseLock()
  }
  try { return JSON.parse(text) }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; throw new LearnFolderEvidenceError('Folder evidence search returned invalid JSON') }
}

export async function retrieveLearnV2FolderEvidence(args: {
  query: string
  userId: string
  sources: FolderEvidenceSource[]
  signal?: AbortSignal
}): Promise<Map<string, string>> {
  if (args.sources.length === 0) return new Map()
  const deterministic = await deterministicLearnV2FolderEvidence(args.sources)
  if (deterministic) return deterministic
  const runtime = globalThis as typeof globalThis & { useRuntimeConfig?: () => Record<string, unknown> }
  const config = runtime.useRuntimeConfig?.() ?? {}
  const accountId = readConfiguredRuntimeValue(config.cloudflareAccountId, 'NUXT_CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID')
  const instance = readConfiguredRuntimeValue(config.cloudflareAiSearchInstance, 'NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE', 'CLOUDFLARE_AI_SEARCH_INSTANCE')
  const token = readConfiguredRuntimeValue(config.cloudflareAiSearchToken, 'NUXT_CLOUDFLARE_AI_SEARCH_TOKEN', 'CLOUDFLARE_AI_SEARCH_TOKEN')
  if (!accountId || !instance || !token) throw new LearnFolderEvidenceError('Folder evidence search is not configured')

  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/autorag/rags/${instance}/search`, {
    method: 'POST',
    signal: args.signal,
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({
      query: args.query,
      max_num_results: MAX_RESULTS,
      ranking_options: { score_threshold: 0.05 },
      filters: documentFilters(args.sources),
    }),
  })
  if (!response.ok) throw new LearnFolderEvidenceError(`Folder evidence search returned ${response.status}`)
  const envelope = await boundedJson(response) as AiSearchEnvelope
  if (envelope.success !== true || !Array.isArray(envelope.result?.data)) throw new LearnFolderEvidenceError('Folder evidence search returned an invalid envelope')

  const sourcesByDocument = new Map(args.sources.map(source => [source.documentId, source]))
  const excerpts = new Map<string, string>()
  let totalChars = 0
  for (const result of envelope.result.data) {
    const file = result.attributes?.file
    if (!file || file.userid !== args.userId || typeof file.documentid !== 'string') continue
    const source = sourcesByDocument.get(file.documentid)
    if (!source) continue
    const contentHash = file.contentHash ?? file.contenthash
    const sourceRevision = file.sourceRevision ?? file.sourcerevision
    if (contentHash !== source.contentHash || sourceRevision !== source.sourceRevision || !Array.isArray(result.content)) continue
    for (const chunk of result.content) {
      if (typeof chunk.text !== 'string' || typeof chunk.score !== 'number' || !Number.isFinite(chunk.score)) continue
      const clean = chunk.text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
      if (!clean) continue
      const prior = excerpts.get(source.alias) ?? ''
      const remainingForSource = MAX_SOURCE_EXCERPT_CHARS - prior.length
      const remainingTotal = MAX_TOTAL_EXCERPT_CHARS - totalChars
      if (remainingForSource <= 0 || remainingTotal <= 0) break
      const addition = clean.slice(0, Math.min(remainingForSource, remainingTotal))
      excerpts.set(source.alias, prior ? `${prior}\n${addition}`.slice(0, MAX_SOURCE_EXCERPT_CHARS) : addition)
      totalChars += addition.length
    }
    if (totalChars >= MAX_TOTAL_EXCERPT_CHARS) break
  }
  return excerpts
}

export const LEARN_V2_FOLDER_EVIDENCE_LIMITS = {
  maxResponseBytes: MAX_RESPONSE_BYTES,
  maxResults: MAX_RESULTS,
  maxSourceExcerptChars: MAX_SOURCE_EXCERPT_CHARS,
  maxTotalExcerptChars: MAX_TOTAL_EXCERPT_CHARS,
  maxQueryCodeUnits: 600,
  maxSources: 64,
} as const

export type LearnV2ObjectiveEvidenceQueryTarget = {
  title: string
  capability?: string | null
}

function sliceSafeCodeUnits(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return ''
  if (text.length <= maxUnits) return text
  let end = maxUnits
  const last = text.charCodeAt(end - 1)
  if (last >= 0xD800 && last <= 0xDBFF) end--
  return text.slice(0, end)
}

function binaryAliasCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Constructs a folder-evidence search query strictly from objective title and capability.
 * Never accepts or interpolates learner goals, answers, or preferences (#371).
 */
export function buildLearnV2ObjectiveEvidenceQuery(target: LearnV2ObjectiveEvidenceQueryTarget): string {
  const parts = [target.title, target.capability ?? '']
    .map(part => part.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const combined = sliceSafeCodeUnits(parts.join(' '), LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxQueryCodeUnits).trim()
  if (!combined) {
    throw new LearnFolderEvidenceError('Objective evidence search query requires a non-empty title or capability')
  }
  return combined
}

export type TargetedFolderEvidenceResult =
  | {
    ok: true
    primaryExcerpts: Map<string, string>
    retrievalExcerpts: Map<string, string>
    totalCharsUsed: number
    queries: {
      primary: string | null
      retrieval: string | null
    }
  }
  | {
    ok: false
    errorCode: 'retrieval_evidence_unavailable' | 'source_unavailable' | 'generation_input_too_large'
    message: string
  }

/**
 * Retrieves target-specific folder evidence for primary and retrieval objectives under
 * independent document authorization sets and one shared excerpt character budget.
 * Retains owner/document/contentHash/sourceRevision verification via retrieveLearnV2FolderEvidence.
 */
export async function retrieveLearnV2TargetedFolderEvidence(args: {
  userId: string
  primary: {
    objective: LearnV2ObjectiveEvidenceQueryTarget
    sources: FolderEvidenceSource[]
  }
  retrieval: {
    objective: LearnV2ObjectiveEvidenceQueryTarget
    sources: FolderEvidenceSource[]
  } | null
  existingExcerptChars?: number
  maxTotalExcerptChars?: number
  maxPerSourceExcerptChars?: number
  signal?: AbortSignal
}): Promise<TargetedFolderEvidenceResult> {
  const maxPerSource = Math.min(
    args.maxPerSourceExcerptChars ?? LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxSourceExcerptChars,
    LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxSourceExcerptChars,
  )
  const maxTotal = Math.min(
    args.maxTotalExcerptChars ?? LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxTotalExcerptChars,
    LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxTotalExcerptChars,
  )
  const existingChars = Math.max(0, Math.trunc(args.existingExcerptChars ?? 0))
  const remainingBudget = maxTotal - existingChars

  const uniqueSources = new Map<string, FolderEvidenceSource>()
  const primaryAliases = new Set<string>()
  const retrievalAliases = new Set<string>()

  const registerSource = (source: FolderEvidenceSource, targetSet: Set<string>) => {
    const existing = uniqueSources.get(source.alias)
    if (existing) {
      if (
        existing.documentId !== source.documentId
        || existing.contentHash !== source.contentHash
        || existing.sourceRevision !== source.sourceRevision
      ) {
        throw new LearnFolderEvidenceError(`Conflicting source authorization pins for alias ${source.alias}`)
      }
    }
    else {
      uniqueSources.set(source.alias, source)
    }
    targetSet.add(source.alias)
  }

  for (const source of args.primary.sources) registerSource(source, primaryAliases)
  for (const source of args.retrieval?.sources ?? []) registerSource(source, retrievalAliases)

  if (uniqueSources.size > LEARN_V2_FOLDER_EVIDENCE_LIMITS.maxSources) {
    return {
      ok: false,
      errorCode: 'generation_input_too_large',
      message: 'Combined primary and retrieval folder sources exceed 64 ceiling',
    }
  }

  if (uniqueSources.size === 0) {
    return {
      ok: true,
      primaryExcerpts: new Map(),
      retrievalExcerpts: new Map(),
      totalCharsUsed: 0,
      queries: { primary: null, retrieval: null },
    }
  }

  if (remainingBudget <= 0 || maxPerSource <= 0) {
    return {
      ok: false,
      errorCode: 'generation_input_too_large',
      message: 'Shared source excerpt budget exhausted before folder evidence retrieval',
    }
  }

  const primaryQuery = primaryAliases.size > 0
    ? buildLearnV2ObjectiveEvidenceQuery(args.primary.objective)
    : null
  const retrievalQuery = args.retrieval && retrievalAliases.size > 0
    ? buildLearnV2ObjectiveEvidenceQuery(args.retrieval.objective)
    : null

  const dedupedPrimarySources = [...primaryAliases].sort(binaryAliasCompare).map(alias => uniqueSources.get(alias)!)
  const dedupedRetrievalSources = [...retrievalAliases].sort(binaryAliasCompare).map(alias => uniqueSources.get(alias)!)

  const rawPrimary = primaryQuery
    ? await retrieveLearnV2FolderEvidence({
        query: primaryQuery,
        userId: args.userId,
        sources: dedupedPrimarySources,
        signal: args.signal,
      })
    : new Map<string, string>()

  const rawRetrieval = retrievalQuery
    ? await retrieveLearnV2FolderEvidence({
        query: retrievalQuery,
        userId: args.userId,
        sources: dedupedRetrievalSources,
        signal: args.signal,
      })
    : new Map<string, string>()

  // Verify target-specific hits BEFORE merging so primary hits can never mask missing retrieval hits.
  if (retrievalAliases.size > 0) {
    const missingRetrieval = [...retrievalAliases].some(alias => !(rawRetrieval.get(alias)?.trim()))
    if (missingRetrieval) {
      return {
        ok: false,
        errorCode: 'retrieval_evidence_unavailable',
        message: 'Authorized retrieval target folder evidence is unavailable',
      }
    }
  }
  if (primaryAliases.size > 0) {
    const missingPrimary = [...primaryAliases].some(alias => !(rawPrimary.get(alias)?.trim()))
    if (missingPrimary) {
      return {
        ok: false,
        errorCode: 'source_unavailable',
        message: 'Authorized primary objective folder evidence is unavailable',
      }
    }
  }

  // Keep (pText, rText) separate until each alias's final cap is determined, then allocate
  // shared-alias caps fairly between primary and retrieval hits before joining into one identical excerpt.
  type AliasTextParts =
    | { kind: 'single', text: string, neededChars: number, minChars: number }
    | { kind: 'shared_pair', pText: string, rText: string, neededChars: number, minChars: number }

  const sortedAliases = [...uniqueSources.keys()].sort(binaryAliasCompare)
  const partsByAlias = new Map<string, AliasTextParts>()
  for (const alias of sortedAliases) {
    const pText = primaryAliases.has(alias) ? (rawPrimary.get(alias)?.trim() ?? '') : ''
    const rText = retrievalAliases.has(alias) ? (rawRetrieval.get(alias)?.trim() ?? '') : ''
    if (pText && rText && pText !== rText) {
      partsByAlias.set(alias, {
        kind: 'shared_pair',
        pText,
        rText,
        neededChars: Math.min(maxPerSource, pText.length + 1 + rText.length),
        minChars: 3,
      })
    }
    else {
      const text = pText || rText
      partsByAlias.set(alias, {
        kind: 'single',
        text,
        neededChars: Math.min(maxPerSource, text.length),
        minChars: 1,
      })
    }
  }

  const renderSharedPair = (pText: string, rText: string, cap: number): string | null => {
    if (pText.length + 1 + rText.length <= cap) return `${pText}\n${rText}`
    if (cap < 3) return null
    const avail = cap - 1
    let pCap = Math.min(pText.length, Math.floor(avail / 2))
    let rCap = Math.min(rText.length, avail - pCap)
    const slack = avail - pCap - rCap
    if (slack > 0) {
      if (pCap < pText.length) {
        pCap += Math.min(slack, pText.length - pCap)
      }
      else if (rCap < rText.length) {
        rCap += Math.min(slack, rText.length - rCap)
      }
    }
    const pSlice = sliceSafeCodeUnits(pText, pCap).trim()
    const rSlice = sliceSafeCodeUnits(rText, rCap).trim()
    if (!pSlice || !rSlice) return null
    return `${pSlice}\n${rSlice}`
  }

  // Enforce the shared total excerpt character budget fairly across all unique aliases.
  const activeAliases = sortedAliases.filter(alias => partsByAlias.has(alias))
  const totalNeededChars = activeAliases.reduce((sum, alias) => sum + partsByAlias.get(alias)!.neededChars, 0)
  const finalCapByAlias = new Map<string, number>()

  if (totalNeededChars <= remainingBudget) {
    for (const alias of activeAliases) {
      finalCapByAlias.set(alias, partsByAlias.get(alias)!.neededChars)
    }
  }
  else {
    const totalMinRequired = activeAliases.reduce((sum, alias) => sum + partsByAlias.get(alias)!.minChars, 0)
    if (remainingBudget < totalMinRequired) {
      return {
        ok: false,
        errorCode: 'generation_input_too_large',
        message: 'Shared source excerpt budget cannot accommodate all required sources',
      }
    }
    // Fair water-filling allocation respecting each alias's minChars and neededChars (<= maxPerSource).
    for (const alias of activeAliases) {
      finalCapByAlias.set(alias, partsByAlias.get(alias)!.minChars)
    }
    let leftover = remainingBudget - totalMinRequired
    while (leftover > 0) {
      const expandable = activeAliases.filter(alias => finalCapByAlias.get(alias)! < partsByAlias.get(alias)!.neededChars)
      if (expandable.length === 0) break
      const step = Math.max(1, Math.floor(leftover / expandable.length))
      let progressed = false
      for (const alias of expandable) {
        if (leftover <= 0) break
        const current = finalCapByAlias.get(alias)!
        const cap = partsByAlias.get(alias)!.neededChars
        const extra = Math.min(step, leftover, cap - current)
        if (extra > 0) {
          finalCapByAlias.set(alias, current + extra)
          leftover -= extra
          progressed = true
        }
      }
      if (!progressed) break
    }
  }

  const boundedByAlias = new Map<string, string>()
  for (const alias of activeAliases) {
    const part = partsByAlias.get(alias)!
    const cap = Math.min(maxPerSource, finalCapByAlias.get(alias)!)
    if (part.kind === 'shared_pair') {
      const joined = renderSharedPair(part.pText, part.rText, cap)
      if (!joined) {
        return {
          ok: false,
          errorCode: 'generation_input_too_large',
          message: `Shared source excerpt budget cannot preserve both primary and retrieval evidence for ${alias}`,
        }
      }
      boundedByAlias.set(alias, joined)
    }
    else {
      const sliced = sliceSafeCodeUnits(part.text, cap).trim()
      if (!sliced) {
        return {
          ok: false,
          errorCode: retrievalAliases.has(alias) ? 'retrieval_evidence_unavailable' : 'source_unavailable',
          message: `Bounded source excerpt became empty for ${alias}`,
        }
      }
      boundedByAlias.set(alias, sliced)
    }
  }

  const primaryExcerpts = new Map<string, string>()
  for (const alias of [...primaryAliases].sort(binaryAliasCompare)) {
    const text = boundedByAlias.get(alias)
    if (text) primaryExcerpts.set(alias, text)
  }
  const retrievalExcerpts = new Map<string, string>()
  for (const alias of [...retrievalAliases].sort(binaryAliasCompare)) {
    const text = boundedByAlias.get(alias)
    if (text) retrievalExcerpts.set(alias, text)
  }
  const totalCharsUsed = activeAliases.reduce((sum, alias) => sum + (boundedByAlias.get(alias)?.length ?? 0), 0)

  return {
    ok: true,
    primaryExcerpts,
    retrievalExcerpts,
    totalCharsUsed,
    queries: {
      primary: primaryQuery,
      retrieval: retrievalQuery,
    },
  }
}
