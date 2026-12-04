import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { appToken, contrastRatio, parseColor } from '../../support/contrast'

const componentPath = ['~', 'components', 'learn', 'CreateCourseCard.vue'].join('/')
const LIGHT_FOCUS_RING = 'oklch(0.555 0.163 48.998)'
const TOKENS = ['foreground', 'muted-foreground', 'card', 'background', 'input', 'primary']

async function mountCard() {
  const Comp = await import(componentPath)
  return mountSuspended(Comp.default)
}

function token(classes: string[], prefix: string) {
  const found = classes.map(name => name.match(new RegExp(`^${prefix}-(.+)$`))?.[1]).filter((name): name is string => Boolean(name && TOKENS.includes(name)))
  expect(found, `${prefix} token in ${classes.join(' ')}`).toHaveLength(1)
  return found[0]!
}

async function tilePairs() {
  const wrapper = await mountCard()
  const button = wrapper.get('[data-testid="create-course-card"]')
  const surface = token(button.classes(), 'bg')
  return {
    surface,
    label: token(wrapper.get('span').classes(), 'text'),
    icon: token(button.classes(), 'text'),
  }
}

describe('CreateCourseCard', () => {
  it('renders create course text', async () => {
    const wrapper = await mountCard()
    expect(wrapper.text()).toContain('Create Void')
  })

  it('renders a decorative plus icon', async () => {
    const wrapper = await mountCard()
    expect(wrapper.get('svg').attributes('aria-hidden')).toBe('true')
  })

  it('emits create event on click', async () => {
    const wrapper = await mountCard()
    const button = wrapper.find('[data-testid="create-course-card"]')
    await button.trigger('click')
    expect(wrapper.emitted('create')).toHaveLength(1)
  })

  it('draws its focus ring with the Learn focus token, not the folder-tinted ring', async () => {
    const classes = (await mountCard()).get('[data-testid="create-course-card"]').classes()
    expect(classes).toContain('focus-visible:ring-[var(--learn-focus-ring)]')
    expect(classes).not.toContain('focus-visible:ring-ring')
  })

  it.each(FOLDER_COLORS.flatMap(color => [['light', false, LIGHT_FOCUS_RING], ['dark', true, appToken('.dark', 'ring')]].map(([theme, dark, ring]) => ({ key: color.key, hex: color.hex, theme, dark: dark as boolean, ring: ring as string }))))(
    'keeps the focus ring at 3:1 against the $key tile and page in $theme', async ({ hex, dark, ring }) => {
      const { surface } = await tilePairs()
      const vars = folderThemeVars(hex, dark)
      for (const name of [surface, 'background']) {
        expect(contrastRatio(parseColor(ring), parseColor(vars[`--${name}`]!)), name).toBeGreaterThanOrEqual(3)
      }
    })

  it.each([['light', ':root', LIGHT_FOCUS_RING], ['dark', '.dark', appToken('.dark', 'ring')]] as const)('keeps the focus ring at 3:1 against the global %s tile and page', async (_theme, scope, ring) => {
    const { surface } = await tilePairs()
    for (const name of [surface, 'background']) {
      expect(contrastRatio(parseColor(ring), parseColor(appToken(scope, name))), name).toBeGreaterThanOrEqual(3)
    }
  })

  it.each([['light', ':root'], ['dark', '.dark']] as const)('keeps the label at AA and the icon at 3:1 on the global %s tile', async (_theme, scope) => {
    const { surface, label, icon } = await tilePairs()
    const fill = parseColor(appToken(scope, surface))
    expect(contrastRatio(parseColor(appToken(scope, label)), fill)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(parseColor(appToken(scope, icon)), fill)).toBeGreaterThanOrEqual(3)
  })

  it.each(FOLDER_COLORS.flatMap(color => [['light', false], ['dark', true]].map(([theme, dark]) => ({ key: color.key, hex: color.hex, theme, dark: dark as boolean }))))(
    'keeps the label at AA and the icon at 3:1 on the $key tile in $theme', async ({ hex, dark }) => {
      const { surface, label, icon } = await tilePairs()
      const vars = folderThemeVars(hex, dark)
      const fill = parseColor(vars[`--${surface}`]!)
      expect(contrastRatio(parseColor(vars[`--${label}`]!), fill)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(parseColor(vars[`--${icon}`]!), fill)).toBeGreaterThanOrEqual(3)
    })
})
