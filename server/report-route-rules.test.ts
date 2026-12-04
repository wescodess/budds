import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NuxtPage } from 'nuxt/schema'

type Rules = Record<string, Record<string, unknown>>
type Config = { routeRules: Rules, app?: unknown, hooks: { 'pages:extend': (pages: NuxtPage[]) => void } }

const auth = (role: 'user' | 'guest') => ({ auth: process.env.NODE_ENV !== 'development' ? role : undefined })
const DEV_RULES: Rules = {
  '/': auth('user'),
  '/chat': auth('user'),
  '/app': auth('user'),
  '/app/**': auth('user'),
  '/login': auth('guest'),
  '/audio/**': { swr: 300 },
}
const REPORT = '/app/learn/internal/baseline-report'

async function load(reports: boolean): Promise<Config> {
  vi.resetModules()
  vi.stubGlobal('defineNuxtConfig', (config: unknown) => config)
  vi.doMock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
    const original = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
    return { ...original, LEARN_MEASUREMENT_CAPABILITIES: { ...original.LEARN_MEASUREMENT_CAPABILITIES, reports } }
  })
  return (await import('../nuxt.config')).default as unknown as Config
}

function matches(pattern: string, path: string) {
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3)
    return path === prefix || path.startsWith(`${prefix}/`)
  }
  return pattern === path
}
function rulesFor(rules: Rules, path: string) {
  return Object.entries(rules)
    .filter(([pattern]) => matches(pattern, path))
    .sort(([a], [b]) => a.length - b.length)
    .reduce<Record<string, unknown>>((merged, [, rule]) => ({ ...merged, ...rule }), {})
}
const pages = (): NuxtPage[] => [
  { name: 'app', path: '/app', file: '/repo/app/pages/app/index.vue' },
  { name: 'app-learn-internal-baseline-report', path: REPORT, file: '/repo/app/pages/app/learn/internal/baseline-report.vue' },
]

afterEach(() => {
  vi.doUnmock('../shared/learn-v2-measurement-storage-manifest')
  vi.unstubAllGlobals()
})

describe('Report routes while reports are off', () => {
  it('match dev exactly: the same route rules, no report page and no default title', async () => {
    const config = await load(false)
    expect(config.routeRules).toEqual(DEV_RULES)
    expect(config.app).toBeUndefined()
    const routed = pages()
    config.hooks['pages:extend'](routed)
    expect(routed.map(page => page.path)).toEqual(['/app'])
    expect(rulesFor(config.routeRules, REPORT)).toEqual(rulesFor(DEV_RULES, REPORT))
    expect(rulesFor(config.routeRules, '/app/learn/internal/does-not-exist')).toEqual(rulesFor(DEV_RULES, '/app/learn/internal/does-not-exist'))
  })
})

describe('Report routes while reports are on', () => {
  it('serves only the exact report URL client-only and leaves every other internal URL on dev routing', async () => {
    const config = await load(true)
    const routed = pages()
    config.hooks['pages:extend'](routed)
    expect(routed.map(page => page.path)).toEqual(['/app', REPORT])
    expect(rulesFor(config.routeRules, REPORT)).toEqual({ ...auth('user'), ssr: false })
    expect(rulesFor(config.routeRules, '/app/learn/internal/does-not-exist')).toEqual(rulesFor(DEV_RULES, '/app/learn/internal/does-not-exist'))
    expect(rulesFor(config.routeRules, `${REPORT}/extra`)).toEqual(rulesFor(DEV_RULES, `${REPORT}/extra`))
    const shell = readFileSync('app/spa-loading-template.html', 'utf8')
    expect(shell).toContain('Loading')
    expect(shell).not.toMatch(/baseline|report/i)
  })
})
