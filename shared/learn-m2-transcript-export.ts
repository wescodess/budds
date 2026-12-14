import { v } from 'convex/values'
import { z } from 'zod'

export const LEARN_M2_TRANSCRIPT_VERSION = 'learn-m2.verified-academic-transcript.v1' as const

export const TRANSCRIPT_PROOF_TIERS = Object.freeze(['independent', 'retained'] as const)
export type TranscriptProofTier = typeof TRANSCRIPT_PROOF_TIERS[number]

export const TRANSCRIPT_VERIFICATION_SOURCES = Object.freeze([
  'mastery_ladder_v2',
  'mastery_record_v1',
] as const)
export type TranscriptVerificationSource = typeof TRANSCRIPT_VERIFICATION_SOURCES[number]

export const TRANSCRIPT_SUBJECT_STATUSES = Object.freeze([
  'draft',
  'sourcing',
  'source_review',
  'map_review',
  'calibration',
  'plan_review',
  'scheduled',
  'active',
  'completed',
  'paused',
  'needs_attention',
  'failed',
  'archived',
] as const)
export type TranscriptSubjectStatus = typeof TRANSCRIPT_SUBJECT_STATUSES[number]

const isoTimestampSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u,
  'Expected ISO 8601 UTC timestamp',
)

const utcDateSchema = z.string().regex(
  /^\d{4}-\d{2}-\d{2}$/u,
  'Expected YYYY-MM-DD UTC date',
)

const noControlChars = (value: string) => !/[\p{Cc}\p{Cf}]/u.test(value)

function safeTranscriptTextSchema(max: number) {
  return z.string()
    .min(1)
    .max(max)
    .refine(noControlChars, 'Transcript text contains prohibited control characters')
    .refine(value => value.trim().length > 0, 'Transcript text must not be blank')
}

export const transcriptCapabilitySchema = z.strictObject({
  conceptKey: safeTranscriptTextSchema(160),
  conceptTitle: safeTranscriptTextSchema(300),
  capabilityKey: safeTranscriptTextSchema(160),
  capabilityTitle: safeTranscriptTextSchema(300),
  objectiveTitle: safeTranscriptTextSchema(300).nullable(),
  proofTier: z.enum(TRANSCRIPT_PROOF_TIERS),
  verificationSource: z.enum(TRANSCRIPT_VERIFICATION_SOURCES),
  independentVerifiedAt: isoTimestampSchema.nullable(),
  independentVerifiedDate: utcDateSchema.nullable(),
  retainedVerifiedAt: isoTimestampSchema.nullable(),
  retainedVerifiedDate: utcDateSchema.nullable(),
  independentPassCount: z.number().int().nonnegative().max(1_000),
  retainedPassCount: z.number().int().nonnegative().max(1_000),
}).superRefine((value, ctx) => {
  if (value.proofTier === 'independent') {
    if (value.independentVerifiedAt === null || value.independentVerifiedDate === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['independentVerifiedAt'],
        message: 'Independent proof tier requires an exact independentVerifiedAt timestamp',
      })
    }
    if (value.retainedVerifiedAt !== null || value.retainedVerifiedDate !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['retainedVerifiedAt'],
        message: 'Independent proof tier must not carry a retainedVerifiedAt timestamp',
      })
    }
  }
  if (value.proofTier === 'retained') {
    if (value.retainedVerifiedAt === null || value.retainedVerifiedDate === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['retainedVerifiedAt'],
        message: 'Retained proof tier requires an exact retainedVerifiedAt timestamp',
      })
    }
  }
  if ((value.independentVerifiedAt === null) !== (value.independentVerifiedDate === null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['independentVerifiedDate'],
      message: 'independentVerifiedAt and independentVerifiedDate must both be present or both null',
    })
  }
  if ((value.retainedVerifiedAt === null) !== (value.retainedVerifiedDate === null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['retainedVerifiedDate'],
      message: 'retainedVerifiedAt and retainedVerifiedDate must both be present or both null',
    })
  }
})

export type TranscriptCapabilityDto = z.output<typeof transcriptCapabilitySchema>

export const transcriptSubjectSchema = z.strictObject({
  learningVoidId: safeTranscriptTextSchema(128),
  subjectTitle: safeTranscriptTextSchema(300),
  subjectStatus: z.enum(TRANSCRIPT_SUBJECT_STATUSES),
  capabilities: z.array(transcriptCapabilitySchema),
})

export type TranscriptSubjectDto = z.output<typeof transcriptSubjectSchema>

