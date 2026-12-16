import { definePilotRoute } from '../../utils/pilot-space-route'
import { ConvexHttpClient } from 'convex/browser'
import { ConvexError } from 'convex/values'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import { LEARN_M4_PHASE_F_STORAGE_VERSION, LEARN_M5_CAPSTONE_STORAGE_VERSION, LEARN_M5_CREATOR_TRACK_STORAGE_VERSION, M2_DAILY_LOOP_EXPORT_FLAGS, M4_MULTIMODAL_EXPORT_FLAGS, M4_PHASE_F_EXPORT_FLAGS, M5_CAPSTONE_EXPORT_FLAGS, M5_CREATOR_TRACK_EXPORT_FLAGS, PERSONAL_EXPORT_COLLECTIONS, PHASE_E_EXPORT_FLAGS, PHASE_G_EXPORT_FLAGS, PHASE_G_FOLDERLESS_EXPORT_FLAGS, PILOT_EXPORT_FLAGS, PROGRESSION_EXPORT_FLAGS, TEACHING_BRIEF_EXPORT_FLAGS } from '../../../convex/lib/learnV2PersonalExportCollections'
import { LEARN_M2_DAILY_LOOP_STORAGE_VERSION } from '../../../shared/learn-m2-capabilities'
import { LEARN_M4_MULTIMODAL_STORAGE_VERSION } from '../../../shared/learn-m4-multimodal-capabilities'
import { LEARN_PHASE_E_STORAGE_VERSION } from '../../../shared/learn-phase-e-capabilities'
import { LEARN_PHASE_G_STORAGE_VERSION } from '../../../shared/learn-phase-g-capabilities'
import { LEARN_CONCEPT_STORAGE_MANIFEST } from '../../../shared/learn-concept-identity'
import { LEARN_REVIEW_CLOCK_STORAGE_MANIFEST } from '../../../shared/learn-review-clock'
import { LEARN_MASTERY_LADDER_STORAGE_MANIFEST } from '../../../shared/learn-v2-mastery-ladder'
import { LEARN_LEARNER_MODEL_STORAGE_MANIFEST } from '../../../shared/learn-v2-learner-model'
import { LEARN_MEASUREMENT_CAPABILITIES, LEARN_MEASUREMENT_STORAGE_MANIFEST, LEARN_MEASUREMENT_STORAGE_VERSION } from '../../../shared/learn-v2-measurement-storage-manifest'
import { LEARN_PROGRESSION_STORAGE_MANIFEST, LEARN_PROGRESSION_STORAGE_VERSION } from '../../../shared/learn-v2-progression-storage-manifest'
import { LEARN_TEACHING_BRIEF_STORAGE_MANIFEST, LEARN_TEACHING_BRIEF_STORAGE_VERSION } from '../../../shared/learn-v2-teaching-storage-manifest'
import { api } from '../../../convex/_generated/api'
import type { Id } from '../../../convex/_generated/dataModel'
import { requireRateLimit } from '../../utils/rate-limit'

const EXPORT_PAGE_SIZE = 8

export const EXPORT_COLLECTIONS = PERSONAL_EXPORT_COLLECTIONS
const LEARN_PHASE_E_STORAGE_MANIFEST = [
  ...LEARN_LEARNER_MODEL_STORAGE_MANIFEST,
  ...LEARN_MASTERY_LADDER_STORAGE_MANIFEST,
  ...LEARN_REVIEW_CLOCK_STORAGE_MANIFEST,
  ...LEARN_CONCEPT_STORAGE_MANIFEST,
] as const
const TODAY_OPERATIONAL_COLLECTIONS = new Set(['learnMeasurementTodayLedgers', 'learnMeasurementTodayAuthorities', 'learnMeasurementTodayWindowEvents'])
const includeCollection = (collection: string) => LEARN_MEASUREMENT_CAPABILITIES.responses || !TODAY_OPERATIONAL_COLLECTIONS.has(collection)

type ExportCollection = typeof EXPORT_COLLECTIONS[number]
type ExportRow = Record<string, unknown> & { _id: string }
type ExportPage = {
  page: ExportRow[]
  isDone: boolean
  continueCursor: string
}
type NonFileBackedDocument = {
  documentId: string
  sourceType: 'website' | 'youtube'
  sourceUrl: string | null
}

