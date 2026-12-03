import { describe, expect, it } from 'vitest'
import { validateLearnSignInDestination } from './learn-sign-in-destination'

describe('Learn sign-in destination validation', () => {
  it.each([
    '/app/learn/void/thread_1?activity=older&repeat=a&repeat=b#history',
    '/app/learn/thread/thread_1?source=a%2Fb&label=100%25#caf%C3%A9',
    '/app/learn/void_1/sessions/session_1',
    '/app/folders/folder_1/learn/course_1/section_1',
    '/app/learn',
  ])('preserves %s', (destination) => {
    expect(validateLearnSignInDestination(destination)).toBe(destination)
  })

  it.each([
    undefined,
    null,
    ['/app/learn', '/app/learn/void/thread_1'],
    'https://budds.pages.dev/app/learn',
    '//example.com/app/learn',
    'javascript:alert(1)',
    'data:text/html,example',
    ' /app/learn',
    '/\\example.com/app/learn',
    '/app/learn/\\example.com',
    '/app/learn?value=\\example.com',
    '/app/learn/\nthread_1',
    '/app/learn?value=\u0000',
    '/app/learn%2fvoid/thread_1',
    '/app/learn/%252fthread_1',
    '/app/learn/%5c/thread_1',
    '/app/learn/%2e%2e/login',
    '/app/learn/../../login',
    '/app/learn//void/thread_1',
    '/app/learn?value=%0d%0a',
    '/app/learn?value=%25%35%43',
    '/app/learn#%C2%85',
    '/app/learn?value=%zz',
    '/app/learn?label=raw space',
    '/app/learning',
    '/app/folders/folder_1',
    '/login',
    '/api/app/learn',
  ])('rejects %j', (destination) => {
    expect(validateLearnSignInDestination(destination)).toBeUndefined()
  })

  it('validates the complete destination, including an inherited fragment', () => {
    const path = '/app/learn?activity=older'
    expect(validateLearnSignInDestination(path, '#history')).toBe(`${path}#history`)
    expect(validateLearnSignInDestination(`${path}#history`, '#other')).toBe(`${path}#history`)
    expect(validateLearnSignInDestination(path, '#%0A')).toBeUndefined()
    const maxLength = `${path}#${'x'.repeat(2048 - path.length - 1)}`
    expect(validateLearnSignInDestination(maxLength)).toBe(maxLength)
    expect(validateLearnSignInDestination(path, `#${'x'.repeat(2048)}`)).toBeUndefined()
  })
})