export const transcriptSummarySchema = z.strictObject({
  totalSubjects: z.number().int().nonnegative(),
  totalVerifiedCapabilities: z.number().int().nonnegative(),
  independentCount: z.number().int().nonnegative(),
  retainedCount: z.number().int().nonnegative(),
})

export type TranscriptSummaryDto = z.output<typeof transcriptSummarySchema>

export const verifiedAcademicTranscriptDtoSchema = z.strictObject({
  transcriptVersion: z.literal(LEARN_M2_TRANSCRIPT_VERSION),
  generatedAt: isoTimestampSchema,
  generatedAtUtcMs: z.number().finite().int().min(0),
  subjects: z.array(transcriptSubjectSchema),
  summary: transcriptSummarySchema,
})

export type VerifiedAcademicTranscriptDto = z.output<typeof verifiedAcademicTranscriptDtoSchema>

export const verifiedAcademicTranscriptExportSchema = z.strictObject({
  transcript: verifiedAcademicTranscriptDtoSchema,
  markdown: z.string().min(1),
  printableHtml: z.string().min(1),
  filenameBase: safeTranscriptTextSchema(120),
})

export type VerifiedAcademicTranscriptExport = z.output<typeof verifiedAcademicTranscriptExportSchema>

// Convex validators (strictly closed; zero v.any())
export const transcriptProofTierValidator = v.union(
  v.literal('independent'),
  v.literal('retained'),
)

export const transcriptVerificationSourceValidator = v.union(
  v.literal('mastery_ladder_v2'),
  v.literal('mastery_record_v1'),
)

export const transcriptSubjectStatusValidator = v.union(
  v.literal('draft'),
  v.literal('sourcing'),
  v.literal('source_review'),
  v.literal('map_review'),
  v.literal('calibration'),
  v.literal('plan_review'),
  v.literal('scheduled'),
  v.literal('active'),
  v.literal('completed'),
  v.literal('paused'),
  v.literal('needs_attention'),
  v.literal('failed'),
  v.literal('archived'),
)

export const transcriptCapabilityValidator = v.object({
  conceptKey: v.string(),
  conceptTitle: v.string(),
  capabilityKey: v.string(),
  capabilityTitle: v.string(),
  objectiveTitle: v.union(v.string(), v.null()),
  proofTier: transcriptProofTierValidator,
  verificationSource: transcriptVerificationSourceValidator,
  independentVerifiedAt: v.union(v.string(), v.null()),
  independentVerifiedDate: v.union(v.string(), v.null()),
  retainedVerifiedAt: v.union(v.string(), v.null()),
  retainedVerifiedDate: v.union(v.string(), v.null()),
  independentPassCount: v.number(),
  retainedPassCount: v.number(),
})

export const transcriptSubjectValidator = v.object({
  learningVoidId: v.string(),
  subjectTitle: v.string(),
  subjectStatus: transcriptSubjectStatusValidator,
  capabilities: v.array(transcriptCapabilityValidator),
})

export const verifiedAcademicTranscriptDtoValidator = v.object({
  transcriptVersion: v.literal(LEARN_M2_TRANSCRIPT_VERSION),
  generatedAt: v.string(),
  generatedAtUtcMs: v.number(),
  subjects: v.array(transcriptSubjectValidator),
  summary: v.object({
    totalSubjects: v.number(),
    totalVerifiedCapabilities: v.number(),
    independentCount: v.number(),
    retainedCount: v.number(),
  }),
})

export const verifiedAcademicTranscriptExportValidator = v.object({
  transcript: verifiedAcademicTranscriptDtoValidator,
  markdown: v.string(),
  printableHtml: v.string(),
  filenameBase: v.string(),
})

export function sanitizeTranscriptText(raw: string, fallback: string, maxCodeUnits = 300): string {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (cleaned.length === 0) return fallback
  if (cleaned.length <= maxCodeUnits) return cleaned
  let cut = Math.max(1, maxCodeUnits - 1)
  if (cut < cleaned.length && cleaned.charCodeAt(cut - 1) >= 0xD800 && cleaned.charCodeAt(cut - 1) <= 0xDBFF) {
    cut -= 1
  }
  return `${cleaned.slice(0, Math.max(1, cut)).trimEnd()}…`
}

export function formatTranscriptIsoTimestamp(utcMs: number): string {
  if (!Number.isFinite(utcMs) || utcMs < 0) {
    throw new Error('Invalid UTC millisecond timestamp for transcript')
  }
  return new Date(utcMs).toISOString()
}