function getSafeDocumentExtension(filename: string) {
  const basename = filename.split(/[\\/]/).pop() ?? ''
  const lastDot = basename.lastIndexOf('.')
  if (lastDot <= 0) return '.bin'

  const extension = basename.slice(lastDot)
  return /^\.[a-z0-9]{1,10}$/i.test(extension) ? extension.toLowerCase() : '.bin'
}

function getNonFileBackedDocument(doc: ExportRow): NonFileBackedDocument | null {
  if (doc.fileId || (doc.sourceType !== 'website' && doc.sourceType !== 'youtube')) return null

  return {
    documentId: doc._id,
    sourceType: doc.sourceType,
    sourceUrl: typeof doc.sourceUrl === 'string' ? doc.sourceUrl : null,
  }
}

function encodeJson(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value, (_key, item) =>
    typeof item === 'bigint' ? item.toString() : item,
  ))
}

export default definePilotRoute(async (event) => {
  const token = event.context.convexToken as string | undefined
  if (!token) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }
  await requireRateLimit(event, 3, 'export.me')

  const convexUrl = process.env.CONVEX_URL || process.env.NUXT_PUBLIC_CONVEX_URL
  if (!convexUrl) {
    throw createError({ statusCode: 500, statusMessage: 'Convex URL not configured' })
  }

  const client = new ConvexHttpClient(convexUrl)
  client.setAuth(token)

  const isExportCursorRestart = (error: unknown) =>
    error instanceof ConvexError && typeof error.data === 'object' && error.data !== null
    && 'code' in error.data && error.data.code === 'personal_export_cursor_restart'

  const authorize = async () => {
    let authorization = await client.mutation(api.dataExport.authorizePersonalExport, {})
    let restarts = 0
    while (!authorization.done) {
      try {
        const next = await client.mutation(api.dataExport.authorizePersonalExport, {
          authorizationId: authorization.authorizationId, cursor: authorization.cursor ?? undefined,
        })
        if (!next.done && next.cursor === authorization.cursor) throw new Error('Export authorization did not advance')
        authorization = next
      }
      catch (error) {
        if (!isExportCursorRestart(error) || restarts >= 3) throw error
        restarts++
        authorization = await client.mutation(api.dataExport.authorizePersonalExport, {})
      }
    }
    return authorization.authorizationId
  }
  let authorizationId = await authorize()
  let reauthorizations = 0
  const authorizedRead = async <R>(read: (authorizationId: Id<'learnAssessmentExposures'>) => Promise<R>): Promise<R> => {
    while (true) {
      try { return await read(authorizationId) }
      catch (error) {
        if (!(error instanceof ConvexError) || typeof error.data !== 'object' || error.data === null
          || !('code' in error.data) || error.data.code !== 'personal_export_inventory_changed' || reauthorizations >= 3) throw error
        reauthorizations++
        authorizationId = await authorize()
      }
    }
  }

  let metadata
  try {
    metadata = await client.query(api.dataExport.getExportMetadata, {})
  }
  catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to load user data'
    throw createError({ statusCode: 500, statusMessage: message })
  }

  const today = new Date().toISOString().slice(0, 10)
  const filename = `budds-export-${today}.zip`

  setResponseHeader(event, 'Content-Type', 'application/zip')
  setResponseHeader(event, 'Content-Disposition', `attachment; filename="${filename}"`)
  setResponseHeader(event, 'Cache-Control', 'no-store')

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
  const writer = writable.getWriter()
  const unresolvedDocuments: string[] = []
  const nonFileBackedDocuments: NonFileBackedDocument[] = []
  const counts: Record<string, number> = {}
  let zipWriteError: Error | null = null
  let zipWritePromise: Promise<void> = Promise.resolve()

  const zip = new Zip((err, chunk, final) => {
    if (err) {
      zipWriteError = err
      return
    }

    zipWritePromise = zipWritePromise
      .then(() => writer.write(chunk))
      .then(async () => {
        if (final) await writer.close()
      })
  })

  const flushZipOutput = async () => {
    if (zipWriteError) throw zipWriteError
    await zipWritePromise
    if (zipWriteError) throw zipWriteError
  }

  const readCollection = async function* (collection: ExportCollection): AsyncGenerator<ExportRow> {
    let cursor: string | null = null
    let yielded = 0
    let cursorRestarts = 0

    while (true) {
      const paginationOpts = { cursor, numItems: EXPORT_PAGE_SIZE }
      let result: ExportPage
      try {
        result = await authorizedRead(authorizationId => collection === 'learnResponseCommandReceipts'
          ? client.mutation(api.dataExport.getResponseReceiptPage, { authorizationId, paginationOpts })
          : client.query(api.dataExport.getUserDataPage, { collection, authorizationId, paginationOpts }))
      }
      catch (error) {
        if (cursor !== null && yielded === 0 && cursorRestarts < 3 && isExportCursorRestart(error)) {
          cursorRestarts++
          cursor = null
          continue
        }
        throw error
      }

      for (const row of result.page) {
        yielded++
        yield row
      }
      if (result.isDone) return
      if (!result.continueCursor || result.continueCursor === cursor) {
        throw new Error(`Export pagination did not advance for ${collection}`)
      }
      cursor = result.continueCursor
    }
  }

  const readAttemptAnswers = async function* (): AsyncGenerator<ExportRow> {
    for await (const attempt of readCollection('quizAttempts')) {
      let cursor: string | null = null
      while (true) {
        const result = await authorizedRead(authorizationId => client.query(api.dataExport.getAttemptAnswersPage, {
          attemptId: attempt._id as Id<'quizAttempts'>,
          authorizationId,
          paginationOpts: { cursor, numItems: EXPORT_PAGE_SIZE },
        })) as ExportPage | null
        if (!result) break

        for (const row of result.page) yield row
        if (result.isDone) break
        if (!result.continueCursor || result.continueCursor === cursor) {
          throw new Error(`Export pagination did not advance for attempt ${attempt._id}`)
        }
        cursor = result.continueCursor
      }
    }
  }

  const readCourseSourceDocs = async function* (): AsyncGenerator<ExportRow> {
    for await (const course of readCollection('courses')) {
      let cursor: string | null = null
      while (true) {
        const result = await authorizedRead(authorizationId => client.query(api.dataExport.getCourseSourceDocsPage, {
          courseId: course._id as Id<'courses'>,
          authorizationId,
          paginationOpts: { cursor, numItems: EXPORT_PAGE_SIZE },
        })) as ExportPage | null
        if (!result) break

        for (const row of result.page) yield row
        if (result.isDone) break
        if (!result.continueCursor || result.continueCursor === cursor) {
          throw new Error(`Export pagination did not advance for course ${course._id}`)
        }
        cursor = result.continueCursor
      }
    }
  }

  const addJsonStream = async (name: string, rows: AsyncIterable<unknown>, omitEmpty = false) => {
    const open = async () => {
      const entry = new ZipDeflate(name, { level: 6 })
      zip.add(entry)
      entry.push(new TextEncoder().encode('[\n'), false)
      await flushZipOutput()
      return entry
    }

    let entry = omitEmpty ? undefined : await open()
    let count = 0
    for await (const row of rows) {
      entry ??= await open()
      if (count > 0) entry.push(new TextEncoder().encode(',\n'), false)
      entry.push(encodeJson(row), false)
      await flushZipOutput()
      count++
    }

    if (entry) {
      entry.push(new TextEncoder().encode('\n]\n'), true)
      await flushZipOutput()
    }
    return count
  }

  const addJsonValue = async (name: string, value: unknown) => {
    const entry = new ZipDeflate(name, { level: 6 })
    zip.add(entry)
    entry.push(encodeJson(value), true)
    await flushZipOutput()
  }

  const addDocument = async (doc: ExportRow) => {
    const documentId = doc._id as Id<'documents'>
    const nonFileBackedDocument = getNonFileBackedDocument(doc)
    if (nonFileBackedDocument) {
      nonFileBackedDocuments.push(nonFileBackedDocument)
      return
    }

    const urlInfo = await authorizedRead(authorizationId => client.query(api.dataExport.getDocumentDownloadUrl, { documentId, authorizationId }))

    if (!urlInfo?.url) {
      unresolvedDocuments.push(String(documentId))
      return
    }

    let response: Response
    try {
      response = await fetch(urlInfo.url)
    }
    catch {
      unresolvedDocuments.push(String(documentId))
      return
    }

    if (!response.ok || !response.body) {
      unresolvedDocuments.push(String(documentId))
      return
    }

    const extension = getSafeDocumentExtension(urlInfo.filename)
    const entry = new ZipPassThrough(`documents/${documentId}${extension}`)
    zip.add(entry)
    const reader = response.body.getReader()

    while (true) {
      const result = await reader.read()

      if (result.done) break
      if (result.value.byteLength > 0) {
        entry.push(result.value, false)
        await flushZipOutput()
      }
    }

    entry.push(new Uint8Array(0), true)
    await flushZipOutput()
  }

  ;(async () => {
    try {
      for (const collection of EXPORT_COLLECTIONS.filter(includeCollection)) {
        const pilotCollection = Object.hasOwn(PILOT_EXPORT_FLAGS, collection)
        const progressionCollection = Object.hasOwn(PROGRESSION_EXPORT_FLAGS, collection)
        const teachingBriefCollection = Object.hasOwn(TEACHING_BRIEF_EXPORT_FLAGS, collection)
        const phaseECollection = Object.hasOwn(PHASE_E_EXPORT_FLAGS, collection)
        const phaseGCollection = Object.hasOwn(PHASE_G_EXPORT_FLAGS, collection)
          || Object.hasOwn(PHASE_G_FOLDERLESS_EXPORT_FLAGS, collection)
        const m2DailyLoopCollection = Object.hasOwn(M2_DAILY_LOOP_EXPORT_FLAGS, collection)
        const m4MultimodalCollection = Object.hasOwn(M4_MULTIMODAL_EXPORT_FLAGS, collection)
        const m4PhaseFCollection = Object.hasOwn(M4_PHASE_F_EXPORT_FLAGS, collection)
        const m5CapstoneCollection = Object.hasOwn(M5_CAPSTONE_EXPORT_FLAGS, collection)
        const m5CreatorTrackCollection = Object.hasOwn(M5_CREATOR_TRACK_EXPORT_FLAGS, collection)
        if (collection === 'learnSeparationProofs' && !LEARN_MEASUREMENT_CAPABILITIES.responses) continue
        if (pilotCollection && !metadata.pilotCollections?.some(table => table === collection)) continue
        if (progressionCollection && !metadata.progressionCollections?.some(table => table === collection)) continue
        if (teachingBriefCollection && !metadata.teachingBriefCollections?.some(table => table === collection)) continue
        if (phaseECollection && !metadata.phaseECollections?.some(table => table === collection)) continue
        if (phaseGCollection && !metadata.phaseGCollections?.some(table => table === collection)) continue
        if (m2DailyLoopCollection && !metadata.m2DailyLoopCollections?.some(table => table === collection)) continue
        if (m4MultimodalCollection && !metadata.m4MultimodalCollections?.some(table => table === collection)) continue
        if (m4PhaseFCollection && !metadata.m4PhaseFCollections?.some(table => table === collection)) continue
        if (m5CapstoneCollection && !metadata.m5CapstoneCollections?.some(table => table === collection)) continue
        if (m5CreatorTrackCollection && !metadata.m5CreatorTrackCollections?.some(table => table === collection)) continue
        const conditionalCollection = pilotCollection || progressionCollection || teachingBriefCollection || phaseECollection || phaseGCollection || m2DailyLoopCollection || m4MultimodalCollection || m4PhaseFCollection || m5CapstoneCollection || m5CreatorTrackCollection
        const count = await addJsonStream(`${collection}.json`, readCollection(collection), conditionalCollection)
        if (!conditionalCollection || count > 0) counts[collection] = count
      }

      counts.attemptAnswers = await addJsonStream('attemptAnswers.json', readAttemptAnswers())
      counts.courseSourceDocs = await addJsonStream('courseSourceDocs.json', readCourseSourceDocs())

      for await (const doc of readCollection('documents')) {
        await addDocument(doc)
      }

      await addJsonValue('manifest.json', {
        schemaVersion: 11,
        assessmentDisclosure: {
          version: 'learn-v2.assessment-disclosure.v1',
          omittedCategories: ['private_scoring', 'unseen_forms', 'private_evidence', 'provider_payloads'],
        },
        measurementStorage: {
          version: LEARN_MEASUREMENT_STORAGE_VERSION,
          policies: LEARN_MEASUREMENT_STORAGE_MANIFEST.filter(entry =>
            includeCollection(entry.table) && (!Object.hasOwn(PILOT_EXPORT_FLAGS, entry.table) || Object.hasOwn(counts, entry.table)))
            .map(entry => ({ collection: entry.table, projection: entry.export })),
          omitted: ['unseen_prompts', 'keys', 'private_rubrics', 'solutions', 'private_evidence', 'scorer_payloads', 'assignment_seeds', 'viewer_grants'],
        },
        ...(LEARN_PROGRESSION_STORAGE_MANIFEST.some(entry => Object.hasOwn(counts, entry.table))
          ? {
              progressionStorage: {
                version: LEARN_PROGRESSION_STORAGE_VERSION,
                policies: LEARN_PROGRESSION_STORAGE_MANIFEST.filter(entry => Object.hasOwn(counts, entry.table))
                  .map(entry => ({ collection: entry.table, projection: entry.export })),
                omitted: ['teaching_epoch_pins', 'idempotency_key_hashes', 'request_digests', 'graph_digests', 'private_evidence'],
              },
            }
          : {}),
        ...(LEARN_TEACHING_BRIEF_STORAGE_MANIFEST.some(entry => Object.hasOwn(counts, entry.table))
          ? {
              teachingBriefStorage: {
                version: LEARN_TEACHING_BRIEF_STORAGE_VERSION,
                policies: LEARN_TEACHING_BRIEF_STORAGE_MANIFEST.filter(entry => Object.hasOwn(counts, entry.table))
                  .map(entry => ({ collection: entry.table, projection: entry.export })),
                omitted: ['teaching_epoch_pins', 'selected_pins', 'brief_digests', 'request_digests', 'hidden_guides', 'verification_receipts', 'private_evidence'],
              },
            }
          : {}),
        ...(LEARN_PHASE_E_STORAGE_MANIFEST.some(entry => Object.hasOwn(counts, entry.table))
          ? {
              phaseEStorage: {
                version: LEARN_PHASE_E_STORAGE_VERSION,
                policies: LEARN_PHASE_E_STORAGE_MANIFEST.filter(entry => Object.hasOwn(counts, entry.table))
                  .map(entry => ({ collection: entry.table, projection: entry.export })),
                omitted: ['private_rubrics', 'answer_keys', 'held_out_features', 'case_aliases', 'request_digests', 'idempotency_key_hashes', 'model_suggestions', 'teaching_epoch_pins', 'source_references', 'weights_digests'],
              },
            }
          : {}),
        ...(Object.hasOwn(counts, 'phaseGSearchReservations')
          || Object.hasOwn(counts, 'phaseGFolderlessVoids')
          || Object.hasOwn(counts, 'phaseGFolderlessSources')
          ? {
              phaseGStorage: {
                version: LEARN_PHASE_G_STORAGE_VERSION,
                policies: [
                  ...(Object.hasOwn(counts, 'phaseGSearchReservations')
                    ? [{ collection: 'phaseGSearchReservations', projection: 'redacted_metadata' }]
                    : []),
                  ...(Object.hasOwn(counts, 'phaseGFolderlessVoids')
                    ? [{ collection: 'phaseGFolderlessVoids', projection: 'owner_content' }]
                    : []),
                  ...(Object.hasOwn(counts, 'phaseGFolderlessSources')
                    ? [{ collection: 'phaseGFolderlessSources', projection: 'owner_content' }]
                    : []),
                ],
                omitted: ['provider_names', 'provider_accounts', 'provider_windows', 'provider_request_ids', 'budget_periods', 'dollar_balances', 'permit_hashes', 'idempotency_key_hashes', 'request_fingerprints', 'query_digests'],
              },
            }
          : {}),
        ...(Object.keys(M2_DAILY_LOOP_EXPORT_FLAGS).some(table => Object.hasOwn(counts, table))
          ? {
              m2DailyLoopStorage: {
                version: LEARN_M2_DAILY_LOOP_STORAGE_VERSION,
                policies: (Object.keys(M2_DAILY_LOOP_EXPORT_FLAGS) as Array<keyof typeof M2_DAILY_LOOP_EXPORT_FLAGS>)
                  .filter(table => Object.hasOwn(counts, table))
                  .map(table => ({ collection: table, projection: 'owner_allowlist' })),
                omitted: ['rubric_snapshots', 'answer_keys', 'criterion_results', 'held_out_assessments'],
              },
            }
          : {}),
        ...(Object.keys(M4_MULTIMODAL_EXPORT_FLAGS).some(table => Object.hasOwn(counts, table))
          ? {
              m4MultimodalStorage: {
                version: LEARN_M4_MULTIMODAL_STORAGE_VERSION,
                policies: (Object.keys(M4_MULTIMODAL_EXPORT_FLAGS) as Array<keyof typeof M4_MULTIMODAL_EXPORT_FLAGS>)
                  .filter(table => Object.hasOwn(counts, table))
                  .map(table => ({ collection: table, projection: 'redacted_metadata' })),
                omitted: ['raw_payloads', 'transcripts', 'withdrawn_sources', 'rubric_snapshots', 'answer_keys'],
              },
            }
          : {}),
        ...(Object.keys(M4_PHASE_F_EXPORT_FLAGS).some(table => Object.hasOwn(counts, table))
          ? {
              m4PhaseFStorage: {
                version: LEARN_M4_PHASE_F_STORAGE_VERSION,
                policies: (Object.keys(M4_PHASE_F_EXPORT_FLAGS) as Array<keyof typeof M4_PHASE_F_EXPORT_FLAGS>)
                  .filter(table => Object.hasOwn(counts, table))
                  .map(table => ({ collection: table, projection: 'redacted_metadata' })),
                omitted: ['snapshot_payloads', 'decision_payloads', 'assignment_payloads', 'exposure_payloads', 'withdrawn_sources', 'rubric_snapshots', 'answer_keys'],
              },
            }
          : {}),
        ...(Object.keys(M5_CAPSTONE_EXPORT_FLAGS).some(table => Object.hasOwn(counts, table))
          ? {
              m5CapstoneStorage: {
                version: LEARN_M5_CAPSTONE_STORAGE_VERSION,
                policies: (Object.keys(M5_CAPSTONE_EXPORT_FLAGS) as Array<keyof typeof M5_CAPSTONE_EXPORT_FLAGS>)
                  .filter(table => Object.hasOwn(counts, table))
                  .map(table => ({ collection: table, projection: 'redacted_metadata' })),
                omitted: ['signing_keys', 'bridge_signatures', 'signed_envelopes', 'withdrawn_sources', 'rubric_snapshots', 'answer_keys'],
              },
            }
          : {}),
        ...(Object.keys(M5_CREATOR_TRACK_EXPORT_FLAGS).some(table => Object.hasOwn(counts, table))
          ? {
              m5CreatorTrackStorage: {
                version: LEARN_M5_CREATOR_TRACK_STORAGE_VERSION,
                policies: (Object.keys(M5_CREATOR_TRACK_EXPORT_FLAGS) as Array<keyof typeof M5_CREATOR_TRACK_EXPORT_FLAGS>)
                  .filter(table => Object.hasOwn(counts, table))
                  .map(table => ({ collection: table, projection: 'redacted_metadata' })),
                omitted: ['held_out_assessments', 'answer_keys', 'rubric_snapshots', 'private_author_notes', 'withdrawn_sources'],
              },
            }
          : {}),
        exportedAt: new Date().toISOString(),
        userId: metadata.userId,
        user: metadata.user,
        counts,
        unresolvedDocuments,
        nonFileBackedDocuments,
      })

      zip.end()
      await flushZipOutput()
    }
    catch (err) {
      try {
        zip.terminate()
      }
      catch {
        // The ZIP may already be terminal after an output-stream failure.
      }
      await writer.abort(err).catch(() => {})
    }
  })()

  return sendStream(event, readable as unknown as ReadableStream)
})
