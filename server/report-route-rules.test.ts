import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

type Rules = Record<string, Record<string, unknown>>

async function routeRules(): Promise<Rules> {
  vi.stubGlobal('defineNuxtConfig', (config: unknown) => config)
  const config = (await import('../nuxt.config')).default as unknown as { routeRules: Rules }
  return config.routeRules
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

describe('Client-only internal report route', () => {
  it('serves the report path exactly like an unknown internal path: the same client-only rules and the same neutral shell', async () => {
    const rules = await routeRules()
    const report = rulesFor(rules, '/app/learn/internal/baseline-report')
    const unknown = rulesFor(rules, '/app/learn/internal/does-not-exist')
    expect(report).toEqual(unknown)
    expect(report.ssr).toBe(false)
    const shell = readFileSync('app/spa-loading-template.html', 'utf8')
    expect(shell).toContain('Loading')
    expect(shell).not.toMatch(/baseline|report/i)
  })
})