export function formatTranscriptUtcDate(utcMs: number): string {
  return formatTranscriptIsoTimestamp(utcMs).slice(0, 10)
}

/**
 * Strictly escapes HTML special characters to guarantee zero HTML/XSS injection
 * in print-ready HTML exports.
 */
export function escapeTranscriptHtml(raw: string): string {
  return raw
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;')
    .replace(/`/gu, '&#96;')
}

/**
 * Escapes Markdown table cell values so user/concept titles cannot break table
 * structure or inject raw HTML into Markdown renderers.
 */
export function escapeTranscriptMarkdownCell(raw: string): string {
  return raw
    .replace(/[\r\n]+/gu, ' ')
    .replace(/\\/gu, '\\\\')
    .replace(/\|/gu, '\\|')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/`/gu, '\\`')
    .trim()
}

export function escapeTranscriptMarkdownHeading(raw: string): string {
  return raw
    .replace(/[\r\n]+/gu, ' ')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/^#+\s*/u, '')
    .trim()
}

export function buildTranscriptFilenameBase(subjectTitle?: string): string {
  if (!subjectTitle) return 'budds-verified-transcript'
  const slug = subjectTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
  return slug.length > 0 ? `budds-verified-transcript-${slug}` : 'budds-verified-transcript'
}

export type BuildTranscriptCapabilityInput = Readonly<{
  conceptKey: string
  conceptTitle: string
  capabilityKey: string
  capabilityTitle: string
  objectiveTitle?: string | null
  proofTier: TranscriptProofTier
  verificationSource: TranscriptVerificationSource
  independentVerifiedAtUtcMs: number | null
  retainedVerifiedAtUtcMs: number | null
  independentPassCount: number
  retainedPassCount: number
}>

export type BuildTranscriptSubjectInput = Readonly<{
  learningVoidId: string
  subjectTitle: string
  subjectStatus: TranscriptSubjectStatus
  capabilities: readonly BuildTranscriptCapabilityInput[]
}>

export type BuildVerifiedAcademicTranscriptInput = Readonly<{
  generatedAtUtcMs: number
  subjects: readonly BuildTranscriptSubjectInput[]
  subjectFilterTitle?: string
}>

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function tierRank(tier: TranscriptProofTier): number {
  return tier === 'retained' ? 0 : 1
}

function formatProofTierLabel(tier: TranscriptProofTier): string {
  return tier === 'retained' ? 'Retained' : 'Independent'
}

/**
 * Renders a portable Markdown academic transcript directly from the validated DTO.
 */
export function renderTranscriptMarkdown(transcript: VerifiedAcademicTranscriptDto): string {
  const lines: string[] = [
    '# Verified Academic Transcript',
    '',
    `- **Issuer:** Budds Personal University (Server-Verified Proof of Learning Ledger)`,
    `- **Transcript Version:** \`${transcript.transcriptVersion}\``,
    `- **Generated At (UTC):** \`${transcript.generatedAt}\``,
    `- **Verified Subjects:** ${transcript.summary.totalSubjects}`,
    `- **Verified Capabilities:** ${transcript.summary.totalVerifiedCapabilities} (${transcript.summary.retainedCount} Retained, ${transcript.summary.independentCount} Independent)`,
    '',
  ]

  if (transcript.subjects.length === 0) {
    lines.push(
      '## Verified Capabilities',
      '',
      'No server-verified Independent or Retained capabilities have been recorded yet.',
      '',
    )
    return lines.join('\n')
  }

  for (const subject of transcript.subjects) {
    lines.push(
      `## ${escapeTranscriptMarkdownHeading(subject.subjectTitle)}`,
      '',
      '| Concept Key | Concept | Verified Capability | Proof Tier | Independent Proof (UTC) | Retained Proof (UTC) |',
      '| --- | --- | --- | --- | --- | --- |',
    )

    for (const cap of subject.capabilities) {
      const indep = cap.independentVerifiedAt ?? '—'
      const retained = cap.retainedVerifiedAt ?? '—'
      lines.push(
        `| \`${escapeTranscriptMarkdownCell(cap.conceptKey)}\` | ${escapeTranscriptMarkdownCell(cap.conceptTitle)} | ${escapeTranscriptMarkdownCell(cap.capabilityTitle)} | ${formatProofTierLabel(cap.proofTier)} | ${indep} | ${retained} |`,
      )
    }

    lines.push('')
  }

  lines.push(
    '---',
    '',
    '*All proof tiers and UTC timestamps reflect server-verified unassisted assessments only. Private study sources, learner drafts, and grading rubrics are excluded by design.*',
    '',
  )

  return lines.join('\n')
}

