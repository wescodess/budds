import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { appToken, composite, contrastRatio, parseColor, type Rgb } from '../../support/contrast'

const NON_TEXT_MINIMUM = 3
const TEXT_MINIMUM = 4.5
const SURFACES = ['background', 'card', 'popover', 'muted', 'secondary', 'sidebar'] as const
const FIELD_SURFACES = ['background', 'card', 'popover'] as const
const DARK_FILL_PERCENTS = [8, 12]
const NON_FIELD_FILLS: Record<string, string[]> = {
  'components/ui/switch/Switch.vue': ['data-[state=unchecked]:bg-input', 'dark:data-[state=unchecked]:bg-input/32'],
  'components/ui/button-group/ButtonGroupSeparator.vue': ['bg-input'],
}

function layered(value: string) {
  const translucent = value.match(/^(rgb|oklch)\((.+?)\s*\/\s*([\d.]+)(%?)\)$/)
  if (!translucent) return { color: parseColor(value), alpha: 1 }
  const alpha = Number(translucent[3]) / (translucent[4] ? 100 : 1)
  return { color: parseColor(`${translucent[1]}(${translucent[2]})`), alpha }
}

function over(value: string, surface: Rgb, opacity = 1) {
  const { color, alpha } = layered(value)
  return composite(color, alpha * opacity, surface)
}

function folderPairings(dark: boolean, surfaces: readonly string[], ratio: (vars: Record<string, string>, surface: Rgb) => number) {
  return FOLDER_COLORS.flatMap((color) => {
    const vars = folderThemeVars(color.hex, dark)
    return surfaces.map(surface => ({ color: color.key, surface, ratio: ratio(vars, parseColor(vars[`--${surface}`]!)) }))
  }).reduce((worst, next) => next.ratio < worst.ratio ? next : worst)
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : /\.(vue|ts)$/.test(entry.name) ? [join(dir, entry.name)] : [])
}

function darkFieldFillPercent(token: string) {
  const variants = token.split(':')
  const utility = variants.pop()!.match(/^bg-input\/(8|12)$/)
  return utility && variants.includes('dark') ? Number(utility[1]) : null
}

function inputFillTokens() {
  const appDir = resolve(process.cwd(), 'app')
  return sourceFiles(appDir).flatMap(file => [...readFileSync(file, 'utf8').matchAll(/[^\s"'`]*bg-input[^\s"'`]*/g)]
    .map(match => ({ file: relative(appDir, file), token: match[0] })))
}

describe('input border token contrast', () => {
  it('uses the shipped values', () => {
    expect(appToken(':root', 'input')).toBe('oklch(0.61 0.008 73.6)')
    expect(appToken('.dark', 'input')).toBe('oklch(1 0 0 / 38%)')
  })

  it.each([['light', ':root'], ['dark', '.dark']] as const)('meets 3:1 against every global %s surface', (_theme, scope) => {
    for (const name of SURFACES) {
      const surface = parseColor(appToken(scope, name))
      expect(contrastRatio(over(appToken(scope, 'input'), surface), surface), name).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
    }
  })

  it('covers all 20 folder colours', () => {
    expect(FOLDER_COLORS).toHaveLength(20)
  })

  it.each([['light', false], ['dark', true]] as const)('meets 3:1 against every folder-tinted %s surface', (_theme, dark) => {
    const worst = folderPairings(dark, SURFACES, (vars, surface) => contrastRatio(over(vars['--input']!, surface), surface))
    expect(worst.ratio, `${worst.color} on --${worst.surface}`).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
  })

  it('accepts only dark-only fills at the checked opacities', () => {
    for (const token of ['dark:bg-input/8', 'dark:hover:bg-input/12', 'hover:dark:bg-input/12', 'dark:data-[state=open]:bg-input/8']) {
      expect(darkFieldFillPercent(token), token).not.toBeNull()
    }
    for (const token of ['dark:bg-input/12.5', 'dark:bg-input/[0.3]', 'dark:bg-input', 'bg-input/8', 'hover:bg-input/12', 'dark:bg-input/30', 'dark:bg-input/8/50']) {
      expect(darkFieldFillPercent(token), token).toBeNull()
    }
  })

  it('limits every bg-input fill in app/ to dark field fills at the checked opacities', () => {
    const tokens = inputFillTokens()
    const nonField = tokens.filter(({ file, token }) => NON_FIELD_FILLS[file]?.includes(token))
    expect(nonField.map(({ file, token }) => `${file} ${token}`).sort()).toEqual(
      Object.entries(NON_FIELD_FILLS).flatMap(([file, list]) => list.map(token => `${file} ${token}`)).sort())
    const fields = tokens.filter(entry => !nonField.includes(entry))
    expect(fields.filter(({ token }) => darkFieldFillPercent(token) === null)).toEqual([])
    expect([...new Set(fields.map(({ token }) => darkFieldFillPercent(token)))].sort((a, b) => a! - b!)).toEqual(DARK_FILL_PERCENTS)
  })

  it.each(DARK_FILL_PERCENTS)('keeps placeholder text at AA on global dark fields at fill opacity /%i', (percent) => {
    for (const name of [...FIELD_SURFACES, 'muted']) {
      const fill = over(appToken('.dark', 'input'), parseColor(appToken('.dark', name)), percent / 100)
      expect(contrastRatio(parseColor(appToken('.dark', 'muted-foreground')), fill), name).toBeGreaterThanOrEqual(TEXT_MINIMUM)
    }
  })

  it.each(DARK_FILL_PERCENTS)('keeps placeholder text at AA on folder-tinted dark fields at fill opacity /%i', (percent) => {
    const worst = folderPairings(true, FIELD_SURFACES, (vars, surface) =>
      contrastRatio(parseColor(vars['--muted-foreground']!), over(vars['--input']!, surface, percent / 100)))
    expect(worst.ratio, `${worst.color} on --${worst.surface}`).toBeGreaterThanOrEqual(TEXT_MINIMUM)
  })
})
