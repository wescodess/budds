import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../../convex/_generated/api'

const query = vi.hoisted(() => vi.fn())
const requestQuery = vi.fn()
const setHeader = vi.fn()
vi.mock('../../utils/convex-client', () => ({ makeConvexClient: () => ({ mutation:query }) }))
vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
vi.stubGlobal('getQuery', requestQuery)
vi.stubGlobal('setResponseHeader', setHeader)
vi.stubGlobal('createError', (options: { statusCode: number, statusMessage: string }) => Object.assign(new Error(options.statusMessage), options))
const handler = (await import('./section-cache-payload.get')).default

describe('section offline transport lineage', () => {
  beforeEach(() => {
    query.mockReset()
    requestQuery.mockReset().mockReturnValue({ sectionId: 'section_1' })
    setHeader.mockClear()
  })

  test('returns only the authoritative offline projection', async () => {
    const payload = { sectionId: 'section_1', contentBlocks: [{ type: 'text', content: 'Ordinary teaching' }] }
    query.mockResolvedValue({admission:{status:'ordinary'},value:payload})
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).resolves.toEqual(payload)
    expect(query).toHaveBeenCalledWith(api.courseSections.getOfflineCachePayloadDelivery, expect.objectContaining({ sectionId: 'section_1',idempotencyKey:expect.any(String) }))
  })

  test('forwards the requested route scope and returns the verified cache binding', async () => {
    requestQuery.mockReturnValue({ sectionId: 'section_1', courseId: 'course_1', folderId: 'folder_1' })
    const payload = { sectionId: 'section_1', courseId: 'course_1', scope: { folderId: 'folder_1', kind: 'ordinary' }, contentBlocks: [] }
    query.mockResolvedValue({ admission: { status: 'ordinary' }, value: payload })
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).resolves.toEqual(payload)
    expect(query).toHaveBeenCalledWith(api.courseSections.getOfflineCachePayloadDelivery, expect.objectContaining({
      sectionId: 'section_1', courseId: 'course_1', folderId: 'folder_1',
    }))
    expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', 'private, no-store')
  })

  test('rejects a protected nested payload without returning an offline envelope', async () => {
    query.mockRejectedValue(new Error('Teaching input is unavailable'))
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).rejects.toThrow('Teaching input is unavailable')
    expect(query).toHaveBeenCalledOnce()
  })
})

vi.mock('../../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../../shared/learn-v2-measurement-storage-manifest')>()
  return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})