/**
 * Renders a self-contained, strictly HTML-escaped print-ready HTML5 document
 * suitable for browser Print-to-PDF without external scripts or assets.
 */
export function renderTranscriptPrintableHtml(transcript: VerifiedAcademicTranscriptDto): string {
  const sectionsHtml = transcript.subjects.length === 0
    ? `<section class="empty-state">
      <h2>Verified Capabilities</h2>
      <p>No server-verified Independent or Retained capabilities have been recorded yet.</p>
    </section>`
    : transcript.subjects.map((subject) => {
        const rowsHtml = subject.capabilities.map((cap) => {
          const tierLabel = formatProofTierLabel(cap.proofTier)
          const tierClass = cap.proofTier === 'retained' ? 'tier-retained' : 'tier-independent'
          return `<tr>
          <td><code>${escapeTranscriptHtml(cap.conceptKey)}</code></td>
          <td>${escapeTranscriptHtml(cap.conceptTitle)}</td>
          <td>${escapeTranscriptHtml(cap.capabilityTitle)}</td>
          <td><span class="badge ${tierClass}">${escapeTranscriptHtml(tierLabel)}</span></td>
          <td>${escapeTranscriptHtml(cap.independentVerifiedAt ?? '—')}</td>
          <td>${escapeTranscriptHtml(cap.retainedVerifiedAt ?? '—')}</td>
        </tr>`
        }).join('\n        ')

        return `<section class="subject">
      <h2>${escapeTranscriptHtml(subject.subjectTitle)}</h2>
      <table>
        <thead>
          <tr>
            <th>Concept Key</th>
            <th>Concept</th>
            <th>Verified Capability</th>
            <th>Proof Tier</th>
            <th>Independent Proof (UTC)</th>
            <th>Retained Proof (UTC)</th>
          </tr>
        </thead>
        <tbody>
        ${rowsHtml}
        </tbody>
      </table>
    </section>`
      }).join('\n    ')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Verified Academic Transcript — Budds</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Georgia, serif;
      color: #18181b;
      background: #ffffff;
      line-height: 1.5;
    }
    main { max-width: 960px; margin: 0 auto; }
    header { border-bottom: 2px solid #18181b; padding-bottom: 16px; margin-bottom: 24px; }
    h1 { margin: 0 0 8px; font-size: 24px; font-weight: 600; }
    .meta { margin: 0; font-size: 13px; color: #52525b; }
    .summary { display: flex; flex-wrap: wrap; gap: 16px; margin: 16px 0 24px; padding: 12px 16px; background: #f4f4f5; border-radius: 6px; font-size: 14px; }
    .subject { margin-bottom: 28px; break-inside: avoid; }
    h2 { margin: 0 0 12px; font-size: 18px; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #d4d4d8; vertical-align: top; }
    th { font-weight: 600; background: #fafafa; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .tier-retained { background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0; }
    .tier-independent { background: #eff6ff; color: #1e40af; border: 1px solid #bfdbfe; }
    .empty-state { padding: 24px; border: 1px solid #e4e4e7; border-radius: 6px; color: #52525b; }
    footer { margin-top: 32px; padding-top: 12px; border-top: 1px solid #e4e4e7; font-size: 12px; color: #71717a; }
    @media print {
      body { padding: 0; }
      .summary { background: #ffffff; border: 1px solid #d4d4d8; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Verified Academic Transcript</h1>
      <p class="meta">Budds Personal University &middot; Version: ${escapeTranscriptHtml(transcript.transcriptVersion)} &middot; Generated (UTC): ${escapeTranscriptHtml(transcript.generatedAt)}</p>
    </header>
    <div class="summary">
      <span><strong>Subjects:</strong> ${transcript.summary.totalSubjects}</span>
      <span><strong>Verified Capabilities:</strong> ${transcript.summary.totalVerifiedCapabilities}</span>
      <span><strong>Retained:</strong> ${transcript.summary.retainedCount}</span>
      <span><strong>Independent:</strong> ${transcript.summary.independentCount}</span>
    </div>
    ${sectionsHtml}
    <footer>
      All proof tiers and UTC timestamps reflect server-verified unassisted assessments only. Private study sources, learner drafts, and grading rubrics are excluded by design.
    </footer>
  </main>
</body>
</html>
`
}

/**
 * Pure deterministic builder converting allowlisted server-verified subject and
 * capability records into the transcript DTO, Markdown, and strictly HTML-escaped
 * print-ready HTML.
 */
export function buildVerifiedAcademicTranscript(
  input: BuildVerifiedAcademicTranscriptInput,
): VerifiedAcademicTranscriptExport {
  const generatedAt = formatTranscriptIsoTimestamp(input.generatedAtUtcMs)

  const subjects: TranscriptSubjectDto[] = []
  let totalVerifiedCapabilities = 0
  let independentCount = 0
  let retainedCount = 0

  for (const subject of input.subjects) {
    if (subject.capabilities.length === 0) continue

    const mappedCapabilities: TranscriptCapabilityDto[] = subject.capabilities.map((cap) => {
      const independentVerifiedAt = cap.independentVerifiedAtUtcMs !== null
        ? formatTranscriptIsoTimestamp(cap.independentVerifiedAtUtcMs)
        : null
      const independentVerifiedDate = cap.independentVerifiedAtUtcMs !== null
        ? formatTranscriptUtcDate(cap.independentVerifiedAtUtcMs)
        : null
      const retainedVerifiedAt = cap.proofTier === 'retained' && cap.retainedVerifiedAtUtcMs !== null
        ? formatTranscriptIsoTimestamp(cap.retainedVerifiedAtUtcMs)
        : null
      const retainedVerifiedDate = cap.proofTier === 'retained' && cap.retainedVerifiedAtUtcMs !== null
        ? formatTranscriptUtcDate(cap.retainedVerifiedAtUtcMs)
        : null

      return transcriptCapabilitySchema.parse({
        conceptKey: sanitizeTranscriptText(cap.conceptKey, 'concept', 160),
        conceptTitle: sanitizeTranscriptText(cap.conceptTitle, 'Untitled concept', 300),
        capabilityKey: sanitizeTranscriptText(cap.capabilityKey, 'capability', 160),
        capabilityTitle: sanitizeTranscriptText(cap.capabilityTitle, 'Verified capability', 300),
        objectiveTitle: cap.objectiveTitle ? sanitizeTranscriptText(cap.objectiveTitle, 'Objective', 300) : null,
        proofTier: cap.proofTier,
        verificationSource: cap.verificationSource,
        independentVerifiedAt,
        independentVerifiedDate,
        retainedVerifiedAt,
        retainedVerifiedDate,
        independentPassCount: Math.max(0, Math.trunc(cap.independentPassCount)),
        retainedPassCount: Math.max(0, Math.trunc(cap.retainedPassCount)),
      })
    })

    mappedCapabilities.sort((left, right) =>
      tierRank(left.proofTier) - tierRank(right.proofTier)
      || compareStrings(left.conceptKey, right.conceptKey)
      || compareStrings(left.capabilityKey, right.capabilityKey)
      || compareStrings(left.capabilityTitle, right.capabilityTitle),
    )

    for (const cap of mappedCapabilities) {
      totalVerifiedCapabilities += 1
      if (cap.proofTier === 'retained') retainedCount += 1
      else independentCount += 1
    }

    subjects.push(transcriptSubjectSchema.parse({
      learningVoidId: sanitizeTranscriptText(subject.learningVoidId, 'subject', 128),
      subjectTitle: sanitizeTranscriptText(subject.subjectTitle, 'Untitled subject', 300),
      subjectStatus: subject.subjectStatus,
      capabilities: mappedCapabilities,
    }))
  }

  subjects.sort((left, right) =>
    compareStrings(left.subjectTitle.toLowerCase(), right.subjectTitle.toLowerCase())
    || compareStrings(left.learningVoidId, right.learningVoidId),
  )

  const transcript = verifiedAcademicTranscriptDtoSchema.parse({
    transcriptVersion: LEARN_M2_TRANSCRIPT_VERSION,
    generatedAt,
    generatedAtUtcMs: Math.trunc(input.generatedAtUtcMs),
    subjects,
    summary: {
      totalSubjects: subjects.length,
      totalVerifiedCapabilities,
      independentCount,
      retainedCount,
    },
  })

  const markdown = renderTranscriptMarkdown(transcript)
  const printableHtml = renderTranscriptPrintableHtml(transcript)
  const filenameBase = buildTranscriptFilenameBase(input.subjectFilterTitle)

  return verifiedAcademicTranscriptExportSchema.parse({
    transcript,
    markdown,
    printableHtml,
    filenameBase,
  })
}
