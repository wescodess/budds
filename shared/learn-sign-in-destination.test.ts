import { describe, expect, it } from 'vitest'
import {
  buildStarterTrackCreatePath,
  isValidStarterTrackSlug,
  validateLearnSignInDestination,
  validateLearnStarterTrackSignInDestination,
  validateMcpOAuthAuthorizeSignInDestination,
} from './learn-sign-in-destination'

describe('Learn sign-in destination validation', () => {
  it.each([
    '/app/learn/void/thread_1?activity=older&repeat=a&repeat=b#history',
    '/app/learn/thread/thread_1?source=a%2Fb&label=100%25#caf%C3%A9',
    '/app/learn/void/%74hread_1?q=75%25&source=%252F#notes%20and%20examples',
    '/app/learn/void/thread_1?q=reading%25A1#history',
    '/app/learn/void/thread_1?label=discount%25AB#history',
    '/app/learn/void/thread_1?q=%250A#history',
    '/app/learn/thread/%74hread_1?q=%2520#history',
    '/app/learn/void/void_1?q=discount%25zz',
    '/app/learn/void_1',
    '/app/learn/void_1/calibration',
    '/app/learn/void_1/sessions/session_1',
  ])('preserves %s', (destination) => {
    expect(validateLearnSignInDestination(destination)).toBe(destination)
  })

  it.each([
    undefined,
    null,
    ['/app/learn/void_1', '/app/learn/void/thread_1'],
    'https://budds.pages.dev/app/learn',
    '//example.com/app/learn',
    'javascript:alert(1)',
    'data:text/html,example',
    ' /app/learn',
    '/\\example.com/app/learn',
    '/app/learn/void_1/\\example.com',
    '/app/learn/void_1?value=\\example.com',
    '/app/learn/\nthread_1',
    '/app/learn/void_1?value=\u0000',
    '/app/learn%2fvoid/thread_1',
    '/app/learn/void%2fthread_1',
    '/app/learn/thread%2Fthread_1',
    '/app/learn/void_1%2Fcalibration',
    '/app/learn/x%2fsessions%2fy',
    '/app/learn/void_1%2f',
    '/app/learn/%252fthread_1',
    '/app/learn/%5c/thread_1',
    '/app/learn/void/thread%5C1',
    '/app/learn/void/%2e%2e',
    '/app/learn/%74oday',
    '/app/learn/void/%25%32%66',
    '/app/learn/%2e%2e/login',
    '/app/learn/../../login',
    '/app/learn//void/thread_1',
    '/app/learn/void_1?value=%0d%0a',
    '/app/learn/void/thread_1?q=%0A#history',
    '/app/learn/void/thread_1?q=%25A1%25%30%41#history',
    '/app/learn/void/thread_1?q=%25A1%25%35%43#history',
    '/app/learn/void_1?value=%25%35%43',
    '/app/learn/void_1#%C2%85',
    '/app/learn/void_1?value=%25C2%2585',
    '/app/learn/void_1?value=%25%25%30%41',
    '/app/learn/void_1?value=%zz',
    '/app/learn/void_1?label=raw space',
    '/app/learn',
    '/app/learn/create',
    '/app/learn/review',
    '/app/learn/today',
    '/app/learn/thread',
    '/app/learn/void',
    '/app/learn/void/thread_1/extra',
    '/app/learn/void_1/sessions',
    '/app/learning',
    '/app/folders/folder_1',
    '/app/folders/folder_1/learn/course_1/section_1',
    '/login',
    '/api/app/learn',
  ])('rejects %j', (destination) => {
    expect(validateLearnSignInDestination(destination)).toBeUndefined()
  })

  it('validates the complete destination, including an inherited fragment', () => {
    const path = '/app/learn/void_1?activity=older'
    expect(validateLearnSignInDestination(path, '#history')).toBe(`${path}#history`)
    expect(validateLearnSignInDestination(`${path}#history`, '#other')).toBe(`${path}#history`)
    expect(validateLearnSignInDestination(path, '#%0A')).toBeUndefined()
    const maxLength = `${path}#${'x'.repeat(2048 - path.length - 1)}`
    expect(validateLearnSignInDestination(maxLength)).toBe(maxLength)
    expect(validateLearnSignInDestination(path, `#${'x'.repeat(2048)}`)).toBeUndefined()
  })
})

