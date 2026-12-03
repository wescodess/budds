import { describe, expect, it } from 'vitest'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { appToken, composite, contrastRatio, parseColor, type Rgb } from '../../support/contrast'

const NON_TEXT_MINIMUM = 3
const SURFACES = ['background', 'card', 'popover', 'muted', 'secondary', 'sidebar'] as const

function inputOn(scope: ':root' | '.dark', surface: Rgb) {
  const token = appToken(scope, 'input')
  const translucent = token.match(/^oklch\((.+?)\s*\/\s*([\d.]+)%\)$/)
  if (!translucent) return parseColor(token)
  return composite(parseColor(`oklch(${translucent[1]})`), Number(translucent[2]) / 100, surface)
}

function worstFolderPairing(dark: boolean) {
  return FOLDER_COLORS.flatMap((color) => {
    const vars = folderThemeVars(color.hex, dark)
    return SURFACES.map(surface => ({
      color: color.key,
      surface,
      ratio: contrastRatio(parseColor(vars['--input']!), parseColor(vars[`--${surface}`]!)),
    }))
  }).reduce((worst, next) => next.ratio < worst.ratio ? next : worst)
}

describe('input border token contrast', () => {
  it('uses the shipped values', () => {
    expect(appToken(':root', 'input')).toBe('oklch(0.61 0.008 73.6)')
    expect(appToken('.dark', 'input')).toBe('oklch(1 0 0 / 38%)')
  })

  it.each([['light', ':root'], ['dark', '.dark']] as const)('meets 3:1 against every global %s surface', (_theme, scope) => {
    for (const name of SURFACES) {
      const surface = parseColor(appToken(scope, name))
      expect(contrastRatio(inputOn(scope, surface), surface), name).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
    }
  })

  it('covers all 20 folder colours', () => {
    expect(FOLDER_COLORS).toHaveLength(20)
  })

  it.each([['light', false], ['dark', true]] as const)('meets 3:1 against every folder-tinted %s surface', (_theme, dark) => {
    const worst = worstFolderPairing(dark)
    expect(worst.ratio, `${worst.color} on --${worst.surface}`).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
  })
})
