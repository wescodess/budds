import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { resetTeachingReads, teachingClient, teachingRead } from '../support/teaching-reads'

vi.mock('#shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#shared/learn-v2-measurement-storage-manifest')>()
  return { ...actual, LEARN_MEASUREMENT_CAPABILITIES: { ...actual.LEARN_MEASUREMENT_CAPABILITIES, responses: true } }
})

const roomRead = teachingRead('flashcardRooms:getRoom')
const roomData = roomRead.data as Ref<any>
const roomError = roomRead.error as Ref<any>
const room = { room: { title: 'Test Room' }, cards: [{ _id: 'c1', term: 'Mitosis', definition: 'Cell division', displayOrder: 0 }] }
const denied = (reasonCode: string) => Object.assign(new Error('denied'), { data: { admission: { status: 'denied', reasonCode } } })

mockNuxtImport('useConvex', () => () => teachingClient)
mockNuxtImport('useConvexQuery', () => () => ({ data: ref(null), error: ref(null), refresh: vi.fn() }))
mockNuxtImport('useConvexMutation', () => () => ({ mutate: vi.fn() }))

const componentPath = ['~', 'components', 'learn', 'FlashcardBlock.vue'].join('/')

async function mount(props: Record<string, unknown> = { roomId: 'room_123' }) {
  const Comp = await import(componentPath)
  const wrapper = await mountSuspended(Comp.default, { props })
  await flushPromises()
  return wrapper
}

describe('FlashcardBlock teaching read failures', () => {
  beforeEach(() => {
    resetTeachingReads()
    roomData.value = null
  })

  it('pauses while a check is open instead of loading forever', async () => {
    roomError.value = denied('test_open')
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('Loading flashcards...')
    expect(wrapper.get('[data-testid="flashcard-block-read-paused"]').text()).toContain('Paused while your check is open')
    expect(wrapper.find('[data-testid="flashcard-block-read-retry"]').exists()).toBe(false)
  })

  it('says the content is unavailable when disclosure is unknown', async () => {
    roomError.value = denied('disclosure_unknown')
    const wrapper = await mount()
    const paused = wrapper.get('[data-testid="flashcard-block-read-paused"]')
    expect(paused.text()).toContain('Check status couldn’t be confirmed')
    expect(paused.find('[data-testid="open-check-action-today"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="flashcard-block-read-retry"]').exists()).toBe(false)
  })

  it('retries a failed read and recovers to the cards', async () => {
    roomError.value = new Error('Network down')
    const wrapper = await mount()
    expect(wrapper.get('[data-testid="flashcard-block-read-error"]').text()).toContain('Could not load these flashcards.')
    const before = roomRead.subscriptions
    await wrapper.get('[data-testid="flashcard-block-read-retry"]').trigger('click')
    expect(roomRead.subscriptions).toBe(before + 1)
    roomError.value = null
    roomData.value = room
    await flushPromises()
    expect(wrapper.find('[data-testid="flashcard-block-read-error"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Mitosis')
  })

  it('keeps offline cards when offline', async () => {
    roomError.value = denied('test_open')
    const wrapper = await mount({ roomId: 'room_123', isOffline: true, offlineData: { cards: [{ term: 'Offline term', definition: 'Offline definition' }] } })
    expect(wrapper.find('[data-testid="flashcard-block-read-paused"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Offline term')
  })

  it.each(['test_open', 'unavailable'] as const)('drops shown and offline cards when a check opens after content was shown (%s)', async (reason) => {
    roomData.value = { room: { title: 'Test Room' }, cards: [{ _id: 'c1', term: 'Mitosis', definition: 'Cell division', displayOrder: 0 }, { _id: 'c2', term: 'Meiosis', definition: 'Gamete division', displayOrder: 1 }] }
    const wrapper = await mount({ roomId: 'room_123', isOffline: false, offlineData: { cards: [{ term: 'Offline term', definition: 'Offline definition' }] } })
    await wrapper.get('[data-testid="flag-button"]').trigger('click')
    expect(wrapper.find('[data-testid="flag-editor"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Mitosis')

    roomError.value = denied(reason)
    roomData.value = null
    await flushPromises()
    expect(wrapper.get(`[data-testid="flashcard-block-read-${reason === 'unavailable' ? 'error' : 'paused'}"]`).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Mitosis')
    expect(wrapper.find('[data-testid="flag-editor"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="flag-button"]').exists()).toBe(false)

    await wrapper.setProps({ isOffline: true })
    await flushPromises()
    expect(wrapper.get(`[data-testid="flashcard-block-read-${reason === 'unavailable' ? 'error' : 'paused'}"]`).exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Offline term')
    expect(wrapper.text()).not.toContain('Offline definition')
  })
  it('retains offline cards after a transport failure in the live query', async () => {
    roomData.value = room
    const wrapper = await mount({ roomId: 'room_123', isOffline: false, offlineData: { cards: [{ term: 'Offline term', definition: 'Offline definition' }] } })
    roomError.value = new Error('Network down')
    await wrapper.setProps({ isOffline: true })
    expect(wrapper.text()).toContain('Offline term')
    expect(wrapper.find('[data-testid="flashcard-block-read-error"]').exists()).toBe(false)
  })

})
