import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h } from 'vue'
import { TooltipProvider } from 'reka-ui'
import { BookOpen } from '@lucide/vue'
import { mockMatchMedia } from '../../support/match-media'

describe('FolderShellRailItem', () => {
  it.each([
    ['expanded', false, false],
    ['compact pointer', true, false],
    ['compact touch', true, true],
  ])('renders the %s count in foreground text so it holds contrast on tinted muted fills', async (branch, compact, touch) => {
    mockMatchMedia({ mobile: false, touch })
    const Item = (await import('~/components/folder-shell/FolderShellRailItem.vue')).default
    const Host = defineComponent(() => () => h(TooltipProvider, null, () => h(Item, { label: 'Learn', icon: BookOpen, count: 3, compact })))
    const wrapper = await mountSuspended(Host)
    const button = wrapper.get('[data-testid="rail-item-learn"]')
    if (branch === 'compact touch') expect(button.attributes('aria-haspopup')).toBe('dialog')
    else if (branch === 'compact pointer') expect(button.attributes('data-state')).toBeDefined()
    else expect(button.attributes('data-state')).toBeUndefined()
    const count = button.findAll('span').find(span => span.text() === '3')
    expect(count, 'count badge').toBeDefined()
    expect(count!.classes()).toEqual(expect.arrayContaining(['bg-muted', 'text-foreground']))
    expect(count!.classes()).not.toContain('text-muted-foreground')
    wrapper.unmount()
  })
})
