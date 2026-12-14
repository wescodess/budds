import { describe, expect, test } from 'vitest'
import {
  buildTranscriptFilenameBase,
  buildVerifiedAcademicTranscript,
  escapeTranscriptHtml,
  LEARN_M2_TRANSCRIPT_VERSION,
} from './learn-m2-transcript-export'

describe('shared/learn-m2-transcript-export', () => {
  test('reproduces exact server-verified Independent and Retained proof ISO dates and summary counts', () => {
    const generatedAtUtcMs = Date.UTC(2026, 11, 14, 15, 30, 0)
    const indepAt = Date.UTC(2026, 10, 1, 10, 15, 30)
    const retainedAt = Date.UTC(2026, 11, 5, 18, 45, 0)
    const indepOnlyAt = Date.UTC(2026, 11, 10, 8, 0, 0)

    const result = buildVerifiedAcademicTranscript({
      generatedAtUtcMs,
      subjects: [
        {
          learningVoidId: 'void_linear_algebra',
          subjectTitle: 'Linear Algebra',
          subjectStatus: 'active',
          capabilities: [
            {
              conceptKey: 'eigenvalues-decomposition',
              conceptTitle: 'Eigenvalues & Diagonalization',
              capabilityKey: 'compute-and-interpret-eigenpairs',
              capabilityTitle: 'Compute eigenpairs and verify diagonalizability',
              objectiveTitle: 'Diagonalize symmetric matrices',
              proofTier: 'retained',
              verificationSource: 'mastery_ladder_v2',
              independentVerifiedAtUtcMs: indepAt,
              retainedVerifiedAtUtcMs: retainedAt,
              independentPassCount: 3,
              retainedPassCount: 3,
            },
            {
              conceptKey: 'vector-spaces',
              conceptTitle: 'Vector Spaces & Basis',
              capabilityKey: 'prove-linear-independence',
              capabilityTitle: 'Determine linear independence and basis dimension',
              objectiveTitle: 'Verify basis properties',
              proofTier: 'independent',
              verificationSource: 'mastery_ladder_v2',
              independentVerifiedAtUtcMs: indepOnlyAt,
              retainedVerifiedAtUtcMs: null,
              independentPassCount: 3,
              retainedPassCount: 0,
            },
          ],
        },
      ],
    })

    expect(result.transcript.transcriptVersion).toBe(LEARN_M2_TRANSCRIPT_VERSION)
    expect(result.transcript.generatedAt).toBe('2026-12-14T15:30:00.000Z')
    expect(result.transcript.summary).toEqual({
      totalSubjects: 1,
      totalVerifiedCapabilities: 2,
      independentCount: 1,
      retainedCount: 1,
    })

    const caps = result.transcript.subjects[0]!.capabilities
    expect(caps[0]).toMatchObject({
      conceptKey: 'eigenvalues-decomposition',
      proofTier: 'retained',
      independentVerifiedAt: '2026-11-01T10:15:30.000Z',
      independentVerifiedDate: '2026-11-01',
      retainedVerifiedAt: '2026-12-05T18:45:00.000Z',
      retainedVerifiedDate: '2026-12-05',
      independentPassCount: 3,
      retainedPassCount: 3,
    })
    expect(caps[1]).toMatchObject({
      conceptKey: 'vector-spaces',
      proofTier: 'independent',
      independentVerifiedAt: '2026-12-10T08:00:00.000Z',
      independentVerifiedDate: '2026-12-10',
      retainedVerifiedAt: null,
      retainedVerifiedDate: null,
    })

    expect(result.markdown).toContain('2026-11-01T10:15:30.000Z')
    expect(result.markdown).toContain('2026-12-05T18:45:00.000Z')
    expect(result.markdown).toContain('2026-12-10T08:00:00.000Z')
    expect(result.markdown).toContain('| `eigenvalues-decomposition` |')
    expect(result.printableHtml).toContain('2026-11-01T10:15:30.000Z')
    expect(result.printableHtml).toContain('2026-12-05T18:45:00.000Z')
    expect(result.printableHtml).toContain('<!DOCTYPE html>')
  })

  test('strictly escapes XSS and raw HTML payloads across printableHtml and markdown', () => {
    const xssPayload = '<script>alert("xss")</script><img src=x onerror=\'boom()\' /> & `inline`'
    const result = buildVerifiedAcademicTranscript({
      generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0),
      subjects: [
        {
          learningVoidId: 'void_xss',
          subjectTitle: `Security ${xssPayload}`,
          subjectStatus: 'active',
          capabilities: [
            {
              conceptKey: 'xss-defense',
              conceptTitle: `Defend against ${xssPayload}`,
              capabilityKey: 'escape-html',
              capabilityTitle: `Escape | pipes & ${xssPayload}`,
              objectiveTitle: null,
              proofTier: 'independent',
              verificationSource: 'mastery_ladder_v2',
              independentVerifiedAtUtcMs: Date.UTC(2026, 11, 12, 9, 0, 0),
              retainedVerifiedAtUtcMs: null,
              independentPassCount: 3,
              retainedPassCount: 0,
            },
          ],
        },
      ],
    })

    expect(escapeTranscriptHtml(xssPayload)).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&lt;img src=x onerror=&#39;boom()&#39; /&gt; &amp; &#96;inline&#96;',
    )
    expect(result.printableHtml).not.toContain('<script>')
    expect(result.printableHtml).not.toContain('<img ')
    expect(result.printableHtml).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;')
    expect(result.markdown).not.toContain('<script>')
    expect(result.markdown).toContain('&lt;script&gt;')
    expect(result.markdown).toContain('\\| pipes')
  })

  test('handles empty transcript cleanly without failing or fabricating records', () => {
    const result = buildVerifiedAcademicTranscript({
      generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0),
      subjects: [
        {
          learningVoidId: 'void_empty',
          subjectTitle: 'Unverified Subject',
          subjectStatus: 'active',
          capabilities: [],
        },
      ],
    })

    expect(result.transcript.subjects).toEqual([])
    expect(result.transcript.summary).toEqual({
      totalSubjects: 0,
      totalVerifiedCapabilities: 0,
      independentCount: 0,
      retainedCount: 0,
    })
    expect(result.markdown).toContain('No server-verified Independent or Retained capabilities')
    expect(result.printableHtml).toContain('No server-verified Independent or Retained capabilities')
    expect(result.filenameBase).toBe('budds-verified-transcript')
  })

  test('rejects invalid proof tier invariants (independent missing date or retained missing date)', () => {
    expect(() =>
      buildVerifiedAcademicTranscript({
        generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0),
        subjects: [
          {
            learningVoidId: 'void_bad',
            subjectTitle: 'Bad Proof',
            subjectStatus: 'active',
            capabilities: [
              {
                conceptKey: 'c1',
                conceptTitle: 'C1',
                capabilityKey: 'cap1',
                capabilityTitle: 'Cap 1',
                proofTier: 'independent',
                verificationSource: 'mastery_ladder_v2',
                independentVerifiedAtUtcMs: null,
                retainedVerifiedAtUtcMs: null,
                independentPassCount: 0,
                retainedPassCount: 0,
              },
            ],
          },
        ],
      }),
    ).toThrow(/Independent proof tier requires/u)

    expect(() =>
      buildVerifiedAcademicTranscript({
        generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0),
        subjects: [
          {
            learningVoidId: 'void_bad2',
            subjectTitle: 'Bad Retained',
            subjectStatus: 'active',
            capabilities: [
              {
                conceptKey: 'c2',
                conceptTitle: 'C2',
                capabilityKey: 'cap2',
                capabilityTitle: 'Cap 2',
                proofTier: 'retained',
                verificationSource: 'mastery_ladder_v2',
                independentVerifiedAtUtcMs: Date.UTC(2026, 10, 1, 0, 0, 0),
                retainedVerifiedAtUtcMs: null,
                independentPassCount: 3,
                retainedPassCount: 0,
              },
            ],
          },
        ],
      }),
    ).toThrow(/Retained proof tier requires/u)

    expect(buildTranscriptFilenameBase('Macroeconomics 101!')).toBe(
      'budds-verified-transcript-macroeconomics-101',
    )
  })
})
