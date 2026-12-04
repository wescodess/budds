import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { appToken, composite, contrastRatio, parseColor, tailwindColor, type Rgb } from '../../support/contrast'

const componentPath = ['~', 'components', 'learn', 'OfflineBanner.vue'].join('/')

type Theme = 'light' | 'dark'
type Surface = { name: string, theme: Theme, foreground: Rgb, background: Rgb }

const surfaces: Surface[] = (['light', 'dark'] as const).flatMap((theme) => {
  const scope = theme === 'dark' ? '.dark' : ':root'
  const global = { name: `global ${theme}`, theme, foreground: parseColor(appToken(scope, 'foreground')), background: parseColor(appToken(scope, 'background')) }
  const folders = FOLDER_COLORS.map((color) => {
    const vars = folderThemeVars(color.hex, theme === 'dark')
    return { name: `${color.key} folder ${theme}`, theme, foreground: parseColor(vars['--foreground']!), background: parseColor(vars['--background']!) }
  })
  return [global, ...folders]
})

function utility(classes: string[], prefix: 'text' | 'bg', theme: Theme) {
  const colour = prefix === 'text' ? /^text-(foreground|current|amber-\d+)$/ : /^bg-amber-\d+\/\d+$/
  const candidates = classes.filter(name => colour.test(name.replace(/^dark:/, '')))
  return candidates.find(name => theme === 'dark' && name.startsWith('dark:'))?.slice(5)
    ?? candidates.find(name => !name.startsWith('dark:'))
}

function textColor(classes: string[], surface: Surface, inherited?: Rgb): Rgb {
  const name = utility(classes, 'text', surface.theme)?.slice('text-'.length)
  if (name === 'current') {
    if (!inherited) throw new Error('No inherited colour')
    return inherited
  }
  if (name === 'foreground') return surface.foreground
  if (name?.startsWith('amber-')) return parseColor(tailwindColor(name))
  throw new Error(`Unresolved text utility ${name}`)
}

function backgroundColor(classes: string[], surface: Surface): Rgb {
  const match = utility(classes, 'bg', surface.theme)?.match(/^bg-(amber-\d+)\/(\d+)$/)
  if (!match) throw new Error('Unresolved background utility')
  return composite(parseColor(tailwindColor(match[1]!)), Number(match[2]) / 100, surface.background)
}

describe('OfflineBanner', () => {
  let originalOnLine: boolean

  beforeEach(() => {
    originalOnLine = navigator.onLine
  })

  afterEach(() => {
    Object.defineProperty(navigator, 'onLine', {
      value: originalOnLine,
      writable: true,
      configurable: true,
    })
  })

  it('does not render when online', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)
    expect(wrapper.find('[data-testid="offline-banner"]').exists()).toBe(false)
  })

  it('renders when offline', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)
    expect(wrapper.find('[data-testid="offline-banner"]').exists()).toBe(true)
  })

  it('displays the correct offline message', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)
    expect(wrapper.text()).toContain("You're offline. Completed sections are available.")
  })

  it('has correct accessibility attributes', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)
    const banner = wrapper.find('[data-testid="offline-banner"]')
    expect(banner.attributes('role')).toBe('status')
    expect(banner.attributes('aria-live')).toBe('polite')
  })

  it('meets text and icon contrast against the banner fill on the global and every folder-tinted page in both themes', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)
    const banner = wrapper.get('[data-testid="offline-banner"]')
    const icon = banner.get('svg')
    expect(surfaces).toHaveLength(2 * (FOLDER_COLORS.length + 1))
    for (const surface of surfaces) {
      const fill = backgroundColor(banner.classes(), surface)
      const text = textColor(banner.classes(), surface)
      expect(contrastRatio(text, fill), `text on ${surface.name}`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(textColor(icon.classes(), surface, text), fill), `icon on ${surface.name}`).toBeGreaterThanOrEqual(3)
    }
    expect(icon.attributes('aria-hidden')).toBe('true')
  })

  it('shows banner when going offline and hides when back online', async () => {
    Object.defineProperty(navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    })
    const Comp = await import(componentPath)
    const wrapper = await mountSuspended(Comp.default)

    expect(wrapper.find('[data-testid="offline-banner"]').exists()).toBe(false)

    Object.defineProperty(navigator, 'onLine', {
      value: false,
      writable: true,
      configurable: true,
    })
    window.dispatchEvent(new Event('offline'))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="offline-banner"]').exists()).toBe(true)

    Object.defineProperty(navigator, 'onLine', {
      value: true,
      writable: true,
      configurable: true,
    })
    window.dispatchEvent(new Event('online'))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="offline-banner"]').exists()).toBe(false)
  })
})
