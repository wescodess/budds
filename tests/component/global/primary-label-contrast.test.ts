import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FOLDER_COLORS } from '~~/convex/folderPalette'
import { folderThemeVars } from '~/utils/folder-theme'
import { buttonVariants } from '~/components/ui/button'
import { appToken, composite, contrastRatio, parseColor, type Rgb } from '../../support/contrast'

const TEXT_MINIMUM = 4.5
const HOVER_ALPHA = 0.9
const MAX_FILL_SHIFT = 20
const SURFACES = ['background', 'card', 'popover', 'secondary', 'muted', 'sidebar'] as const
const THEMES = [['light', false], ['dark', true]] as const
const TINTED = FOLDER_COLORS.flatMap(color => THEMES.map(([theme, dark]) => ({ key: color.key, hex: color.hex, theme, dark })))

function labelStates(fill: Rgb, label: Rgb, surfaces: Record<string, Rgb>) {
  return [
    { state: 'enabled', ratio: contrastRatio(label, fill) },
    ...Object.entries(surfaces).flatMap(([name, surface]) => {
      const hoverFill = composite(fill, HOVER_ALPHA, surface)
      return [
        { state: `hover:bg-primary/90 on --${name}`, ratio: contrastRatio(label, hoverFill) },
        { state: `hover:opacity-90 on --${name}`, ratio: contrastRatio(composite(label, HOVER_ALPHA, surface), hoverFill) },
      ]
    }),
  ]
}

const worst = (states: { state: string, ratio: number }[]) => states.reduce((a, b) => b.ratio < a.ratio ? b : a)

function folderSurfaces(vars: Record<string, string>) {
  return Object.fromEntries(SURFACES.map(name => [name, parseColor(vars[`--${name}`]!)]))
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? sourceFiles(join(dir, entry.name)) : /\.(vue|ts)$/.test(entry.name) ? [join(dir, entry.name)] : [])
}

describe('primary label contrast', () => {
  it('covers all 20 folder colours', () => {
    expect(FOLDER_COLORS).toHaveLength(20)
  })

  it.each(TINTED)('keeps the $key label at AA when enabled and hovered in $theme', ({ hex, dark }) => {
    const vars = folderThemeVars(hex, dark)
    const states = labelStates(parseColor(vars['--primary']!), parseColor(vars['--primary-foreground']!), folderSurfaces(vars))
    const low = worst(states)
    expect(low.ratio, low.state).toBeGreaterThanOrEqual(TEXT_MINIMUM)
    expect(vars['--sidebar-primary']).toBe(vars['--primary'])
    expect(vars['--sidebar-primary-foreground']).toBe(vars['--primary-foreground'])
  })

  it.each(TINTED)('keeps the $key fill within a small shift of its folder colour in $theme', ({ hex, dark }) => {
    const fill = parseColor(folderThemeVars(hex, dark)['--primary']!)
    const shift = Math.max(...parseColor(hex).map((channel, index) => Math.abs(channel - fill[index]!) * 255))
    expect(shift).toBeLessThanOrEqual(MAX_FILL_SHIFT)
  })

  it('puts a dark label on the Lagoon fill that measured 2.77:1 with white', () => {
    for (const [, dark] of THEMES) {
      const vars = folderThemeVars('#0ea5e9', dark)
      expect(vars['--primary']).toBe('#0ea5e9')
      expect(contrastRatio(parseColor(vars['--primary-foreground']!), parseColor('#0ea5e9'))).toBeGreaterThanOrEqual(7)
    }
  })

  it.each([['light', ':root'], ['dark', '.dark']] as const)('keeps the global amber label at AA when enabled and hovered in %s', (_theme, scope) => {
    const surfaces = Object.fromEntries(['background', 'card', 'popover', 'secondary', 'muted'].map(name => [name, parseColor(appToken(scope, name))]))
    const low = worst(labelStates(parseColor(appToken(scope, 'primary')), parseColor(appToken(scope, 'primary-foreground')), surfaces))
    expect(low.ratio, low.state).toBeGreaterThanOrEqual(TEXT_MINIMUM)
  })

  it('models every hover used on primary-foreground labels', () => {
    expect(buttonVariants({ variant: 'default' })).toContain('hover:bg-primary/90')
    const hovers = sourceFiles(resolve(process.cwd(), 'app')).flatMap(file =>
      [...readFileSync(file, 'utf8').matchAll(/["'`][^"'`]*text-primary-foreground[^"'`]*["'`]/g)]
        .flatMap(match => [...match[0].matchAll(/hover:(bg-primary\/\d+|opacity-\d+)/g)].map(hover => hover[1])))
    expect(new Set(hovers)).toEqual(new Set(['bg-primary/90', 'opacity-90']))
  })
})
