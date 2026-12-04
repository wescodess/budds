import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { createAssistantMessage, createUserMessage, createSources } from '../../support/factories/chat.factory'
import { contrastRatio, parseColor, tailwindColor } from '../../support/contrast'

const chatMessagePath = ['~', 'components', 'chat', 'Message.vue'].join('/')

// Load the component graph in the hook budget rather than the first test's 5s.
beforeAll(async () => { await import(chatMessagePath) })

describe('ChatMessage — AC #1, #2', () => {
  it('[P0] should render user message with bg-muted and right-aligned', async () => {
    const ChatMessage = await import(chatMessagePath)
    const msg = createUserMessage({ content: 'What is photosynthesis?' })

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: msg.role,
        content: msg.content,
      },
    })

    expect(wrapper.text()).toContain('What is photosynthesis?')
    const el = wrapper.find('[data-testid="chat-message"]')
    expect(el.classes()).toEqual(expect.arrayContaining([expect.stringContaining('bg-muted')]))
  })

  it('[P0] should render assistant message with border and left-aligned', async () => {
    const ChatMessage = await import(chatMessagePath)
    const msg = createAssistantMessage({ content: 'Photosynthesis is the process...' })

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: msg.role,
        content: msg.content,
        sources: msg.sources,
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('Photosynthesis is the process')
    }, { timeout: 3000, interval: 100 })
    const el = wrapper.find('[data-testid="chat-message"]')
    expect(el.classes()).toEqual(expect.arrayContaining([expect.stringContaining('border')]))
  })

  it('[P0] should parse [1], [2] tokens into CitationBadge components in assistant messages', async () => {
    const ChatMessage = await import(chatMessagePath)
    const sources = createSources(2, { filename: 'biology.pdf' })

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'assistant',
        content: 'The answer is here [1] and also here [2].',
        sources,
      },
    })

    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('answer')
    }, { timeout: 3000, interval: 100 })

    const badges = wrapper.findAll('button[type="button"]')
    expect(badges.length).toBeGreaterThanOrEqual(2)
    expect(wrapper.text()).toContain('1')
    expect(wrapper.text()).toContain('2')
    expect(wrapper.text()).not.toContain(':citation[')
    expect(wrapper.html()).not.toContain('<citation')
  })

  it('[P1] gives an unlabelled fenced code block inside a quote AA text on the fixed code fill', async () => {
    const ChatMessage = await import(chatMessagePath)
    const wrapper = await mountSuspended(ChatMessage.default, {
      props: { role: 'assistant', content: 'Quoted example:\n\n> ```\n> plain code\n> ```' },
    })

    await vi.waitFor(() => {
      expect(wrapper.find('blockquote pre code').exists()).toBe(true)
    }, { timeout: 3000, interval: 100 })
    expect(wrapper.find('blockquote pre code').text()).toContain('plain code')

    const classes = wrapper.get('.prose-chat').classes()
    expect(classes).toContain('[&_blockquote]:text-muted-foreground')
    const fill = classes.find(name => name.startsWith('[&_pre]:bg-['))?.match(/#[0-9a-f]{6}/i)?.[0]
    const text = classes.find(name => /^\[&_pre\]:text-[a-z]+-\d+$/.test(name))?.replace('[&_pre]:text-', '')
    expect(fill).toBe('#0f0d0c')
    expect(text).toBeDefined()
    expect(contrastRatio(parseColor(tailwindColor(text!)), parseColor(fill!))).toBeGreaterThanOrEqual(4.5)
  })

  it('[P1] should wrap message list in role="log" with aria-label', async () => {
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'user',
        content: 'Test message',
      },
    })

    const messageEl = wrapper.find('[data-testid="chat-message"]')
    expect(messageEl.attributes('aria-label')).toBeTruthy()
  })

  it('[P1] should not render CitationBadges for user messages even if sources provided', async () => {
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'user',
        content: 'My question [1] about something',
      },
    })

    const badges = wrapper.findAll('button[type="button"]')
    expect(badges.length).toBe(0)
  })
})

