import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appToken, composite, contrastRatio, parseColor } from '../../support/contrast'

const NON_TEXT_MINIMUM = 3
const SURFACES = ['background', 'card', 'popover', 'muted', 'secondary'] as const
const css = readFileSync(resolve(process.cwd(), 'app/assets/css/tailwind.css'), 'utf8')

function declaringSelectors(name: string) {
  return [...css.matchAll(/\n([^\n{}]+)\{([^}]*)\}/g)]
    .filter(([, , body]) => new RegExp(`--${name}:`).test(body!))
    .map(([, selector]) => selector!.trim())
}

function lightFocusRing() {
  const block = css.slice(css.indexOf('\n:root {'), css.indexOf('\n}', css.indexOf('\n:root {')))
  return [...block.matchAll(/--learn-focus-ring: (oklch\([^)]*\));/g)].at(-1)?.[1]
}

describe('Learn focus ring contrast', () => {
  it('declares the token only in the light and dark theme blocks', () => {
    expect(declaringSelectors('learn-focus-ring')).toEqual([':root', '.dark'])
    expect(css).toMatch(/\n\.dark \{[^}]*--learn-focus-ring: var\(--ring\);/)
  })

  it('uses a darker amber than the shared light ring', () => {
    expect(lightFocusRing()).toBe('oklch(0.555 0.163 48.998)')
  })

  it('meets 3:1 against every light surface, including the half-card evidence disclosure', () => {
    const ring = parseColor(lightFocusRing()!)
    for (const name of SURFACES) {
      expect(contrastRatio(ring, parseColor(appToken(':root', name))), name).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
    }
    const halfCard = composite(parseColor(appToken(':root', 'card')), 0.5, parseColor(appToken(':root', 'background')))
    expect(contrastRatio(ring, halfCard)).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
  })

  it('meets 3:1 against every dark surface, including the half-card evidence disclosure', () => {
    const ring = parseColor(appToken('.dark', 'ring'))
    for (const name of SURFACES) {
      expect(contrastRatio(ring, parseColor(appToken('.dark', name))), name).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
    }
    const halfCard = composite(parseColor(appToken('.dark', 'card')), 0.5, parseColor(appToken('.dark', 'background')))
    expect(contrastRatio(ring, halfCard)).toBeGreaterThanOrEqual(NON_TEXT_MINIMUM)
  })

  it('replaces a light ring that fell below 3:1', () => {
    expect(contrastRatio(parseColor(appToken(':root', 'ring')), parseColor(appToken(':root', 'background')))).toBeLessThan(NON_TEXT_MINIMUM)
  })
})
