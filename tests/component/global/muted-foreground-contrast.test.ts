import { describe, expect, it } from 'vitest'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { appToken, contrastRatio, parseColor } from '../../support/contrast'

function worstFolderPairing(dark: boolean, text: string, surfaces: string[]) {
  return FOLDER_COLORS.flatMap((color) => {
    const vars = folderThemeVars(color.hex, dark)
    return surfaces.map(surface => ({ color: color.key, surface, ratio: contrastRatio(parseColor(vars[text]!), parseColor(vars[surface]!)) }))
  }).reduce((worst, next) => next.ratio < worst.ratio ? next : worst)
}

describe('muted-foreground token contrast', () => {
  it('meets WCAG AA for small text on light cards and the light page', () => {
    const muted = parseColor(appToken(':root', 'muted-foreground'))
    for (const surface of ['card', 'popover', 'background']) {
      expect(contrastRatio(muted, parseColor(appToken(':root', surface))), surface).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('keeps the dark token unchanged', () => {
    expect(appToken('.dark', 'muted-foreground')).toBe('oklch(0.706 0.011 73.6)')
  })

  it.each([['light', false], ['dark', true]] as const)('meets AA for folder-tinted muted text on the %s page and cards', (_theme, dark) => {
    const worst = worstFolderPairing(dark, '--muted-foreground', ['--background', '--card', '--popover'])
    expect(worst.ratio, `${worst.color} on ${worst.surface}`).toBeGreaterThanOrEqual(4.5)
  })

  it.each([['light', false], ['dark', true]] as const)('meets AA for the rail count badge text on folder-tinted muted fills in %s', (_theme, dark) => {
    const worst = worstFolderPairing(dark, '--foreground', ['--muted'])
    expect(worst.ratio, `${worst.color} on ${worst.surface}`).toBeGreaterThanOrEqual(4.5)
  })
})