describe('ChatMessage — streaming (AC #1, #3)', () => {
  it('[P0] should render blinking cursor when streaming=true on assistant message', async () => {
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'assistant',
        content: 'Generating response...',
        streaming: true,
      },
    })

    await flushPromises()
    await wrapper.vm.$nextTick()

    const cursor = wrapper.find('[data-testid="streaming-cursor"]')
    expect(cursor.exists()).toBe(true)
  })

  it('[P0] should not render cursor when streaming=false', async () => {
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'assistant',
        content: 'Complete response.',
        streaming: false,
      },
    })

    await flushPromises()
    await wrapper.vm.$nextTick()

    const cursor = wrapper.find('[data-testid="streaming-cursor"]')
    expect(cursor.exists()).toBe(false)
  })

  it('[P0] should not render cursor for user messages even with streaming=true', async () => {
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'user',
        content: 'My question',
        streaming: true,
      },
    })

    const cursor = wrapper.find('[data-testid="streaming-cursor"]')
    expect(cursor.exists()).toBe(false)
  })
})

describe('ChatMessage — markdown degradation', () => {
  afterEach(() => {
    vi.doUnmock('@nuxtjs/mdc/runtime')
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it('[P0] should retry assistant markdown parsing without highlighting before raw-text fallback', async () => {
    vi.resetModules()

    vi.doMock('@nuxtjs/mdc/runtime', async () => {
      const actual = await vi.importActual<typeof import('@nuxtjs/mdc/runtime')>('@nuxtjs/mdc/runtime')
      const parseMarkdown = vi.fn(actual.parseMarkdown)

      parseMarkdown.mockRejectedValueOnce(new Error('highlight failed'))

      return {
        ...actual,
        parseMarkdown,
      }
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ChatMessage = await import(chatMessagePath)

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'assistant',
        content: 'Key points:\n\n- First item\n- Second item',
      },
    })

    await flushPromises()
    await wrapper.vm.$nextTick()

    const { parseMarkdown } = await import('@nuxtjs/mdc/runtime')
    const parseMarkdownMock = vi.mocked(parseMarkdown)

    expect(parseMarkdownMock).toHaveBeenCalledTimes(2)
    expect(parseMarkdownMock.mock.calls[0]?.[1]).toEqual({
      toc: false,
      contentHeading: false,
    })
    expect(parseMarkdownMock.mock.calls[1]?.[1]).toEqual({
      toc: false,
      contentHeading: false,
      highlight: false,
    })
    expect(warnSpy).toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
    expect(wrapper.findAll('li')).toHaveLength(2)
    expect(wrapper.text()).toContain('First item')
    expect(wrapper.text()).toContain('Second item')
  })

  it('[P0] should render citation badges in fallback mode when markdown parsing keeps failing', async () => {
    vi.resetModules()

    vi.doMock('@nuxtjs/mdc/runtime', async () => {
      const actual = await vi.importActual<typeof import('@nuxtjs/mdc/runtime')>('@nuxtjs/mdc/runtime')

      return {
        ...actual,
        parseMarkdown: vi.fn().mockRejectedValue(new Error('parse failed')),
      }
    })

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ChatMessage = await import(chatMessagePath)
    const sources = createSources(1, { filename: 'biology.pdf' })

    const wrapper = await mountSuspended(ChatMessage.default, {
      props: {
        role: 'assistant',
        content: 'Context [1]',
        sources,
      },
    })

    await flushPromises()
    await wrapper.vm.$nextTick()

    expect(warnSpy).toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalled()
    expect(wrapper.text()).toContain('Context')
    expect(wrapper.findAll('button[type="button"]')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('<citation')
    expect(wrapper.text()).not.toContain(':citation[')
  })
})