describe('MCP OAuth authorize sign-in destination validation', () => {
  const validAuthorizePath = '/api/mcp/oauth/authorize?client_id=m3cl_client_1234567890abcdef&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&response_type=code&scope=budds.learn.read&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&state=state_12345678&resource=https%3A%2F%2Fmcp.budds.app%2Fv1'

  it('preserves canonical /api/mcp/oauth/authorize query destinations', () => {
    expect(validateMcpOAuthAuthorizeSignInDestination(validAuthorizePath)).toBe(validAuthorizePath)
  })

  it.each([
    undefined,
    null,
    '/api/mcp/oauth/authorize',
    '/api/mcp/oauth/authorize?',
    `${validAuthorizePath}#frag`,
    `${validAuthorizePath}&extra=1`,
    `${validAuthorizePath}&state=duplicate`,
    validAuthorizePath.replace('response_type=code', 'response_type=token'),
    validAuthorizePath.replace('code_challenge_method=S256', 'code_challenge_method=plain'),
    validAuthorizePath.replace('&state=state_12345678', ''),
    '/api/mcp/oauth/token?client_id=m3cl_1',
    '/api/app/learn',
    '//example.com/api/mcp/oauth/authorize?client_id=1',
    '/api/mcp/oauth/authorize?client_id=1&redirect_uri=https%3A%2F%2Fclaude.ai%0A',
    `/api/mcp/oauth/authorize?${'a=1&'.repeat(600)}`,
  ])('rejects invalid or non-authorize destination %j', (candidate) => {
    expect(validateMcpOAuthAuthorizeSignInDestination(candidate)).toBeUndefined()
  })
})

describe('Starter track sign-in destination validation', () => {
  it.each([
    'cs-foundations',
    'python-programming',
    'sql-data-modeling',
    'web-engineering',
    'principles-of-economics',
    'introductory-statistics',
    'linear-algebra',
    'technical-writing',
    'critical-thinking-logic',
    'distributed-systems-design',
  ])('validates and preserves starter track slug %s', (slug) => {
    expect(isValidStarterTrackSlug(slug)).toBe(true)
    const path = buildStarterTrackCreatePath(slug)
    expect(path).toBe(`/app/learn/create?track=${slug}`)
    expect(validateLearnStarterTrackSignInDestination(path)).toBe(path)
  })

  it.each([
    undefined,
    null,
    '',
    'a',
    'Linear-Algebra',
    '-leading-dash',
    'trailing-dash-',
    'double--dash',
    'has_underscore',
    'has/slash',
    'a'.repeat(65),
    'linear-algebra?extra=1',
  ])('rejects malformed starter track slug %j', (slug) => {
    expect(isValidStarterTrackSlug(slug)).toBe(false)
    if (typeof slug === 'string') {
      expect(buildStarterTrackCreatePath(slug)).toBeUndefined()
    }
  })

  it.each([
    undefined,
    null,
    '/app/learn/create',
    '/app/learn/create?',
    '/app/learn/create?track=',
    '/app/learn/create?topic=Linear+Algebra',
    '/app/learn/create?track=linear-algebra&topic=Linear',
    '/app/learn/create?track=linear-algebra&track=python-programming',
    '/app/learn/create?track=linear-algebra#frag',
    '/app/learn/create?track=Linear-Algebra',
    '/app/learn/create?track=linear%2Dalgebra',
    '/app/learn/create?track=linear-algebra%0A',
    '/app/learn/create%2f?track=linear-algebra',
    '//evil.example/app/learn/create?track=linear-algebra',
    'https://evil.example/app/learn/create?track=linear-algebra',
    '/app/learn/void_1?track=linear-algebra',
    `/app/learn/create?track=${'a'.repeat(65)}`,
  ])('rejects unsafe or non-canonical starter track redirect %j', (candidate) => {
    expect(validateLearnStarterTrackSignInDestination(candidate)).toBeUndefined()
  })
})
