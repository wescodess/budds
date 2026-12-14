import { describe, expect, test } from 'vitest'
import {
  buildStudyScheduleIcs,
  buildStudyScheduleIcsFilename,
  buildStudySessionIcsUid,
  escapeIcsText,
  foldIcsContentLine,
  formatIcsUtcDateTime,
  LEARN_M2_ICS_MAX_OCTETS_PER_LINE,
  LEARN_M2_ICS_MAX_SESSIONS,
  LEARN_M2_ICS_PRODID,
} from './learn-m2-ics-export'

const encoder = new TextEncoder()

function unfoldIcs(ics: string): string[] {
  // RFC 5545 Section 3.1: CRLF followed by a single linear whitespace char is unfolded.
  return ics.replace(/\r\n[ \t]/gu, '').split('\r\n').filter(Boolean)
}

describe('shared/learn-m2-ics-export', () => {
  test('emits valid RFC 5545 CRLF-only calendar for 0 sessions', () => {
    const ics = buildStudyScheduleIcs([], {
      generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0),
    })

    expect(ics.endsWith('\r\n')).toBe(true)
    // Every LF must be immediately preceded by CR; zero bare LF or bare CR.
    expect(ics.replace(/\r\n/gu, '')).not.toMatch(/[\r\n]/u)

    const lines = unfoldIcs(ics)
    expect(lines).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      `PRODID:${LEARN_M2_ICS_PRODID}`,
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'X-WR-CALNAME:Budds Study Schedule',
      'END:VCALENDAR',
    ])
  })

  test('formats single session with stable UID, UTC timestamps, and allowlisted metadata', () => {
    const start = Date.UTC(2026, 11, 15, 14, 30, 0)
    const end = Date.UTC(2026, 11, 15, 15, 0, 0)
    const stamp = Date.UTC(2026, 11, 14, 9, 5, 6)

    const ics = buildStudyScheduleIcs(
      [
        {
          id: 'sess_abc123',
          subjectTitle: 'Linear Algebra',
          scheduledStartAt: start,
          scheduledEndAt: end,
          purposeLabel: 'Independent application',
        },
      ],
      { generatedAtUtcMs: stamp, calendarName: 'Linear Algebra Plan' },
    )

    const unfolded = unfoldIcs(ics)
    expect(unfolded).toContain('UID:budds-session-sess_abc123@budds.app')
    expect(unfolded).toContain('DTSTAMP:20261214T090506Z')
    expect(unfolded).toContain('DTSTART:20261215T143000Z')
    expect(unfolded).toContain('DTEND:20261215T150000Z')
    expect(unfolded).toContain('SUMMARY:Linear Algebra — Independent application')
    expect(unfolded).toContain(
      'DESCRIPTION:Subject: Linear Algebra\\nPurpose: Independent application\\nDuration: 30 min',
    )
    expect(buildStudySessionIcsUid('sess_abc123')).toBe('budds-session-sess_abc123@budds.app')
    expect(formatIcsUtcDateTime(start)).toBe('20261215T143000Z')
  })

  test('escapes backslashes, semicolons, commas, and newlines without allowing CRLF injection', () => {
    const raw = 'Math\\Stats; Part 1, Basics\r\nBEGIN:VALARM\nTRIGGER:-PT1M'
    const escaped = escapeIcsText(raw)
    expect(escaped).toBe('Math\\\\Stats\\; Part 1\\, Basics\\nBEGIN:VALARM\\nTRIGGER:-PT1M')

    const ics = buildStudyScheduleIcs(
      [
        {
          id: 'sess_escape_1',
          subjectTitle: raw,
          scheduledStartAt: Date.UTC(2026, 11, 16, 10, 0, 0),
          scheduledEndAt: Date.UTC(2026, 11, 16, 10, 45, 0),
          purposeLabel: 'Study session',
        },
      ],
      { generatedAtUtcMs: Date.UTC(2026, 11, 14, 12, 0, 0) },
    )

    const unfolded = unfoldIcs(ics)
    // Injected BEGIN:VALARM must NEVER appear as a standalone ICS line.
    expect(unfolded.filter(line => line.startsWith('BEGIN:'))).toEqual(['BEGIN:VCALENDAR', 'BEGIN:VEVENT'])
    expect(unfolded.some(line => line.startsWith('TRIGGER:'))).toBe(false)
    expect(unfolded.find(line => line.startsWith('SUMMARY:'))).toContain('Math\\\\Stats\\; Part 1\\, Basics')
  })

  test('folds lines at <= 75 UTF-8 octets without splitting multibyte UTF-8 characters or emoji', () => {
    const longMultibyteTitle = `📚 日本語の線形代数と統計学の応用演習 — Café résumé 🚀 ${'αβγδ'.repeat(12)}`
    const line = `SUMMARY:${escapeIcsText(longMultibyteTitle)}`
    const folded = foldIcsContentLine(line)

    const physicalLines = folded.split('\r\n')
    expect(physicalLines.length).toBeGreaterThan(2)

    for (let i = 0; i < physicalLines.length; i++) {
      const physical = physicalLines[i]!
      const byteLength = encoder.encode(physical).byteLength
      expect(byteLength).toBeLessThanOrEqual(LEARN_M2_ICS_MAX_OCTETS_PER_LINE)
      if (i > 0) {
        expect(physical.startsWith(' ')).toBe(true)
      }
      // Verify valid UTF-16/UTF-8 round-trip with zero replacement characters (no split surrogates).
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(encoder.encode(physical))
      expect(decoded).toBe(physical)
      expect(decoded).not.toContain('\uFFFD')
    }

    // Unfolding must recover the exact original line byte-for-byte.
    expect(folded.replace(/\r\n /gu, '')).toBe(line)
  })

  test('sorts many sessions deterministically and enforces every physical line <= 75 UTF-8 octets', () => {
    const events = [
      {
        id: 'sess_b',
        subjectTitle: 'Macroeconomics & Monetary Policy: Supply, Demand; Equilibrium',
        scheduledStartAt: Date.UTC(2026, 11, 17, 16, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 17, 16, 45, 0),
        purposeLabel: 'Review session' as const,
      },
      {
        id: 'sess_a',
        subjectTitle: 'SQL Query Optimization & Indexing Strategies — Deep Practice 🧠',
        scheduledStartAt: Date.UTC(2026, 11, 15, 8, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 15, 8, 30, 0),
        purposeLabel: 'Retained transfer check' as const,
      },
      {
        id: 'sess_c',
        subjectTitle: 'Probability Theory',
        scheduledStartAt: Date.UTC(2026, 11, 15, 8, 0, 0),
        scheduledEndAt: Date.UTC(2026, 11, 15, 8, 25, 0),
        purposeLabel: 'Calibration check' as const,
      },
    ]

    const ics1 = buildStudyScheduleIcs(events, { generatedAtUtcMs: Date.UTC(2026, 11, 14, 0, 0, 0) })
    const ics2 = buildStudyScheduleIcs([...events].reverse(), { generatedAtUtcMs: Date.UTC(2026, 11, 14, 0, 0, 0) })
    expect(ics1).toBe(ics2)

    const physicalLines = ics1.split('\r\n')
    for (const physical of physicalLines) {
      expect(encoder.encode(physical).byteLength).toBeLessThanOrEqual(LEARN_M2_ICS_MAX_OCTETS_PER_LINE)
    }

    const uids = unfoldIcs(ics1).filter(line => line.startsWith('UID:'))
    expect(uids).toEqual([
      'UID:budds-session-sess_c@budds.app',
      'UID:budds-session-sess_a@budds.app',
      'UID:budds-session-sess_b@budds.app',
    ])
  })

  test('rejects unknown extra fields (strict allowlist), invalid timestamps, and > 200 sessions', () => {
    expect(() =>
      buildStudyScheduleIcs([
        {
          id: 'sess_leak',
          subjectTitle: 'Physics',
          scheduledStartAt: Date.UTC(2026, 11, 15, 8, 0, 0),
          scheduledEndAt: Date.UTC(2026, 11, 15, 8, 30, 0),
          // @ts-expect-error verifying strict allowlist rejects private payload fields at runtime
          privateExcerpt: 'SECRET_SOURCE_EXCERPT',
        },
      ]),
    ).toThrow()

    expect(() =>
      buildStudyScheduleIcs([
        {
          id: 'sess_bad_range',
          subjectTitle: 'Physics',
          scheduledStartAt: Date.UTC(2026, 11, 15, 9, 0, 0),
          scheduledEndAt: Date.UTC(2026, 11, 15, 9, 0, 0),
        },
      ]),
    ).toThrow()

    const tooMany = Array.from({ length: LEARN_M2_ICS_MAX_SESSIONS + 1 }, (_, index) => ({
      id: `sess_${index}`,
      subjectTitle: 'Math',
      scheduledStartAt: Date.UTC(2026, 11, 15, 8, 0, 0) + index * 3_600_000,
      scheduledEndAt: Date.UTC(2026, 11, 15, 8, 30, 0) + index * 3_600_000,
    }))
    expect(() => buildStudyScheduleIcs(tooMany)).toThrow(/at most 200/u)
  })

  test('generates clean deterministic .ics filenames', () => {
    expect(buildStudyScheduleIcsFilename()).toBe('budds-study-schedule.ics')
    expect(buildStudyScheduleIcsFilename('Linear Algebra & Matrices!')).toBe(
      'budds-study-schedule-linear-algebra-matrices.ics',
    )
    expect(buildStudyScheduleIcsFilename('   !!!   ')).toBe('budds-study-schedule.ics')
  })
})
