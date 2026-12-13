import { describe, expect, test, vi } from 'vitest'

type ExportableRegistration = {
  exportArgs: () => string
  exportReturns: () => string
}

const APPLICATION_REGISTRATIONS = [
  {
    name: 'openIndependentApplication',
    expectedFields: ['version', 'idempotencyKey', 'studySessionId', 'expectedSessionRevision', 'expectedContentRevision', 'teachingEpisodeId', 'candidateCaseRef', 'flow'],
  },
  {
    name: 'deliverOpportunityAssistance',
    expectedFields: ['version', 'idempotencyKey', 'studySessionId', 'expectedSessionRevision', 'assessmentOpportunityId', 'supportKind', 'caseRef', 'flow'],
  },
  {
    name: 'getIndependentApplicationPrompt',
    expectedFields: ['studySessionId', 'assessmentOpportunityId', 'flow'],
  },
  {
    name: 'terminalizeOpportunityAuthority',
    expectedFields: ['assessmentOpportunityId', 'expectedRevision', 'disposition', 'reasonCode', 'idempotencyKey', 'flow'],
  },
] as const

function assertConcreteObjectValidators(masteryModule: Record<string, unknown>, orderLabel: string) {
  for (const { name, expectedFields } of APPLICATION_REGISTRATIONS) {
    const registration = masteryModule[name] as ExportableRegistration | undefined
    expect(registration, `${orderLabel}: missing ${name}`).toBeDefined()
    expect(typeof registration?.exportArgs, `${orderLabel}: ${name}.exportArgs`).toBe('function')
    const exportedArgs = JSON.parse(registration!.exportArgs()) as {
      type?: string
      value?: Record<string, unknown>
    }
    expect(exportedArgs.type, `${orderLabel}: ${name} args must be concrete object, never 'any'`).toBe('object')
    expect(exportedArgs.value, `${orderLabel}: ${name} args fields`).toBeDefined()
    for (const field of expectedFields) {
      expect(Object.prototype.hasOwnProperty.call(exportedArgs.value, field), `${orderLabel}: ${name} missing arg '${field}'`).toBe(true)
    }
    const exportedReturns = JSON.parse(registration!.exportReturns()) as { type?: string }
    expect(exportedReturns.type, `${orderLabel}: ${name} returns must be concrete, never 'any'`).not.toBe('any')
  }
}

describe('application registration validators import-order independence (Fix #4)', () => {
  test('loading learnV2ApplicationAuthority before learnV2Mastery preserves concrete object validators', async () => {
    vi.resetModules()
    const authority = await import('./learnV2ApplicationAuthority')
    const mastery = await import('../learnV2Mastery')
    expect(authority.openIndependentApplicationArgs).toBeDefined()
    assertConcreteObjectValidators(mastery as unknown as Record<string, unknown>, 'authority-first')
  })

  test('loading learnV2Mastery before learnV2ApplicationAuthority preserves concrete object validators', async () => {
    vi.resetModules()
    const mastery = await import('../learnV2Mastery')
    const authority = await import('./learnV2ApplicationAuthority')
    expect(authority.deliverOpportunityAssistanceArgs).toBeDefined()
    assertConcreteObjectValidators(mastery as unknown as Record<string, unknown>, 'mastery-first')
  })
})
