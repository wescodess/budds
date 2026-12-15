import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../../convex/_generated/api'

const capabilities = vi.hoisted(() => ({ responses: true }))
const deliveryMutation = vi.hoisted(() => vi.fn())
const legacyQuery = vi.hoisted(() => vi.fn())
const requestQuery = vi.fn()
const setHeader = vi.fn()
vi.mock('../../utils/convex-client', () => ({ makeConvexClient: () => ({ mutation: deliveryMutation, query: legacyQuery }) }))
vi.stubGlobal('defineEventHandler', <T>(handler: T) => handler)
vi.stubGlobal('getQuery', requestQuery)
vi.stubGlobal('setResponseHeader', setHeader)
vi.stubGlobal('createError', (options: { statusCode: number, statusMessage: string }) => Object.assign(new Error(options.statusMessage), options))
const handler = (await import('./section-cache-payload.get')).default

describe('section offline transport lineage', () => {
  beforeEach(() => {
    capabilities.responses = true
    deliveryMutation.mockReset()
    legacyQuery.mockReset()
    requestQuery.mockReset().mockReturnValue({ sectionId: 'section_1' })
    setHeader.mockClear()
  })

  test('returns only the authoritative offline projection and always emits private, no-store when teaching delivery is enabled', async () => {
    const payload = { sectionId: 'section_1', contentBlocks: [{ type: 'text', content: 'Ordinary teaching' }] }
    deliveryMutation.mockResolvedValue({ admission: { status: 'ordinary' }, value: payload })
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).resolves.toEqual(payload)
    expect(deliveryMutation).toHaveBeenCalledWith(api.courseSections.getOfflineCachePayloadDelivery, expect.objectContaining({ sectionId: 'section_1', idempotencyKey: expect.any(String) }))
    expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', 'private, no-store')
  })

  test('forwards the requested route scope and returns the verified cache binding with private, no-store', async () => {
    requestQuery.mockReturnValue({ sectionId: 'section_1', courseId: 'course_1', folderId: 'folder_1' })
    const payload = { sectionId: 'section_1', courseId: 'course_1', scope: { folderId: 'folder_1', kind: 'ordinary' }, contentBlocks: [] }
    deliveryMutation.mockResolvedValue({ admission: { status: 'ordinary' }, value: payload })
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).resolves.toEqual(payload)
    expect(deliveryMutation).toHaveBeenCalledWith(api.courseSections.getOfflineCachePayloadDelivery, expect.objectContaining({
      sectionId: 'section_1', courseId: 'course_1', folderId: 'folder_1',
    }))
    expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', 'private, no-store')
  })

  test('rejects a protected nested payload without returning an offline envelope and still emits private, no-store', async () => {
    deliveryMutation.mockRejectedValue(new Error('Teaching input is unavailable'))
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).rejects.toThrow('Teaching input is unavailable')
    expect(deliveryMutation).toHaveBeenCalledOnce()
    expect(setHeader).toHaveBeenCalledWith(expect.anything(), 'Cache-Control', 'private, no-store')
  })

  test('preserves exact off-mode parity by omitting Cache-Control and using the legacy query when teaching delivery is disabled', async () => {
    capabilities.responses = false
    const payload = { sectionId: 'section_1', contentBlocks: [{ type: 'text', content: 'Legacy off-mode teaching' }] }
    legacyQuery.mockResolvedValue(payload)
    await expect(handler({ context: { convexToken: 'owner-token' } } as never)).resolves.toEqual(payload)
    expect(legacyQuery).toHaveBeenCalledWith(api.courseSections.getOfflineCachePayload, { sectionId: 'section_1' })
    expect(deliveryMutation).not.toHaveBeenCalled()
    expect(setHeader).not.toHaveBeenCalled()
  })
})

vi.mock('../../../shared/learn-v2-measurement-storage-manifest', async importOriginal => {
  const original = await importOriginal<typeof import('../../../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...original,
    LEARN_MEASUREMENT_CAPABILITIES: {
      ...original.LEARN_MEASUREMENT_CAPABILITIES,
      get responses() { return capabilities.responses },
    },
  }
})
