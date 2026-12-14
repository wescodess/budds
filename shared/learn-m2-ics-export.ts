import { v } from 'convex/values'
import { z } from 'zod'

export const LEARN_M2_ICS_EXPORT_VERSION = 'learn-m2.ics-export.v1' as const
export const LEARN_M2_ICS_PRODID = '-//Budds//Personal University//EN' as const
export const LEARN_M2_ICS_MIME_TYPE = 'text/calendar; charset=utf-8' as const
export const LEARN_M2_ICS_MAX_SESSIONS = 200 as const
export const LEARN_M2_ICS_MAX_OCTETS_PER_LINE = 75 as const

const CRLF = '\r\n'

export const ICS_SESSION_PURPOSE_LABELS = Object.freeze([
  'Study session',
  'Review session',
  'Retained transfer check',
  'Independent application',
  'Calibration check',
  'Prerequisite review',
] as const)

export type IcsSessionPurposeLabel = typeof ICS_SESSION_PURPOSE_LABELS[number]

const icsSafeIdSchema = z.string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/u, 'Session ID contains invalid characters')

const icsSafeLabelSchema = z.string()
  .min(1)
  .max(200)
  .refine(value => value.trim().length > 0, 'Label must not be blank')

/**
 * Strictly closed allowlist for RFC 5545 study schedule events.
 * Only schedule metadata (subject title, session duration/purpose label,
 * scheduled start/end) is permitted — never private source excerpts,
 * learner drafts, rubrics, or assessment prompts/answers.
 */
export const studyScheduleIcsEventSchema = z.strictObject({
  id: icsSafeIdSchema,
  subjectTitle: icsSafeLabelSchema,
  scheduledStartAt: z.number().finite().int().min(0),
  scheduledEndAt: z.number().finite().int().min(1),
  purposeLabel: z.enum(ICS_SESSION_PURPOSE_LABELS).default('Study session'),
  durationMinutes: z.number().int().min(1).max(1_440).optional(),
}).superRefine((value, ctx) => {
  if (value.scheduledEndAt <= value.scheduledStartAt) {
    ctx.addIssue({
      code: 'custom',
      path: ['scheduledEndAt'],
      message: 'scheduledEndAt must be strictly greater than scheduledStartAt',
    })
  }
})

export type StudyScheduleIcsEventInput = z.input<typeof studyScheduleIcsEventSchema>
export type StudyScheduleIcsEvent = z.output<typeof studyScheduleIcsEventSchema>

export const buildStudyScheduleIcsOptionsSchema = z.strictObject({
  calendarName: z.string().min(1).max(120).optional(),
  generatedAtUtcMs: z.number().finite().int().min(0).optional(),
}).optional()

export type BuildStudyScheduleIcsOptions = z.input<typeof buildStudyScheduleIcsOptionsSchema>

export const studyScheduleIcsExportResponseValidator = v.object({
  version: v.literal(LEARN_M2_ICS_EXPORT_VERSION),
  filename: v.string(),
  mimeType: v.literal(LEARN_M2_ICS_MIME_TYPE),
  eventCount: v.number(),
  icsContent: v.string(),
})

function stripUnsafeControlChars(value: string): string {
  // Preserve CR/LF so they are escaped to literal `\n` in RFC 5545 TEXT values;
  // strip all other C0/DEL/format characters to prevent control injection.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ').replace(/\p{Cf}/gu, '')
}

/**
 * Escapes RFC 5545 Section 3.3.11 TEXT property values (`\\`, `\;`, `\,`, `\n`).
 */
export function escapeIcsText(raw: string): string {
  const cleaned = stripUnsafeControlChars(raw)
  return cleaned
    .replace(/\\/gu, '\\\\')
    .replace(/\r\n|\r|\n/gu, '\\n')
    .replace(/;/gu, '\\;')
    .replace(/,/gu, '\\,')
}

/**
 * Formats an epoch millisecond timestamp as an RFC 5545 UTC DATE-TIME (`YYYYMMDDTHHMMSSZ`).
 */
export function formatIcsUtcDateTime(utcMs: number): string {
  if (!Number.isFinite(utcMs) || utcMs < 0) {
    throw new Error('Invalid UTC timestamp for ICS date-time formatting')
  }
  const date = new Date(utcMs)
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  const hours = String(date.getUTCHours()).padStart(2, '0')
  const minutes = String(date.getUTCMinutes()).padStart(2, '0')
  const seconds = String(date.getUTCSeconds()).padStart(2, '0')
  return `${year}${month}${day}T${hours}${minutes}${seconds}Z`
}

