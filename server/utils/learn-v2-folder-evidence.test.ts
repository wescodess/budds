import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  buildLearnV2ObjectiveEvidenceQuery,
  retrieveLearnV2FolderEvidence,
  retrieveLearnV2TargetedFolderEvidence,
} from './learn-v2-folder-evidence'

const source = {
  alias: 'source-001',
  documentId: 'document-1',
  contentHash: 'a'.repeat(64),
  sourceRevision: `sha256:${'a'.repeat(64)}`,
}

beforeEach(() => {
  vi.stubEnv('NUXT_CLOUDFLARE_ACCOUNT_ID', 'test-account')
  vi.stubEnv('NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE', 'test-search')
  vi.stubEnv('NUXT_CLOUDFLARE_AI_SEARCH_TOKEN', 'test-token')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('Learn V2 transient folder evidence', () => {
  test('admits only exact owner, document, hash, and revision matches', async () => {
    const result = (overrides: Record<string, unknown>, text: string) => ({
      attributes: { file: {
        userid: 'owner-1',
        documentid: source.documentId,
        contentHash: source.contentHash,
        sourceRevision: source.sourceRevision,
        ...overrides,
      } },
      content: [{ text, score: 0.9 }],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      success: true,
      result: { data: [
        result({ userid: 'owner-2' }, 'other owner'),
        result({ documentid: 'document-2' }, 'other document'),
        result({ contentHash: 'b'.repeat(64) }, 'other hash'),
        result({ sourceRevision: `sha256:${'b'.repeat(64)}` }, 'other revision'),
        result({}, ' Exact pinned evidence.\u0000 '),
      ] },
    }), { status: 200 }))

    await expect(retrieveLearnV2FolderEvidence({
      query: 'Apply the accepted evidence',
      userId: 'owner-1',
      sources: [source],
    })).resolves.toEqual(new Map([['source-001', 'Exact pinned evidence.']]))

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      filters: unknown
      ranking_options?: unknown
      score_threshold?: unknown
    }
    expect(body.filters).toEqual({
      type: 'eq',
      key: 'documentid',
      value: 'document-1',
    })
    expect(body.ranking_options).toEqual({ score_threshold: 0.05 })
    expect(body.score_threshold).toBeUndefined()
  })

  test('uses a flat same-key OR filter for multiple pinned documents', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      success: true,
      result: { data: [] },
    }), { status: 200 }))

    await retrieveLearnV2FolderEvidence({
      query: 'Apply the accepted evidence',
      userId: 'owner-1',
      sources: [source, { ...source, alias: 'source-002', documentId: 'document-2' }],
    })

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { filters: unknown }
    expect(body.filters).toEqual({
      type: 'or',
      filters: [
        { type: 'eq', key: 'documentid', value: 'document-1' },
        { type: 'eq', key: 'documentid', value: 'document-2' },
      ],
    })
  })

  test('rejects a declared response larger than the bounded input budget', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', {
      status: 200,
      headers: { 'content-length': '512001' },
    }))

    await expect(retrieveLearnV2FolderEvidence({
      query: 'Apply the accepted evidence',
      userId: 'owner-1',
      sources: [source],
    })).rejects.toThrow(/byte limit/)
  })

  test('builds objective-only evidence queries without learner goals, answers, or preferences', () => {
    const query = buildLearnV2ObjectiveEvidenceQuery({
      title: 'Relate impulse\u0000 to momentum',
      capability: 'Use J = F * dt on isolated impacts.',
    })
    expect(query).toBe('Relate impulse to momentum Use J = F * dt on isolated impacts.')
    expect(() => buildLearnV2ObjectiveEvidenceQuery({ title: '   ', capability: '\u0007' })).toThrow()
  })

  test('retrieves A retrieval inside B with disjoint folder support, separate objective queries, and shared excerpt budget', async () => {
    const primarySource = {
      alias: 'src_02',
      documentId: 'doc-primary-b',
      contentHash: 'b'.repeat(64),
      sourceRevision: `sha256:${'b'.repeat(64)}`,
    }
    const retrievalSource = {
      alias: 'src_01',
      documentId: 'doc-retrieval-a',
      contentHash: 'a'.repeat(64),
      sourceRevision: `sha256:${'a'.repeat(64)}`,
    }

    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: {
              file: {
                userid: 'owner-1',
                documentid: primarySource.documentId,
                contentHash: primarySource.contentHash,
                sourceRevision: primarySource.sourceRevision,
              },
            },
            content: [{ text: 'Primary B evidence '.repeat(80), score: 0.92 }],
          }],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: {
              file: {
                userid: 'owner-1',
                documentid: retrievalSource.documentId,
                contentHash: retrievalSource.contentHash,
                sourceRevision: retrievalSource.sourceRevision,
              },
            },
            content: [{ text: 'Retrieval A evidence '.repeat(80), score: 0.95 }],
          }],
        },
      }), { status: 200 }))

    const res = await retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: {
        objective: { title: 'Objective B', capability: 'Solve isolated collisions' },
        sources: [primarySource],
      },
      retrieval: {
        objective: { title: 'Objective A', capability: 'Compute impulse J = F * dt' },
        sources: [retrievalSource],
      },
      existingExcerptChars: 31_000, // Only 1,000 chars left in the shared 32,000-char envelope
    })

    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(fetchMock).toHaveBeenCalledTimes(2)
    const call1 = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { query: string, filters: unknown }
    const call2 = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as { query: string, filters: unknown }
    expect(call1.query).toBe('Objective B Solve isolated collisions')
    expect(call1.filters).toEqual({ type: 'eq', key: 'documentid', value: 'doc-primary-b' })
    expect(call2.query).toBe('Objective A Compute impulse J = F * dt')
    expect(call2.filters).toEqual({ type: 'eq', key: 'documentid', value: 'doc-retrieval-a' })

    // Shared budget protects retrieval from starvation by primary and stays within remaining 1,000 chars
    expect(res.totalCharsUsed).toBeLessThanOrEqual(1_000)
    expect(res.primaryExcerpts.get('src_02')?.length).toBeGreaterThan(0)
    expect(res.retrievalExcerpts.get('src_01')?.length).toBeGreaterThan(0)
    expect(res.primaryExcerpts.has('src_01')).toBe(false)
    expect(res.retrievalExcerpts.has('src_02')).toBe(false)
  })

  test('fails explicitly with retrieval_evidence_unavailable when retrieval folder support returns no hits', async () => {
    const primarySource = { ...source, alias: 'src_02', documentId: 'doc-primary-b' }
    const retrievalSource = { ...source, alias: 'src_01', documentId: 'doc-retrieval-a' }

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: {
              file: {
                userid: 'owner-1',
                documentid: primarySource.documentId,
                contentHash: primarySource.contentHash,
                sourceRevision: primarySource.sourceRevision,
              },
            },
            content: [{ text: 'Primary evidence present.', score: 0.9 }],
          }],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: { data: [] },
      }), { status: 200 }))

    const res = await retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: {
        objective: { title: 'Objective B', capability: 'Solve collisions' },
        sources: [primarySource],
      },
      retrieval: {
        objective: { title: 'Objective A', capability: 'Compute impulse' },
        sources: [retrievalSource],
      },
    })
    expect(res).toMatchObject({ ok: false, errorCode: 'retrieval_evidence_unavailable' })
  })

  test('keeps shared primary/retrieval source alias text identical and rejects conflicting authorization pins', async () => {
    const shared = { ...source, alias: 'src_shared' }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: { file: { userid: 'owner-1', documentid: shared.documentId, contentHash: shared.contentHash, sourceRevision: shared.sourceRevision } },
            content: [{ text: 'Primary excerpt chunk.', score: 0.9 }],
          }],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: { file: { userid: 'owner-1', documentid: shared.documentId, contentHash: shared.contentHash, sourceRevision: shared.sourceRevision } },
            content: [{ text: 'Retrieval excerpt chunk.', score: 0.9 }],
          }],
        },
      }), { status: 200 }))

    const ok = await retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: { objective: { title: 'B', capability: 'Cap B' }, sources: [shared] },
      retrieval: { objective: { title: 'A', capability: 'Cap A' }, sources: [shared] },
    })
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      expect(ok.primaryExcerpts.get('src_shared')).toBe(ok.retrievalExcerpts.get('src_shared'))
      expect(ok.primaryExcerpts.get('src_shared')).toContain('Primary excerpt chunk.')
      expect(ok.primaryExcerpts.get('src_shared')).toContain('Retrieval excerpt chunk.')
    }

    await expect(retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: { objective: { title: 'B', capability: 'Cap B' }, sources: [shared] },
      retrieval: { objective: { title: 'A', capability: 'Cap A' }, sources: [{ ...shared, contentHash: 'f'.repeat(64) }] },
    })).rejects.toThrow(/Conflicting source authorization pins/)
  })

  test('fails with retrieval_evidence_unavailable when a shared source has primary hits but zero retrieval hits (R1 P1-2)', async () => {
    const shared = { ...source, alias: 'src_shared' }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: { file: { userid: 'owner-1', documentid: shared.documentId, contentHash: shared.contentHash, sourceRevision: shared.sourceRevision } },
            content: [{ text: 'Primary-only hit must NOT mask missing retrieval hit.', score: 0.92 }],
          }],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: { data: [] },
      }), { status: 200 }))

    const res = await retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: { objective: { title: 'B', capability: 'Cap B' }, sources: [shared] },
      retrieval: { objective: { title: 'A', capability: 'Cap A' }, sources: [shared] },
    })
    expect(res).toMatchObject({ ok: false, errorCode: 'retrieval_evidence_unavailable' })
  })

  test('allocates shared-alias cap fairly between primary and retrieval hits so large primary hits never starve retrieval (R1 P1-2)', async () => {
    const shared = { ...source, alias: 'src_shared' }
    const longPrimary = `PRIMARY_START_${'P'.repeat(3_900)}_PRIMARY_END`
    const longRetrieval = `RETRIEVAL_START_${'R'.repeat(3_900)}_RETRIEVAL_END`
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: { file: { userid: 'owner-1', documentid: shared.documentId, contentHash: shared.contentHash, sourceRevision: shared.sourceRevision } },
            content: [{ text: longPrimary, score: 0.91 }],
          }],
        },
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        success: true,
        result: {
          data: [{
            attributes: { file: { userid: 'owner-1', documentid: shared.documentId, contentHash: shared.contentHash, sourceRevision: shared.sourceRevision } },
            content: [{ text: longRetrieval, score: 0.93 }],
          }],
        },
      }), { status: 200 }))

    const res = await retrieveLearnV2TargetedFolderEvidence({
      userId: 'owner-1',
      primary: { objective: { title: 'B', capability: 'Cap B' }, sources: [shared] },
      retrieval: { objective: { title: 'A', capability: 'Cap A' }, sources: [shared] },
      maxTotalExcerptChars: 400,
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const merged = res.primaryExcerpts.get('src_shared')!
    expect(merged).toBe(res.retrievalExcerpts.get('src_shared'))
    expect(merged.length).toBeLessThanOrEqual(400)
    expect(merged).toContain('PRIMARY_START_')
    expect(merged).toContain('RETRIEVAL_START_')
  })
})