function utf8CodePointByteLength(codePoint: number): number {
  if (codePoint <= 0x7F) return 1
  if (codePoint <= 0x7FF) return 2
  if (codePoint <= 0xFFFF) return 3
  return 4
}

/**
 * Folds a single RFC 5545 content line so no physical line exceeds 75 UTF-8 octets
 * (excluding CRLF), inserting CRLF + SPACE without ever splitting a multibyte UTF-8
 * sequence or UTF-16 surrogate pair.
 */
export function foldIcsContentLine(line: string, maxOctets = LEARN_M2_ICS_MAX_OCTETS_PER_LINE): string {
  if (!Number.isSafeInteger(maxOctets) || maxOctets < 8) {
    throw new Error('maxOctets must be an integer >= 8')
  }
  const chunks: string[] = []
  let current = ''
  let currentOctets = 0
  let limit = maxOctets

  for (const char of line) {
    const codePoint = char.codePointAt(0)!
    const charOctets = utf8CodePointByteLength(codePoint)
    if (currentOctets + charOctets > limit && current.length > 0) {
      chunks.push(current)
      current = ` ${char}`
      currentOctets = 1 + charOctets
      limit = maxOctets
    } else {
      current += char
      currentOctets += charOctets
    }
  }

  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current)
  }

  return chunks.join(CRLF)
}

function sanitizeUidSegment(rawId: string): string {
  return rawId.replace(/[^A-Za-z0-9._-]/gu, '-')
}

export function buildStudySessionIcsUid(sessionId: string): string {
  const safeId = sanitizeUidSegment(sessionId)
  if (safeId.length === 0) {
    throw new Error('Session ID cannot be empty for ICS UID')
  }
  return `budds-session-${safeId}@budds.app`
}

export function buildStudyScheduleIcsFilename(subjectTitle?: string): string {
  if (!subjectTitle) return 'budds-study-schedule.ics'
  const slug = subjectTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
  return slug.length > 0 ? `budds-study-schedule-${slug}.ics` : 'budds-study-schedule.ics'
}

/**
 * Builds a deterministic, standards-compliant RFC 5545 `.ics` document from an
 * allowlisted list of study sessions.
 */
export function buildStudyScheduleIcs(
  events: readonly StudyScheduleIcsEventInput[],
  options?: BuildStudyScheduleIcsOptions,
): string {
  if (events.length > LEARN_M2_ICS_MAX_SESSIONS) {
    throw new Error(`ICS export supports at most ${LEARN_M2_ICS_MAX_SESSIONS} sessions per calendar`)
  }
  const parsedOptions = buildStudyScheduleIcsOptionsSchema.parse(options) ?? {}
  const parsedEvents = events.map(event => studyScheduleIcsEventSchema.parse(event))

  // Sort deterministically so identical session sets produce byte-identical ICS output.
  const sorted = [...parsedEvents].sort((left, right) =>
    left.scheduledStartAt - right.scheduledStartAt
    || left.scheduledEndAt - right.scheduledEndAt
    || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
  )

  const dtStampMs = parsedOptions.generatedAtUtcMs ?? Date.now()
  const dtStamp = formatIcsUtcDateTime(dtStampMs)
  const calendarName = parsedOptions.calendarName ?? 'Budds Study Schedule'

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${LEARN_M2_ICS_PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calendarName)}`,
  ]

  for (const event of sorted) {
    const durationMinutes = event.durationMinutes
      ?? Math.max(1, Math.round((event.scheduledEndAt - event.scheduledStartAt) / 60_000))
    const normalizedSubject = event.subjectTitle.replace(/\s+/gu, ' ').trim()
    const summary = `${normalizedSubject} — ${event.purposeLabel}`
    const description = [
      `Subject: ${normalizedSubject}`,
      `Purpose: ${event.purposeLabel}`,
      `Duration: ${durationMinutes} min`,
    ].join('\n')

    lines.push(
      'BEGIN:VEVENT',
      `UID:${buildStudySessionIcsUid(event.id)}`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${formatIcsUtcDateTime(event.scheduledStartAt)}`,
      `DTEND:${formatIcsUtcDateTime(event.scheduledEndAt)}`,
      `SUMMARY:${escapeIcsText(summary)}`,
      `DESCRIPTION:${escapeIcsText(description)}`,
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT',
    )
  }

  lines.push('END:VCALENDAR')

  return `${lines.map(line => foldIcsContentLine(line)).join(CRLF)}${CRLF}`
}
