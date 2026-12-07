import { LearnInputValidationError } from './learn-v2-errors'

export const LEARN_RICH_CONTENT_VERSION = 'learn.rich-content.v1' as const

/**
 * Downstream renderers MUST render the validated LearnMarkdownRootNode AST directly
 * and MUST NEVER re-parse raw segment.source through unguarded @nuxtjs/mdc or raw HTML parsers.
 */
export const LEARN_RICH_RENDERING_CONTRACT = 'validated_ast_only' as const

export const LEARN_RICH_CONTENT_LIMITS = {
  minSegments: 1,
  maxSegments: 16,
  maxSurfacesPerCandidate: 16,
  maxTotalCodeUnits: 4_000,
  maxPlainTextCodeUnits: 6_000,
  maxClaimOrdersPerSegment: 8,
  maxClaimOrderValue: 31,
  maxMarkdownDepth: 8,
  maxMarkdownNodes: 512,
  maxMermaidSourceCodeUnits: 2_000,
  maxMermaidDescriptionCodeUnits: 1_000,
  maxDiagramsPerBody: 2,
  maxDiagramsPerSession: 4,
  maxMermaidEntities: 32,
  maxMermaidEdges: 64,
  maxMermaidSubgraphDepth: 4,
  maxCodeFenceLanguageLength: 32,
  maxLinkUrlCodeUnits: 2_048,
  maxTableColumns: 12,
  maxTableRows: 64,
} as const

export const LEARN_RICH_HIGHLIGHT_LANGUAGES = [
  'plaintext',
  'text',
  'js',
  'javascript',
  'ts',
  'typescript',
  'py',
  'python',
  'json',
  'sql',
  'bash',
  'sh',
  'html',
  'css',
  'c',
  'cpp',
  'java',
  'go',
  'rust',
  'math',
  'yaml',
  'xml',
] as const

export type LearnRichHighlightLanguage = typeof LEARN_RICH_HIGHLIGHT_LANGUAGES[number]

const HIGHLIGHT_LANGUAGE_SET = new Set<string>(LEARN_RICH_HIGHLIGHT_LANGUAGES)

export const LEARN_RICH_CONTENT_FAILURE_CODES = [
  'invalid_shape',
  'unsupported_version',
  'empty_segments',
  'too_many_segments',
  'invalid_segment_kind',
  'invalid_text',
  'unpaired_surrogate',
  'prohibited_character',
  'code_unit_limit_exceeded',
  'too_many_diagrams',
  'session_diagram_limit_exceeded',
  'invalid_claim_orders',
  'missing_required_claims',
  'frontmatter_rejected',
  'raw_html_rejected',
  'image_rejected',
  'mdc_directive_rejected',
  'binding_rejected',
  'attribute_extension_rejected',
  'unsupported_heading_depth',
  'unclosed_code_fence',
  'invalid_code_fence_meta',
  'invalid_table',
  'markdown_depth_exceeded',
  'markdown_node_limit_exceeded',
  'unsupported_markdown_node',
  'unsafe_link',
  'forbidden_link_origin',
  'malformed_link',
  'missing_mermaid_description',
  'mermaid_source_too_large',
  'mermaid_description_too_large',
  'unsupported_mermaid_diagram',
  'mermaid_directive_rejected',
  'mermaid_unsafe_syntax',
  'unsupported_mermaid_statement',
  'mermaid_entity_limit_exceeded',
  'mermaid_edge_limit_exceeded',
  'mermaid_unbalanced_block',
] as const

export type LearnRichContentFailureCode = typeof LEARN_RICH_CONTENT_FAILURE_CODES[number]

export type LearnRichValidationFailure = {
  ok: false
  code: LearnRichContentFailureCode
  message: string
}

export type LearnMarkdownInlineNode =
  | { type: 'text', value: string }
  | { type: 'break' }
  | { type: 'emphasis', children: LearnMarkdownInlineNode[] }
  | { type: 'strong', children: LearnMarkdownInlineNode[] }
  | { type: 'inlineCode', value: string }
  | { type: 'link', url: string, children: LearnMarkdownInlineNode[] }

export type LearnMarkdownTableCellNode = {
  type: 'tableCell'
  children: LearnMarkdownInlineNode[]
}

export type LearnMarkdownListItemNode = {
  type: 'listItem'
  children: LearnMarkdownBlockNode[]
}

export type LearnMarkdownBlockNode =
  | { type: 'paragraph', children: LearnMarkdownInlineNode[] }
  | { type: 'heading', depth: 3 | 4 | 5 | 6, children: LearnMarkdownInlineNode[] }
  | { type: 'code', language: LearnRichHighlightLanguage, value: string }
  | { type: 'list', ordered: boolean, start?: number, children: LearnMarkdownListItemNode[] }
  | { type: 'blockquote', children: LearnMarkdownBlockNode[] }
  | { type: 'thematicBreak' }
  | {
    type: 'table'
    align: Array<'left' | 'center' | 'right' | null>
    headers: LearnMarkdownTableCellNode[]
    rows: LearnMarkdownTableCellNode[][]
  }

export type LearnMarkdownRootNode = {
  type: 'root'
  children: LearnMarkdownBlockNode[]
}

export type LearnRichMarkdownSegment = {
  kind: 'markdown'
  source: string
  claimOrders: number[]
}

export type LearnRichMermaidSegment = {
  kind: 'mermaid'
  source: string
  description: string
  claimOrders: number[]
}

export type LearnRichContentSegment = LearnRichMarkdownSegment | LearnRichMermaidSegment

export type LearnRichContentBody = {
  version: typeof LEARN_RICH_CONTENT_VERSION
  segments: LearnRichContentSegment[]
}

export type LearnLinkValidationOptions = {
  forbiddenOrigins?: readonly string[]
}

export type LearnMermaidValidationResult =
  | {
    ok: true
    value: {
      diagramType: 'flowchart' | 'sequenceDiagram'
      source: string
      description?: string
      entityCount: number
      edgeCount: number
    }
  }
  | LearnRichValidationFailure

export type LearnRichContentValidationOptions = {
  maxCodeUnits?: number
  allowedClaimOrders?: readonly number[]
  requireNonEmptyClaims?: boolean
  forbiddenOrigins?: readonly string[]
  existingSessionDiagramCount?: number
}

export type ValidatedLearnRichSegment =
  | {
    kind: 'markdown'
    source: string
    claimOrders: number[]
    ast: LearnMarkdownRootNode
  }
  | {
    kind: 'mermaid'
    source: string
    description: string
    claimOrders: number[]
    diagramType: 'flowchart' | 'sequenceDiagram'
    entityCount: number
    edgeCount: number
  }

export type LearnRichContentValidationResult =
  | {
    ok: true
    value: LearnRichContentBody
    validatedSegments: ValidatedLearnRichSegment[]
    stats: {
      segmentCount: number
      totalCodeUnits: number
      diagramCount: number
      claimOrdersUnion: number[]
      accountedCoverageUnits: number
    }
  }
  | LearnRichValidationFailure

export type LearnRichPlainTextSegment = {
  index: number
  kind: 'markdown' | 'mermaid'
  text: string
  claimOrders: number[]
}

export type LearnRichPlainTextProjection = {
  version: typeof LEARN_RICH_CONTENT_VERSION
  text: string
  segments: LearnRichPlainTextSegment[]
  claimOrdersUnion: number[]
}

// Rejects C0/DEL/C1 controls (except TAB/LF/CR) and Unicode format characters (bidi, ZWJ, BOM).
// eslint-disable-next-line no-control-regex
const PROHIBITED_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\p{Cf}]/u
const HTML_TAG_RE = /<[a-zA-Z!/?]/
const RAW_HTML_ENTITY_RE = /&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31};)/
const VUE_INTERPOLATION_RE = /\{\{|\}\}/
const VUE_BINDING_RE = /(?:^|[\s(>])(?:v-(?:html|bind|on|slot|model|if|else|for|show|text|pre|cloak)|@[a-zA-Z][\w.-]*\s*=|:[a-zA-Z][\w.-]*\s*=|\bon[a-z]+\s*=)/i
const MDC_INLINE_COMPONENT_RE = /(?:^|[^a-zA-Z0-9_:]):[a-zA-Z][a-zA-Z0-9_-]*(?:\[|\{)/
const MDC_BLOCK_DIRECTIVE_RE = /^\s{0,3}:[a-zA-Z:]/
const MDC_BLOCK_DIRECTIVE_MULTILINE_RE = /^\s{0,3}:[a-zA-Z:]/m
const MDC_CONTAINER_DIRECTIVE_MULTILINE_RE = /^\s*::/m
const MDC_SLOT_RE = /^\s{0,3}#[a-zA-Z][\w-]*\s*$/
const MDC_SLOT_MULTILINE_RE = /^\s{0,3}#[a-zA-Z][\w-]*\s*$/m
const COMMONMARK_ESCAPABLE_RE = /[\\`*_{}[\]()#+\-.!~<>:|]/
const MDC_ATTRIBUTE_EXT_RE = /[\])*_`]\s*\{[^}]*\}|\{(?:\s*[.#:]|\s*[a-zA-Z_][\w-]*\s*=)[^}]*\}/
const LINK_REF_DEF_RE = /^\s{0,3}\[[^\]]+\]:(?:\s|$)/
const LINK_REF_DEF_MULTILINE_RE = /^\s{0,3}\[[^\]]+\]:(?:\s|$)/m
const ENCODED_CONTROL_RE = /%(?:0[0-9a-fA-F]|1[0-9a-fA-F]|7[fF]|5[cC])/
const ENCODED_UNSAFE_SCHEME_RE = /(?:javascript|vbscript|file|data|blob)(?:\s|%[0-9a-fA-F]{2})*(?::|%3[aA])/i
const INVALID_PERCENT_RE = /%(?![0-9a-fA-F]{2})/

function fail(code: LearnRichContentFailureCode, message: string): LearnRichValidationFailure {
  return { ok: false, code, message }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasExactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional])
  const keys = Object.keys(value)
  for (const key of required) {
    if (!Object.hasOwn(value, key)) return false
  }
  for (const key of keys) {
    if (!allowed.has(key)) return false
  }
  return true
}

export function hasUnpairedUtf16Surrogate(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0xD800 && code <= 0xDBFF) {
      if (i + 1 >= value.length) return true
      const next = value.charCodeAt(i + 1)
      if (next < 0xDC00 || next > 0xDFFF) return true
      i++
    }
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true
    }
  }
  return false
}

export function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n')
}

export function hasProhibitedRichTextChars(value: string): boolean {
  return PROHIBITED_CHAR_RE.test(value)
}

function checkTextSafety(value: string, label: string): LearnRichValidationFailure | null {
  if (hasUnpairedUtf16Surrogate(value)) {
    return fail('unpaired_surrogate', `${label} contains an unpaired UTF-16 surrogate`)
  }
  if (PROHIBITED_CHAR_RE.test(value)) {
    return fail('prohibited_character', `${label} contains prohibited control or format characters`)
  }
  return null
}

function normalizeOrigin(raw: string): string | null {
  try {
    return new URL(raw).origin.toLowerCase()
  }
  catch {
    return null
  }
}

export function validateLearnLink(
  rawUrl: unknown,
  options: LearnLinkValidationOptions = {},
): { ok: true, url: string } | LearnRichValidationFailure {
  if (typeof rawUrl !== 'string' || !rawUrl.length) {
    return fail('malformed_link', 'Link URL must be a non-empty string')
  }
  if (rawUrl.length > LEARN_RICH_CONTENT_LIMITS.maxLinkUrlCodeUnits) {
    return fail('malformed_link', 'Link URL exceeds its code-unit ceiling')
  }
  const safety = checkTextSafety(rawUrl, 'Link URL')
  if (safety) return safety
  if (rawUrl !== rawUrl.trim() || /[\s\\]/.test(rawUrl)) {
    return fail('malformed_link', 'Link URL cannot contain whitespace or backslashes')
  }
  if (rawUrl.startsWith('//') || rawUrl.startsWith('/') || rawUrl.startsWith('./') || rawUrl.startsWith('../') || rawUrl.startsWith('#') || rawUrl.startsWith('?')) {
    return fail('unsafe_link', 'Relative, protocol-relative, and fragment links are rejected')
  }
  if (INVALID_PERCENT_RE.test(rawUrl) || ENCODED_CONTROL_RE.test(rawUrl)) {
    return fail('malformed_link', 'Link URL contains malformed or control percent-encoding')
  }
  if (RAW_HTML_ENTITY_RE.test(rawUrl) || ENCODED_UNSAFE_SCHEME_RE.test(rawUrl)) {
    return fail('unsafe_link', 'Link URL contains an obfuscated or unsafe scheme')
  }
  if (!/^https?:\/\//i.test(rawUrl)) {
    return fail('unsafe_link', 'Link URL must start with https:// or http://')
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    return fail('malformed_link', 'Link URL could not be parsed')
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return fail('unsafe_link', `Link scheme ${parsed.protocol} is not permitted`)
  }
  if (!parsed.hostname || parsed.hostname.length === 0) {
    return fail('malformed_link', 'Link URL requires a hostname')
  }
  const authorityPart = rawUrl.slice(parsed.protocol.length + 2).split(/[/?#]/, 1)[0] ?? ''
  if (parsed.username !== '' || parsed.password !== '' || authorityPart.includes('@')) {
    return fail('unsafe_link', 'Link URL cannot contain credentials')
  }

  if (options.forbiddenOrigins && options.forbiddenOrigins.length > 0) {
    const normalizedOrigin = parsed.origin.toLowerCase()
    for (const forbidden of options.forbiddenOrigins) {
      const target = normalizeOrigin(forbidden)
      if (target && target === normalizedOrigin) {
        return fail('forbidden_link_origin', 'Current-application-origin links are rejected')
      }
    }
  }

  return { ok: true, url: parsed.href }
}

function scanNonCodeMarkdownSecurity(line: string): LearnRichValidationFailure | null {
  if (HTML_TAG_RE.test(line)) {
    return fail('raw_html_rejected', 'Raw HTML, SVG, MathML, or autolinks are not allowed in Markdown')
  }
  if (/!\[/.test(line)) {
    return fail('image_rejected', 'Images and embedded media are not allowed in Markdown')
  }
  if (VUE_INTERPOLATION_RE.test(line) || VUE_BINDING_RE.test(line)) {
    return fail('binding_rejected', 'Bindings, interpolation, and event attributes are not allowed in Markdown')
  }
  if (MDC_ATTRIBUTE_EXT_RE.test(line)) {
    return fail('attribute_extension_rejected', 'Attribute extensions are not allowed in Markdown')
  }
  if (
    MDC_INLINE_COMPONENT_RE.test(line)
    || MDC_BLOCK_DIRECTIVE_MULTILINE_RE.test(line)
    || MDC_CONTAINER_DIRECTIVE_MULTILINE_RE.test(line)
    || MDC_SLOT_MULTILINE_RE.test(line)
  ) {
    return fail('mdc_directive_rejected', 'MDC components and directives are not allowed in Markdown')
  }
  if (LINK_REF_DEF_MULTILINE_RE.test(line)) {
    return fail('unsafe_link', 'Reference-style link definitions are not allowed in Markdown')
  }
  return null
}

function parseInlineMarkdown(
  input: string,
  options: LearnLinkValidationOptions,
  depth: number,
  nodeCounter: { count: number },
  insideLink = false,
): { ok: true, nodes: LearnMarkdownInlineNode[] } | LearnRichValidationFailure {
  if (depth > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
    return fail('markdown_depth_exceeded', 'Markdown tree exceeds the maximum allowed depth')
  }
  const nodes: LearnMarkdownInlineNode[] = []
  let textBuffer = ''
  let i = 0

  const flushText = (): LearnRichValidationFailure | null => {
    if (!textBuffer.length) return null
    const sec = scanNonCodeMarkdownSecurity(textBuffer)
    if (sec) return sec
    nodeCounter.count++
    if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
      return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
    }
    nodes.push({ type: 'text', value: textBuffer })
    textBuffer = ''
    return null
  }

  while (i < input.length) {
    // Hard line break: two trailing spaces or trailing backslash before newline
    if (input[i] === '\\' && input[i + 1] === '\n') {
      const err = flushText()
      if (err) return err
      nodeCounter.count++
      if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
        return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
      }
      nodes.push({ type: 'break' })
      i += 2
      continue
    }
    if (input[i] === ' ' && input[i + 1] === ' ' && input[i + 2] === '\n') {
      const err = flushText()
      if (err) return err
      nodeCounter.count++
      if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
        return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
      }
      nodes.push({ type: 'break' })
      i += 3
      continue
    }

    // Backslash escape before ASCII punctuation (CommonMark §2.4): emit as literal text
    // so escaped delimiters like \` or \* cannot open inline code spans or emphasis.
    if (input[i] === '\\' && i + 1 < input.length && COMMONMARK_ESCAPABLE_RE.test(input[i + 1]!)) {
      textBuffer += input[i]! + input[i + 1]!
      i += 2
      continue
    }

    // Inline code span: exact maximal backtick run matching per CommonMark §6.1
    if (input[i] === '`') {
      let ticks = 1
      while (i + ticks < input.length && input[i + ticks] === '`') ticks++
      const closeIndex = findExactCodeSpanClose(input, i + ticks, ticks)
      if (closeIndex !== -1) {
        if (input[closeIndex + ticks] === '{') {
          return fail('attribute_extension_rejected', 'Code span attribute extensions are not allowed in Markdown')
        }
        const err = flushText()
        if (err) return err
        const rawCode = input.slice(i + ticks, closeIndex)
        const trimmedCode = rawCode.length >= 2 && rawCode.startsWith(' ') && rawCode.endsWith(' ') && rawCode.trim().length > 0
          ? rawCode.slice(1, -1)
          : rawCode
        nodeCounter.count++
        if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
          return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
        }
        nodes.push({ type: 'inlineCode', value: trimmedCode })
        i = closeIndex + ticks
        continue
      }
      // CommonMark §6.1: unmatched backtick run is emitted verbatim as literal text
      textBuffer += input.slice(i, i + ticks)
      i += ticks
      continue
    }

    // Reject image syntax immediately before link parsing
    if (input[i] === '!' && input[i + 1] === '[') {
      return fail('image_rejected', 'Images and embedded media are not allowed in Markdown')
    }

    // Markdown link: [label](url)
    if (input[i] === '[') {
      const closeBracket = findMatchingBracket(input, i)
      if (closeBracket !== -1) {
        // Reject attribute extensions attached to brackets: [text]{.class}
        if (input[closeBracket + 1] === '{') {
          return fail('attribute_extension_rejected', 'Attribute extensions are not allowed in Markdown')
        }
        if (input[closeBracket + 1] === '(') {
          const closeParen = findMatchingParen(input, closeBracket + 1)
          if (closeParen !== -1) {
            if (input[closeParen + 1] === '{') {
              return fail('attribute_extension_rejected', 'Link attribute extensions are not allowed in Markdown')
            }
            if (insideLink) {
              return fail('malformed_link', 'Nested links are not allowed in Markdown')
            }
            const err = flushText()
            if (err) return err
            const labelRaw = input.slice(i + 1, closeBracket)
            const destRaw = input.slice(closeBracket + 2, closeParen)
            if (!labelRaw.trim()) {
              return fail('malformed_link', 'Link label must be nonblank')
            }
            const linkCheck = validateLearnLink(destRaw, options)
            if (!linkCheck.ok) return linkCheck
            const childResult = parseInlineMarkdown(labelRaw, options, depth + 1, nodeCounter, true)
            if (!childResult.ok) return childResult
            nodeCounter.count++
            if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
              return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
            }
            nodes.push({ type: 'link', url: linkCheck.url, children: childResult.nodes })
            i = closeParen + 1
            continue
          }
        }
      }
    }

    // Strong: **text** or __text__ (skipping inline code spans so backticks take precedence)
    if ((input[i] === '*' && input[i + 1] === '*') || (input[i] === '_' && input[i + 1] === '_')) {
      const marker = input.slice(i, i + 2) as '**' | '__'
      const closeIndex = findStrongEmphasisClose(input, i + 2, marker)
      if (closeIndex !== -1 && closeIndex > i + 2) {
        if (input[closeIndex + 2] === '{') {
          return fail('attribute_extension_rejected', 'Strong emphasis attribute extensions are not allowed in Markdown')
        }
        const inner = input.slice(i + 2, closeIndex)
        if (inner.trim().length > 0 && !inner.startsWith(' ') && !inner.endsWith(' ')) {
          const err = flushText()
          if (err) return err
          const childResult = parseInlineMarkdown(inner, options, depth + 1, nodeCounter, insideLink)
          if (!childResult.ok) return childResult
          nodeCounter.count++
          if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
            return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
          }
          nodes.push({ type: 'strong', children: childResult.nodes })
          i = closeIndex + 2
          continue
        }
      }
    }

    // Emphasis: *text* or _text_
    if ((input[i] === '*' && input[i + 1] !== '*') || (input[i] === '_' && input[i + 1] !== '_' && (i === 0 || /\s|\(/.test(input[i - 1]!)))) {
      const marker = input[i]!
      const closeIndex = findSingleEmphasisClose(input, i + 1, marker)
      if (closeIndex !== -1 && closeIndex > i + 1) {
        if (input[closeIndex + 1] === '{') {
          return fail('attribute_extension_rejected', 'Emphasis attribute extensions are not allowed in Markdown')
        }
        const inner = input.slice(i + 1, closeIndex)
        if (inner.trim().length > 0 && !inner.startsWith(' ') && !inner.endsWith(' ')) {
          const err = flushText()
          if (err) return err
          const childResult = parseInlineMarkdown(inner, options, depth + 1, nodeCounter, insideLink)
          if (!childResult.ok) return childResult
          nodeCounter.count++
          if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
            return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
          }
          nodes.push({ type: 'emphasis', children: childResult.nodes })
          i = closeIndex + 1
          continue
        }
      }
    }

    textBuffer += input[i]!
    i++
  }

  const endErr = flushText()
  if (endErr) return endErr
  return { ok: true, nodes }
}

function findMatchingBracket(input: string, openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < input.length; i++) {
    if (input[i] === '\\' && i + 1 < input.length && COMMONMARK_ESCAPABLE_RE.test(input[i + 1]!)) {
      i++
      continue
    }
    if (input[i] === '`') {
      let ticks = 1
      while (i + ticks < input.length && input[i + ticks] === '`') ticks++
      const end = findExactCodeSpanClose(input, i + ticks, ticks)
      if (end !== -1) {
        i = end + ticks - 1
        continue
      }
      i += ticks - 1
      continue
    }
    if (input[i] === '[') depth++
    else if (input[i] === ']') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findMatchingParen(input: string, openIndex: number): number {
  let depth = 0
  for (let i = openIndex; i < input.length; i++) {
    if (input[i] === '(') depth++
    else if (input[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findExactCodeSpanClose(input: string, start: number, ticks: number): number {
  let pos = start
  while (pos < input.length) {
    if (input[pos] === '`') {
      let runLen = 1
      while (pos + runLen < input.length && input[pos + runLen] === '`') runLen++
      if (runLen === ticks) return pos
      pos += runLen
      continue
    }
    pos++
  }
  return -1
}

function findStrongEmphasisClose(input: string, start: number, marker: '**' | '__'): number {
  const ch = marker[0]!
  for (let i = start; i < input.length - 1; i++) {
    if (input[i] === '\\' && i + 1 < input.length && COMMONMARK_ESCAPABLE_RE.test(input[i + 1]!)) {
      i++
      continue
    }
    if (input[i] === '`') {
      let ticks = 1
      while (i + ticks < input.length && input[i + ticks] === '`') ticks++
      const end = findExactCodeSpanClose(input, i + ticks, ticks)
      if (end !== -1) {
        i = end + ticks - 1
        continue
      }
      i += ticks - 1
      continue
    }
    if (input[i] === ch && input[i + 1] === ch) {
      return i
    }
  }
  return -1
}

function findSingleEmphasisClose(input: string, start: number, marker: string): number {
  for (let i = start; i < input.length; i++) {
    if (input[i] === '\\' && i + 1 < input.length && COMMONMARK_ESCAPABLE_RE.test(input[i + 1]!)) {
      i++
      continue
    }
    if (input[i] === '`') {
      let ticks = 1
      while (i + ticks < input.length && input[i + ticks] === '`') ticks++
      const end = findExactCodeSpanClose(input, i + ticks, ticks)
      if (end !== -1) {
        i = end + ticks - 1
        continue
      }
      i += ticks - 1
      continue
    }
    if (input[i] === marker && input[i - 1] !== marker && input[i + 1] !== marker) {
      if (marker === '_' && i + 1 < input.length && /[a-zA-Z0-9]/.test(input[i + 1]!)) continue
      return i
    }
  }
  return -1
}

function isEscapedAt(input: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && input[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function splitTableRow(
  line: string,
  allowSingleCellWithoutPipe = false,
): { cells: string[], pipeCrossesCodeSpan: boolean } | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  if (!trimmed.includes('|')) {
    return allowSingleCellWithoutPipe ? { cells: [trimmed], pipeCrossesCodeSpan: false } : null
  }

  // Collect positions of all unescaped pipes while flagging any pipe crossing a backtick code span.
  const codeSpanRanges: Array<{ start: number, end: number }> = []
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && i + 1 < trimmed.length && COMMONMARK_ESCAPABLE_RE.test(trimmed[i + 1]!)) {
      i++
      continue
    }
    if (trimmed[i] === '`') {
      let ticks = 1
      while (i + ticks < trimmed.length && trimmed[i + ticks] === '`') ticks++
      const closeIndex = findExactCodeSpanClose(trimmed, i + ticks, ticks)
      if (closeIndex !== -1) {
        codeSpanRanges.push({ start: i, end: closeIndex + ticks })
        i = closeIndex + ticks - 1
      }
      else {
        i += ticks - 1
      }
    }
  }

  let start = 0
  let end = trimmed.length
  if (trimmed[0] === '|') start = 1
  if (end > start && trimmed[end - 1] === '|' && !isEscapedAt(trimmed, end - 1)) end--

  const cells: string[] = []
  let current = ''
  let pipeCrossesCodeSpan = false
  let sawUnescapedPipe = start === 1 || end < trimmed.length

  for (let i = start; i < end; i++) {
    if (trimmed[i] === '|' && !isEscapedAt(trimmed, i)) {
      sawUnescapedPipe = true
      if (codeSpanRanges.some(range => i > range.start && i < range.end)) {
        pipeCrossesCodeSpan = true
      }
      cells.push(current.trim())
      current = ''
      continue
    }
    current += trimmed[i]!
  }
  if (!sawUnescapedPipe) {
    return allowSingleCellWithoutPipe ? { cells: [trimmed], pipeCrossesCodeSpan: false } : null
  }
  cells.push(current.trim())
  return cells.length >= 1 ? { cells, pipeCrossesCodeSpan } : null
}

function parseTableSeparator(
  line: string,
  expectedCols?: number,
  allowSingleCellWithoutPipe = false,
): Array<'left' | 'center' | 'right' | null> | null {
  if (/^(?: {4,}| *\t)/.test(line)) return null
  const parsed = splitTableRow(line, allowSingleCellWithoutPipe)
  if (!parsed || parsed.pipeCrossesCodeSpan) return null
  const { cells } = parsed
  if (expectedCols !== undefined && cells.length !== expectedCols) return null
  // When no unescaped pipe is present in the separator (single-cell delimiter row), require
  // at least one alignment colon (`:-`, `-:`, `:-:`) so bare `-` / `---` falls through to
  // Setext H2 rejection, matching CommonMark / @nuxtjs/mdc/runtime precedence.
  const hasUnescapedPipe = splitTableRow(line, false) !== null
  const aligns: Array<'left' | 'center' | 'right' | null> = []
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null
    const left = cell.startsWith(':')
    const right = cell.endsWith(':')
    if (!hasUnescapedPipe && !left && !right) return null
    aligns.push(left && right ? 'center' : left ? 'left' : right ? 'right' : null)
  }
  return aligns
}

function isTableInterruptingLine(line: string): boolean {
  if (!line.trim()) return true
  if (/^(?: {4,}| *\t)/.test(line)) return true
  if (MDC_BLOCK_DIRECTIVE_RE.test(line) || MDC_CONTAINER_DIRECTIVE_MULTILINE_RE.test(line) || MDC_SLOT_RE.test(line)) return true
  if (LINK_REF_DEF_RE.test(line)) return true
  if (/^ {0,3}(?:`{3,}|~{3,}|#{1,6}(?:\s|$)|> ?|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|<[a-zA-Z!/?])/.test(line)) return true
  if (/^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line)) return true
  return false
}

function detectTableStart(
  headerLine: string,
  sepLine: string,
): { kind: 'valid', headerCells: string[], aligns: Array<'left' | 'center' | 'right' | null>, pipeCrossesCodeSpan: boolean }
  | { kind: 'invalid_pipe_cross' }
  | null {
  if (isTableInterruptingLine(headerLine)) return null
  const headerParsed = splitTableRow(headerLine, false)
  if (headerParsed) {
    const aligns = parseTableSeparator(sepLine, headerParsed.cells.length, headerParsed.cells.length === 1)
    if (aligns) {
      return {
        kind: 'valid',
        headerCells: headerParsed.cells,
        aligns,
        pipeCrossesCodeSpan: headerParsed.pipeCrossesCodeSpan,
      }
    }
    if (headerParsed.pipeCrossesCodeSpan && parseTableSeparator(sepLine, undefined, true) !== null) {
      return { kind: 'invalid_pipe_cross' }
    }
    return null
  }
  // 1-column GFM table with pipe-less header and piped delimiter row (e.g. "Header\n| - |").
  const singleColAligns = parseTableSeparator(sepLine, 1, false)
  if (singleColAligns) {
    return {
      kind: 'valid',
      headerCells: [headerLine.trim()],
      aligns: singleColAligns,
      pipeCrossesCodeSpan: false,
    }
  }
  return null
}

function normalizeHighlightLanguage(raw: string): LearnRichHighlightLanguage {
  const lower = raw.toLowerCase()
  if (!lower || lower === 'mermaid') return 'plaintext'
  return HIGHLIGHT_LANGUAGE_SET.has(lower) ? (lower as LearnRichHighlightLanguage) : 'plaintext'
}

function parseBlockMarkdown(
  lines: readonly string[],
  options: LearnLinkValidationOptions,
  depth: number,
  nodeCounter: { count: number },
): { ok: true, nodes: LearnMarkdownBlockNode[] } | LearnRichValidationFailure {
  if (depth > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
    return fail('markdown_depth_exceeded', 'Markdown tree exceeds the maximum allowed depth')
  }
  const nodes: LearnMarkdownBlockNode[] = []
  let i = 0

  const bumpNode = (): LearnRichValidationFailure | null => {
    nodeCounter.count++
    if (nodeCounter.count > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
      return fail('markdown_node_limit_exceeded', 'Markdown tree exceeds the maximum allowed node count')
    }
    return null
  }

  while (i < lines.length) {
    const rawLine = lines[i]!
    const trimmed = rawLine.trim()
    if (!trimmed) {
      i++
      continue
    }

    // Reject 4+ space indented code blocks, 1..3 spaces + tab (column 4), and indented fences (CommonMark §2.2/§4.4)
    if (/^(?: {4,}| *\t)/.test(rawLine)) {
      return fail('unsupported_markdown_node', 'Indented code blocks and 4-space indented fences are not allowed in Markdown')
    }

    // Reject MDC block/leaf directives and named slots (:component, ::component, :::, #slot)
    if (MDC_BLOCK_DIRECTIVE_RE.test(rawLine) || MDC_SLOT_RE.test(rawLine)) {
      return fail('mdc_directive_rejected', 'MDC directives and named slots are not allowed in Markdown')
    }

    // Reject reference-style link definitions (single-line or multiline)
    if (LINK_REF_DEF_RE.test(rawLine)) {
      return fail('unsafe_link', 'Reference-style link definitions are not allowed in Markdown')
    }

    // Fenced code block (``` or ~~~) with strictly 0..3 leading spaces per CommonMark §4.5
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(rawLine)
    if (fenceMatch) {
      const fenceChars = fenceMatch[1]!
      const fenceChar = fenceChars[0]!
      const fenceLen = fenceChars.length
      const infoRaw = fenceMatch[2]!.trim()
      if (infoRaw.length > LEARN_RICH_CONTENT_LIMITS.maxCodeFenceLanguageLength) {
        return fail('invalid_code_fence_meta', 'Code fence language exceeds its maximum length')
      }
      if (infoRaw.length > 0 && !/^[a-zA-Z0-9+#._-]+$/.test(infoRaw)) {
        return fail('invalid_code_fence_meta', 'Code fence metadata and attribute options are not allowed')
      }
      const codeLines: string[] = []
      let closed = false
      i++
      while (i < lines.length) {
        const candidate = lines[i]!
        const closeMatch = new RegExp(`^ {0,3}${fenceChar === '`' ? '`' : '~'}{${fenceLen},}[ \\t]*$`).test(candidate)
        if (closeMatch) {
          closed = true
          i++
          break
        }
        codeLines.push(candidate)
        i++
      }
      if (!closed) {
        return fail('unclosed_code_fence', 'Fenced code block must be closed')
      }
      const err = bumpNode()
      if (err) return err
      nodes.push({
        type: 'code',
        language: normalizeHighlightLanguage(infoRaw),
        value: codeLines.join('\n'),
      })
      continue
    }

    // Horizontal rule (---, ***, ___)
    if (/^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/.test(trimmed)) {
      const err = bumpNode()
      if (err) return err
      nodes.push({ type: 'thematicBreak' })
      i++
      continue
    }

    // ATX Headings: ONLY depth 3..6 (strictly below page h1 and section h2), rejecting empty headings
    if (/^#{1,2}(?:\s|$)/.test(trimmed)) {
      return fail('unsupported_heading_depth', 'Headings must be level 3 through 6 below page and section headings')
    }
    if (/^#{3,6}(?:\s+#*)?\s*$/.test(trimmed)) {
      return fail('invalid_text', 'Heading must contain nonblank text')
    }
    const headingMatch = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(trimmed)
    if (headingMatch) {
      const headingDepth = headingMatch[1]!.length
      if (headingDepth < 3 || headingDepth > 6) {
        return fail('unsupported_heading_depth', 'Headings must be level 3 through 6 below page and section headings')
      }
      const headingText = headingMatch[2]!
      const inlineResult = parseInlineMarkdown(headingText, options, depth + 1, nodeCounter)
      if (!inlineResult.ok) return inlineResult
      const err = bumpNode()
      if (err) return err
      nodes.push({ type: 'heading', depth: headingDepth as 3 | 4 | 5 | 6, children: inlineResult.nodes })
      i++
      continue
    }

    // Blockquote: strictly 0..3 leading spaces + optional single space per CommonMark §5.1 (so >\t leaves leading \t)
    if (/^ {0,3}> ?/.test(rawLine)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^ {0,3}> ?/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}> ?/, ''))
        i++
      }
      const inner = parseBlockMarkdown(quoteLines, options, depth + 1, nodeCounter)
      if (!inner.ok) return inner
      const err = bumpNode()
      if (err) return err
      nodes.push({ type: 'blockquote', children: inner.nodes })
      continue
    }

    // Simple Markdown table (header + separator + data rows, including 1-column GFM tables)
    if (i + 1 < lines.length) {
      const tableStart = detectTableStart(rawLine, lines[i + 1]!)
      if (tableStart?.kind === 'invalid_pipe_cross') {
        return fail('invalid_table', 'Table header pipe separators cannot cross inline code spans')
      }
      if (tableStart?.kind === 'valid') {
        if (tableStart.pipeCrossesCodeSpan) {
          return fail('invalid_table', 'Table pipe separators cannot cross inline code spans')
        }
        const { headerCells, aligns } = tableStart
        if (headerCells.length > LEARN_RICH_CONTENT_LIMITS.maxTableColumns) {
          return fail('invalid_table', 'Table exceeds maximum column count')
        }
        const headers: LearnMarkdownTableCellNode[] = []
        for (const cellText of headerCells) {
          const parsedCell = parseInlineMarkdown(cellText, options, depth + 2, nodeCounter)
          if (!parsedCell.ok) return parsedCell
          const err = bumpNode()
          if (err) return err
          headers.push({ type: 'tableCell', children: parsedCell.nodes })
        }
        i += 2
        const rows: LearnMarkdownTableCellNode[][] = []
        while (i < lines.length && !isTableInterruptingLine(lines[i]!)) {
          const rowParsed = splitTableRow(lines[i]!, headerCells.length === 1)
          if (!rowParsed || rowParsed.pipeCrossesCodeSpan) {
            return fail('invalid_table', 'Table row is malformed or contains a pipe crossing an inline code span')
          }
          const rowCells = rowParsed.cells
          if (rowCells.length !== headerCells.length) {
            return fail('invalid_table', 'Table row column count must match the header')
          }
          if (rows.length >= LEARN_RICH_CONTENT_LIMITS.maxTableRows) {
            return fail('invalid_table', 'Table exceeds maximum row count')
          }
          const builtRow: LearnMarkdownTableCellNode[] = []
          for (const cellText of rowCells) {
            const parsedCell = parseInlineMarkdown(cellText, options, depth + 2, nodeCounter)
            if (!parsedCell.ok) return parsedCell
            const err = bumpNode()
            if (err) return err
            builtRow.push({ type: 'tableCell', children: parsedCell.nodes })
          }
          rows.push(builtRow)
          i++
        }
        const err = bumpNode()
        if (err) return err
        nodes.push({ type: 'table', align: aligns, headers, rows })
        continue
      }
    }

    // Reject )-delimited ordered lists, blank-first-line markers, and tab/5+ space markers per CommonMark §5.2
    if (/^ {0,3}\d{1,9}\)(?:\s|$)/.test(rawLine)) {
      return fail('unsupported_markdown_node', 'Parenthesis-delimited ordered list markers are not allowed in Markdown')
    }
    if (/^ {0,3}(?:[-*+]|\d{1,9}[.)])\s*$/.test(rawLine)) {
      return fail('unsupported_markdown_node', 'Blank-first-line list markers are not allowed in Markdown')
    }
    if (/^ {0,3}(?:[-*+]|\d{1,9}[.)])(?: *\t| {5,})/.test(rawLine)) {
      return fail('unsupported_markdown_node', 'Tab-separated or over-indented list item markers are not allowed in Markdown')
    }

    // Ordered or unordered list with exact CommonMark §5.2 marker width (1..9 digits, 1..4 spaces after marker)
    const unorderedMatch = /^( {0,3})([-*+])( {1,4})(.*)$/.exec(rawLine)
    const orderedMatch = /^( {0,3})(\d{1,9})\.( {1,4})(.*)$/.exec(rawLine)
    if (unorderedMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch)
      const baseIndent = (orderedMatch ? orderedMatch[1]! : unorderedMatch![1]!).length
      const start = orderedMatch ? Number(orderedMatch[2]!) : undefined
      const items: LearnMarkdownListItemNode[] = []

      while (i < lines.length) {
        const current = lines[i]!
        if (!current.trim()) break
        if (
          /^ {0,3}\d{1,9}\)(?:\s|$)/.test(current)
          || /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?: *\t| {5,}|\s*$)/.test(current)
        ) {
          break
        }
        const uMatch = /^( {0,3})([-*+])( {1,4})(.*)$/.exec(current)
        const oMatch = /^( {0,3})(\d{1,9})\.( {1,4})(.*)$/.exec(current)
        const match = ordered ? oMatch : uMatch
        if (!match || match[1]!.length !== baseIndent) break
        const markerWidth = ordered
          ? oMatch![2]!.length + 1 + oMatch![3]!.length
          : uMatch![2]!.length + uMatch![3]!.length
        const firstLine = ordered ? oMatch![4]! : uMatch![4]!
        const itemLines = [firstLine]
        i++
        while (i < lines.length) {
          const next = lines[i]!
          if (!next.trim()) break
          if (/^ *\t/.test(next)) {
            return fail('unsupported_markdown_node', 'Tab-indented list continuations are not allowed in Markdown')
          }
          const nextIndent = next.length - next.trimStart().length
          const requiredIndent = baseIndent + markerWidth
          if (nextIndent >= requiredIndent) {
            itemLines.push(next.slice(requiredIndent))
            i++
          }
          else {
            break
          }
        }
        const itemBlocks = parseBlockMarkdown(itemLines, options, depth + 2, nodeCounter)
        if (!itemBlocks.ok) return itemBlocks
        const itemErr = bumpNode()
        if (itemErr) return itemErr
        items.push({ type: 'listItem', children: itemBlocks.nodes })
      }
      const listErr = bumpNode()
      if (listErr) return listErr
      nodes.push(ordered ? { type: 'list', ordered: true, start, children: items } : { type: 'list', ordered: false, children: items })
      continue
    }

    // Paragraph (reject Setext heading underlines === or --- indented 0..3 spaces immediately under text)
    const paragraphLines: string[] = [rawLine]
    i++
    while (i < lines.length) {
      const next = lines[i]!
      const nextTrimmed = next.trim()
      if (!nextTrimmed) break
      if (/^ {0,3}=+\s*$/.test(next)) {
        return fail('unsupported_heading_depth', 'Setext level-1 headings are not allowed')
      }
      if (/^ {0,3}-+\s*$/.test(next)) {
        return fail('unsupported_heading_depth', 'Setext level-2 headings are not allowed')
      }
      if (MDC_BLOCK_DIRECTIVE_RE.test(next) || MDC_CONTAINER_DIRECTIVE_MULTILINE_RE.test(next) || MDC_SLOT_RE.test(next)) {
        return fail('mdc_directive_rejected', 'MDC directives and named slots are not allowed in Markdown')
      }
      if (LINK_REF_DEF_RE.test(next)) {
        return fail('unsafe_link', 'Reference-style link definitions are not allowed in Markdown')
      }
      if (
        /^ {0,3}(?:`{3,}|~{3,}|:[a-zA-Z:]|#{1,6}(?:\s|$)|>\s?|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|<[a-zA-Z!/?])/.test(next)
        || /^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(next)
      ) {
        break
      }
      if (i + 1 < lines.length && detectTableStart(next, lines[i + 1]!) !== null) {
        break
      }
      paragraphLines.push(next)
      i++
    }
    const paragraphText = paragraphLines.join('\n')
    const inlineResult = parseInlineMarkdown(paragraphText, options, depth + 1, nodeCounter)
    if (!inlineResult.ok) return inlineResult
    const err = bumpNode()
    if (err) return err
    nodes.push({ type: 'paragraph', children: inlineResult.nodes })
  }

  return { ok: true, nodes }
}

export function parseAndValidateLearnMarkdown(
  source: unknown,
  options: LearnLinkValidationOptions = {},
): { ok: true, ast: LearnMarkdownRootNode, canonicalSource: string } | LearnRichValidationFailure {
  if (typeof source !== 'string') {
    return fail('invalid_text', 'Markdown source must be a string')
  }
  const canonicalSource = normalizeLineEndings(source)
  if (!canonicalSource.trim()) {
    return fail('invalid_text', 'Markdown source must be nonblank')
  }
  const safety = checkTextSafety(canonicalSource, 'Markdown source')
  if (safety) return safety

  const lines = canonicalSource.split('\n')
  // Reject YAML frontmatter at start of document
  if (lines[0]?.trim() === '---') {
    for (let j = 1; j < lines.length; j++) {
      const line = lines[j]!.trim()
      if (line === '---' || line === '...') {
        return fail('frontmatter_rejected', 'YAML frontmatter is not allowed in Markdown segments')
      }
      if (line.length > 0 && /^[a-zA-Z0-9_-]+\s*:/.test(line)) {
        return fail('frontmatter_rejected', 'YAML frontmatter is not allowed in Markdown segments')
      }
    }
  }

  const nodeCounter = { count: 1 } // root counts as 1
  const blocks = parseBlockMarkdown(lines, options, 1, nodeCounter)
  if (!blocks.ok) return blocks

  const ast: LearnMarkdownRootNode = { type: 'root', children: blocks.nodes }
  const astCheck = validateLearnMarkdownAst(ast, options)
  if (!astCheck.ok) return astCheck
  return { ok: true, ast: astCheck.value, canonicalSource }
}

export function validateLearnMarkdownAst(
  input: unknown,
  options: LearnLinkValidationOptions = {},
): { ok: true, value: LearnMarkdownRootNode, nodeCount: number, maxDepth: number } | LearnRichValidationFailure {
  if (!isPlainObject(input) || input.type !== 'root' || !hasExactKeys(input, ['type', 'children']) || !Array.isArray(input.children)) {
    return fail('unsupported_markdown_node', 'Markdown AST root must be a closed root node')
  }

  let nodeCount = 0
  let maxDepth = 0

  const visitInline = (node: unknown, depth: number, insideLink = false): { ok: true, value: LearnMarkdownInlineNode } | LearnRichValidationFailure => {
    if (depth > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
      return fail('markdown_depth_exceeded', 'Markdown AST exceeds maximum depth')
    }
    nodeCount++
    maxDepth = Math.max(maxDepth, depth)
    if (nodeCount > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
      return fail('markdown_node_limit_exceeded', 'Markdown AST exceeds maximum node count')
    }
    if (!isPlainObject(node) || typeof node.type !== 'string') {
      return fail('unsupported_markdown_node', 'Markdown inline node must be a plain object')
    }

    switch (node.type) {
      case 'text': {
        if (!hasExactKeys(node, ['type', 'value']) || typeof node.value !== 'string') {
          return fail('unsupported_markdown_node', 'Invalid Markdown text node')
        }
        const safety = checkTextSafety(node.value, 'Markdown text node')
        if (safety) return safety
        const sec = scanNonCodeMarkdownSecurity(node.value)
        if (sec) return sec
        return { ok: true, value: { type: 'text', value: node.value } }
      }
      case 'break': {
        if (!hasExactKeys(node, ['type'])) return fail('unsupported_markdown_node', 'Invalid Markdown break node')
        return { ok: true, value: { type: 'break' } }
      }
      case 'inlineCode': {
        if (!hasExactKeys(node, ['type', 'value']) || typeof node.value !== 'string') {
          return fail('unsupported_markdown_node', 'Invalid Markdown inlineCode node')
        }
        const safety = checkTextSafety(node.value, 'Markdown inlineCode node')
        if (safety) return safety
        return { ok: true, value: { type: 'inlineCode', value: node.value } }
      }
      case 'emphasis':
      case 'strong': {
        if (!hasExactKeys(node, ['type', 'children']) || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', `Invalid Markdown ${node.type} node`)
        }
        const children: LearnMarkdownInlineNode[] = []
        for (const child of node.children) {
          const checked = visitInline(child, depth + 1, insideLink)
          if (!checked.ok) return checked
          children.push(checked.value)
        }
        return { ok: true, value: { type: node.type, children } }
      }
      case 'link': {
        if (insideLink) {
          return fail('malformed_link', 'Nested links are not allowed in Markdown')
        }
        if (!hasExactKeys(node, ['type', 'url', 'children']) || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', 'Invalid Markdown link node')
        }
        const linkCheck = validateLearnLink(node.url, options)
        if (!linkCheck.ok) return linkCheck
        const children: LearnMarkdownInlineNode[] = []
        for (const child of node.children) {
          const checked = visitInline(child, depth + 1, true)
          if (!checked.ok) return checked
          children.push(checked.value)
        }
        if (children.length === 0) return fail('malformed_link', 'Markdown link must contain label children')
        return { ok: true, value: { type: 'link', url: linkCheck.url, children } }
      }
      default:
        return fail('unsupported_markdown_node', `Unsupported Markdown inline node type: ${node.type}`)
    }
  }

  const visitTableCell = (node: unknown, depth: number): { ok: true, value: LearnMarkdownTableCellNode } | LearnRichValidationFailure => {
    if (depth > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
      return fail('markdown_depth_exceeded', 'Markdown AST exceeds maximum depth')
    }
    nodeCount++
    maxDepth = Math.max(maxDepth, depth)
    if (nodeCount > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
      return fail('markdown_node_limit_exceeded', 'Markdown AST exceeds maximum node count')
    }
    if (!isPlainObject(node) || node.type !== 'tableCell' || !hasExactKeys(node, ['type', 'children']) || !Array.isArray(node.children)) {
      return fail('invalid_table', 'Invalid Markdown tableCell node')
    }
    const children: LearnMarkdownInlineNode[] = []
    for (const child of node.children) {
      const checked = visitInline(child, depth + 1)
      if (!checked.ok) return checked
      children.push(checked.value)
    }
    return { ok: true, value: { type: 'tableCell', children } }
  }

  const visitBlock = (node: unknown, depth: number): { ok: true, value: LearnMarkdownBlockNode } | LearnRichValidationFailure => {
    if (depth > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
      return fail('markdown_depth_exceeded', 'Markdown AST exceeds maximum depth')
    }
    nodeCount++
    maxDepth = Math.max(maxDepth, depth)
    if (nodeCount > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
      return fail('markdown_node_limit_exceeded', 'Markdown AST exceeds maximum node count')
    }
    if (!isPlainObject(node) || typeof node.type !== 'string') {
      return fail('unsupported_markdown_node', 'Markdown block node must be a plain object')
    }

    switch (node.type) {
      case 'paragraph': {
        if (!hasExactKeys(node, ['type', 'children']) || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', 'Invalid Markdown paragraph node')
        }
        const children: LearnMarkdownInlineNode[] = []
        for (const child of node.children) {
          const checked = visitInline(child, depth + 1)
          if (!checked.ok) return checked
          children.push(checked.value)
        }
        return { ok: true, value: { type: 'paragraph', children } }
      }
      case 'heading': {
        if (!hasExactKeys(node, ['type', 'depth', 'children']) || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', 'Invalid Markdown heading node')
        }
        if (node.depth !== 3 && node.depth !== 4 && node.depth !== 5 && node.depth !== 6) {
          return fail('unsupported_heading_depth', 'Markdown heading depth must be 3 through 6')
        }
        const children: LearnMarkdownInlineNode[] = []
        for (const child of node.children) {
          const checked = visitInline(child, depth + 1)
          if (!checked.ok) return checked
          children.push(checked.value)
        }
        return { ok: true, value: { type: 'heading', depth: node.depth, children } }
      }
      case 'code': {
        if (!hasExactKeys(node, ['type', 'language', 'value']) || typeof node.language !== 'string' || typeof node.value !== 'string') {
          return fail('unsupported_markdown_node', 'Invalid Markdown code node')
        }
        if (!HIGHLIGHT_LANGUAGE_SET.has(node.language)) {
          return fail('invalid_code_fence_meta', `Unsupported code block language: ${node.language}`)
        }
        const safety = checkTextSafety(node.value, 'Markdown code node')
        if (safety) return safety
        return { ok: true, value: { type: 'code', language: node.language as LearnRichHighlightLanguage, value: node.value } }
      }
      case 'thematicBreak': {
        if (!hasExactKeys(node, ['type'])) return fail('unsupported_markdown_node', 'Invalid thematicBreak node')
        return { ok: true, value: { type: 'thematicBreak' } }
      }
      case 'blockquote': {
        if (!hasExactKeys(node, ['type', 'children']) || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', 'Invalid blockquote node')
        }
        const children: LearnMarkdownBlockNode[] = []
        for (const child of node.children) {
          const checked = visitBlock(child, depth + 1)
          if (!checked.ok) return checked
          children.push(checked.value)
        }
        return { ok: true, value: { type: 'blockquote', children } }
      }
      case 'list': {
        if (!hasExactKeys(node, ['type', 'ordered', 'children'], ['start']) || typeof node.ordered !== 'boolean' || !Array.isArray(node.children)) {
          return fail('unsupported_markdown_node', 'Invalid list node')
        }
        if (node.start !== undefined && (!node.ordered || !Number.isSafeInteger(node.start) || (node.start as number) < 0)) {
          return fail('unsupported_markdown_node', 'Invalid ordered list start')
        }
        const children: LearnMarkdownListItemNode[] = []
        for (const item of node.children) {
          if (depth + 1 > LEARN_RICH_CONTENT_LIMITS.maxMarkdownDepth) {
            return fail('markdown_depth_exceeded', 'Markdown AST exceeds maximum depth')
          }
          nodeCount++
          maxDepth = Math.max(maxDepth, depth + 1)
          if (nodeCount > LEARN_RICH_CONTENT_LIMITS.maxMarkdownNodes) {
            return fail('markdown_node_limit_exceeded', 'Markdown AST exceeds maximum node count')
          }
          if (!isPlainObject(item) || item.type !== 'listItem' || !hasExactKeys(item, ['type', 'children']) || !Array.isArray(item.children)) {
            return fail('unsupported_markdown_node', 'Invalid listItem node')
          }
          const itemBlocks: LearnMarkdownBlockNode[] = []
          for (const child of item.children) {
            const checked = visitBlock(child, depth + 2)
            if (!checked.ok) return checked
            itemBlocks.push(checked.value)
          }
          children.push({ type: 'listItem', children: itemBlocks })
        }
        return {
          ok: true,
          value: node.ordered && node.start !== undefined
            ? { type: 'list', ordered: true, start: node.start as number, children }
            : { type: 'list', ordered: node.ordered, children },
        }
      }
      case 'table': {
        if (!hasExactKeys(node, ['type', 'align', 'headers', 'rows']) || !Array.isArray(node.align) || !Array.isArray(node.headers) || !Array.isArray(node.rows)) {
          return fail('invalid_table', 'Invalid table node')
        }
        const colCount = node.headers.length
        if (colCount < 1 || colCount > LEARN_RICH_CONTENT_LIMITS.maxTableColumns || node.align.length !== colCount) {
          return fail('invalid_table', 'Invalid table column specification')
        }
        if (node.rows.length > LEARN_RICH_CONTENT_LIMITS.maxTableRows) {
          return fail('invalid_table', 'Table exceeds maximum row count')
        }
        const align = node.align.map(entry => (entry === 'left' || entry === 'center' || entry === 'right' || entry === null) ? entry : undefined)
        if (align.some(entry => entry === undefined)) {
          return fail('invalid_table', 'Invalid table column alignment')
        }
        const headers: LearnMarkdownTableCellNode[] = []
        for (const header of node.headers) {
          const checked = visitTableCell(header, depth + 1)
          if (!checked.ok) return checked
          headers.push(checked.value)
        }
        const rows: LearnMarkdownTableCellNode[][] = []
        for (const row of node.rows) {
          if (!Array.isArray(row) || row.length !== colCount) {
            return fail('invalid_table', 'Table row width does not match header')
          }
          const builtRow: LearnMarkdownTableCellNode[] = []
          for (const cell of row) {
            const checked = visitTableCell(cell, depth + 1)
            if (!checked.ok) return checked
            builtRow.push(checked.value)
          }
          rows.push(builtRow)
        }
        return { ok: true, value: { type: 'table', align: align as Array<'left' | 'center' | 'right' | null>, headers, rows } }
      }
      default:
        return fail('unsupported_markdown_node', `Unsupported Markdown block node type: ${node.type}`)
    }
  }

  nodeCount = 1
  const children: LearnMarkdownBlockNode[] = []
  for (const child of input.children) {
    const checked = visitBlock(child, 1)
    if (!checked.ok) return checked
    children.push(checked.value)
  }

  return { ok: true, value: { type: 'root', children }, nodeCount, maxDepth }
}

const MERMAID_ALWAYS_FORBIDDEN_RE = /(?:%%\{|^\s*---|:::|\bfa[bsrld]?:|\bfa[a-z]*:fa-|https?:\/\/|javascript:|vbscript:|data:|file:|blob:|url\s*\(|@import|<[a-zA-Z!/?]|&(?:#\d+|#x[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{1,31};)|"`|`"|@@)/i
const MERMAID_FORBIDDEN_STATEMENT_RE = /^(?:click|href|linkStyle|classDef|class|style|callback|call|accTitle|accDescr)(?:\s|:|$)/i
const MERMAID_CONNECTOR_TOKEN_RE = /(?:---|~~~|-->|-\.->|==>|[ox]--[ox])/
// Forbids consecutive hyphens (`--`) and trailing hyphens so connectors like `a---b`, `a--oB`,
// and `a--xB` can never be smuggled inside a single Mermaid identifier.
const MERMAID_ID_RE = /^(?:[A-Za-z](?:[A-Za-z0-9_]|-(?!-)){0,46}[A-Za-z0-9_]|[A-Za-z])$/
const MERMAID_PLAIN_LABEL_RE = /^[^<>`{}[\]|;\\()"&]+$/

function isSafeMermaidLabel(label: string): boolean {
  const trimmed = label.trim()
  return trimmed.length > 0
    && trimmed.length <= 160
    && MERMAID_PLAIN_LABEL_RE.test(trimmed)
    && !MERMAID_ALWAYS_FORBIDDEN_RE.test(trimmed)
    && !MERMAID_CONNECTOR_TOKEN_RE.test(trimmed)
}

function parseFlowchartNodeExpr(expr: string): { id: string } | null {
  const trimmed = expr.trim()
  if (!trimmed) return null
  if (MERMAID_ID_RE.test(trimmed)) return { id: trimmed }

  // Allow plain static node shapes with strict non-overlapping delimiters:
  // id[Label], id(Label), id([Label]), id{Label}, id((Label)), id[[Label]]
  const match = /^([A-Za-z][A-Za-z0-9_-]{0,47})\s*(?:\[\[([^\]]+)\]\]|\(\[([^\]]+)\]\)|\(\(([^)]+)\)\)|\[([^\]]+)\]|\(([^)]+)\)|\{([^}]+)\})$/.exec(trimmed)
  if (!match) return null
  const id = match[1]!
  if (!MERMAID_ID_RE.test(id)) return null
  const rawLabel = (match[2] ?? match[3] ?? match[4] ?? match[5] ?? match[6] ?? match[7] ?? '').trim()
  const unquoted = rawLabel.length >= 2 && rawLabel.startsWith('"') && rawLabel.endsWith('"')
    ? rawLabel.slice(1, -1).trim()
    : rawLabel
  if (!isSafeMermaidLabel(unquoted)) return null
  return { id }
}

function parseFlowchartEdgeLine(line: string): { leftId: string, rightId: string } | null {
  // Connectors: --> |label|, ---, -.->, ==>, -- label -->, -->
  const labeledPipeMatch = /^(.+?)\s+(?:-->|---|-\.->|==>)\s*\|([^|]+)\|\s*(.+)$/.exec(line)
  if (labeledPipeMatch) {
    const left = parseFlowchartNodeExpr(labeledPipeMatch[1]!)
    const label = labeledPipeMatch[2]!
    const right = parseFlowchartNodeExpr(labeledPipeMatch[3]!)
    if (left && right && isSafeMermaidLabel(label)) return { leftId: left.id, rightId: right.id }
    return null
  }

  const inlineLabelMatch = /^(.+?)\s+--\s+([^->|]+?)\s+-->\s*(.+)$/.exec(line)
  if (inlineLabelMatch) {
    const left = parseFlowchartNodeExpr(inlineLabelMatch[1]!)
    const label = inlineLabelMatch[2]!
    const right = parseFlowchartNodeExpr(inlineLabelMatch[3]!)
    if (left && right && isSafeMermaidLabel(label)) return { leftId: left.id, rightId: right.id }
    return null
  }

  const plainConnectorMatch = /^(.+?)\s+(?:-->|---|-\.->|==>)\s+(.+)$/.exec(line)
  if (plainConnectorMatch) {
    const left = parseFlowchartNodeExpr(plainConnectorMatch[1]!)
    const right = parseFlowchartNodeExpr(plainConnectorMatch[2]!)
    if (left && right) return { leftId: left.id, rightId: right.id }
    return null
  }

  return null
}

export function validateLearnMermaid(source: unknown, description?: unknown): LearnMermaidValidationResult {
  if (typeof source !== 'string') {
    return fail('invalid_text', 'Mermaid source must be a string')
  }
  const canonicalSource = normalizeLineEndings(source)
  if (!canonicalSource.trim()) {
    return fail('invalid_text', 'Mermaid source must be nonblank')
  }
  if (canonicalSource.length > LEARN_RICH_CONTENT_LIMITS.maxMermaidSourceCodeUnits) {
    return fail('mermaid_source_too_large', 'Mermaid source exceeds 2,000 code units')
  }
  const sourceSafety = checkTextSafety(canonicalSource, 'Mermaid source')
  if (sourceSafety) return sourceSafety

  let canonicalDescription: string | undefined
  if (description !== undefined) {
    if (typeof description !== 'string' || !description.trim()) {
      return fail('missing_mermaid_description', 'Mermaid diagram requires a nonblank accessible description')
    }
    canonicalDescription = normalizeLineEndings(description).trim()
    if (canonicalDescription.length > LEARN_RICH_CONTENT_LIMITS.maxMermaidDescriptionCodeUnits) {
      return fail('mermaid_description_too_large', 'Mermaid description exceeds 1,000 code units')
    }
    const descSafety = checkTextSafety(canonicalDescription, 'Mermaid description')
    if (descSafety) return descSafety
    if (HTML_TAG_RE.test(canonicalDescription)) {
      return fail('raw_html_rejected', 'Mermaid description cannot contain raw HTML')
    }
  }

  const rawLines = canonicalSource.split('\n')
  const nonEmptyLines: string[] = []
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue
    if (trimmed.startsWith('%%{') || trimmed.includes('%%{')) {
      return fail('mermaid_directive_rejected', 'Mermaid init/config directives are rejected')
    }
    if (trimmed === '---') {
      return fail('mermaid_directive_rejected', 'Mermaid YAML frontmatter is rejected')
    }
    if (HTML_TAG_RE.test(trimmed) || MERMAID_ALWAYS_FORBIDDEN_RE.test(trimmed)) {
      return fail('mermaid_unsafe_syntax', 'Mermaid source contains disallowed styling, links, HTML, or directives')
    }
    if (trimmed.startsWith('%%')) continue
    if (MERMAID_FORBIDDEN_STATEMENT_RE.test(trimmed)) {
      return fail('mermaid_unsafe_syntax', 'Mermaid source contains disallowed styling, links, HTML, or directives')
    }
    nonEmptyLines.push(trimmed)
  }

  if (nonEmptyLines.length === 0) {
    return fail('invalid_text', 'Mermaid source contains no statements')
  }

  const header = nonEmptyLines[0]!
  const flowchartHeader = /^(?:flowchart|graph)\s+(TB|TD|BT|RL|LR)$/.exec(header)
  if (flowchartHeader) {
    const entities = new Set<string>()
    let edgeCount = 0
    let subgraphDepth = 0

    for (let i = 1; i < nonEmptyLines.length; i++) {
      const line = nonEmptyLines[i]!
      if (line === 'end') {
        if (subgraphDepth === 0) return fail('mermaid_unbalanced_block', 'Unexpected end statement in flowchart')
        subgraphDepth--
        continue
      }
      const subgraphMatch = /^subgraph\s+([A-Za-z][A-Za-z0-9_-]{0,47})(?:\s+\[([^\]]+)\])?$/.exec(line)
      if (subgraphMatch) {
        const subgraphId = subgraphMatch[1]!
        if (!MERMAID_ID_RE.test(subgraphId)) {
          return fail('unsupported_mermaid_statement', `Unsupported static flowchart statement: ${line.slice(0, 60)}`)
        }
        if (subgraphMatch[2] !== undefined && !isSafeMermaidLabel(subgraphMatch[2])) {
          return fail('mermaid_unsafe_syntax', 'Subgraph label contains disallowed characters')
        }
        entities.add(subgraphId)
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid diagram exceeds 32 entities')
        }
        subgraphDepth++
        if (subgraphDepth > LEARN_RICH_CONTENT_LIMITS.maxMermaidSubgraphDepth) {
          return fail('mermaid_unbalanced_block', 'Flowchart subgraph nesting exceeds maximum depth')
        }
        continue
      }
      const edge = parseFlowchartEdgeLine(line)
      if (edge) {
        entities.add(edge.leftId)
        entities.add(edge.rightId)
        edgeCount++
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid diagram exceeds 32 entities')
        }
        if (edgeCount > LEARN_RICH_CONTENT_LIMITS.maxMermaidEdges) {
          return fail('mermaid_edge_limit_exceeded', 'Mermaid diagram exceeds 64 edges')
        }
        continue
      }
      const standaloneNode = parseFlowchartNodeExpr(line)
      if (standaloneNode) {
        entities.add(standaloneNode.id)
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid diagram exceeds 32 entities')
        }
        continue
      }
      return fail('unsupported_mermaid_statement', `Unsupported static flowchart statement: ${line.slice(0, 60)}`)
    }

    if (subgraphDepth !== 0) {
      return fail('mermaid_unbalanced_block', 'Unclosed subgraph block in flowchart')
    }

    return {
      ok: true,
      value: {
        diagramType: 'flowchart',
        source: canonicalSource,
        ...(canonicalDescription === undefined ? {} : { description: canonicalDescription }),
        entityCount: entities.size,
        edgeCount,
      },
    }
  }

  if (header === 'sequenceDiagram') {
    const entities = new Set<string>()
    let edgeCount = 0
    const blockStack: Array<'alt' | 'opt' | 'loop'> = []

    for (let i = 1; i < nonEmptyLines.length; i++) {
      const line = nonEmptyLines[i]!
      if (line === 'end') {
        if (blockStack.length === 0) return fail('mermaid_unbalanced_block', 'Unexpected end in sequenceDiagram')
        blockStack.pop()
        continue
      }
      const participantMatch = /^(?:participant|actor)\s+([A-Za-z][A-Za-z0-9_-]{0,47})(?:\s+as\s+(.+))?$/.exec(line)
      if (participantMatch) {
        if (!MERMAID_ID_RE.test(participantMatch[1]!)) {
          return fail('unsupported_mermaid_statement', `Unsupported static sequence statement: ${line.slice(0, 60)}`)
        }
        if (participantMatch[2] !== undefined && !isSafeMermaidLabel(participantMatch[2])) {
          return fail('mermaid_unsafe_syntax', 'Participant label contains disallowed characters')
        }
        entities.add(participantMatch[1]!)
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid sequence diagram exceeds 32 participants')
        }
        continue
      }
      const blockMatch = /^(alt|opt|loop)\s+(.+)$/.exec(line)
      if (blockMatch) {
        if (!isSafeMermaidLabel(blockMatch[2]!)) {
          return fail('mermaid_unsafe_syntax', 'Sequence block label contains disallowed characters')
        }
        blockStack.push(blockMatch[1]! as 'alt' | 'opt' | 'loop')
        if (blockStack.length > LEARN_RICH_CONTENT_LIMITS.maxMermaidSubgraphDepth) {
          return fail('mermaid_unbalanced_block', 'Sequence diagram block nesting exceeds maximum depth')
        }
        continue
      }
      const elseMatch = /^else(?:\s+(.+))?$/.exec(line)
      if (elseMatch) {
        if (blockStack.at(-1) !== 'alt') {
          return fail('mermaid_unbalanced_block', 'Sequence else statement must appear inside an alt block')
        }
        if (elseMatch[1] !== undefined && !isSafeMermaidLabel(elseMatch[1])) {
          return fail('mermaid_unsafe_syntax', 'Sequence else label contains disallowed characters')
        }
        continue
      }
      const noteMatch = /^Note\s+(?:(left of|right of)\s+([A-Za-z][A-Za-z0-9_-]{0,47})|over\s+([A-Za-z][A-Za-z0-9_-]{0,47})(?:\s*,\s*([A-Za-z][A-Za-z0-9_-]{0,47}))?)\s*:\s*(.+)$/.exec(line)
      if (noteMatch) {
        const noteText = noteMatch[5]!
        if (!isSafeMermaidLabel(noteText)) {
          return fail('mermaid_unsafe_syntax', 'Sequence note contains disallowed characters')
        }
        const firstId = noteMatch[2] ?? noteMatch[3]!
        if (!MERMAID_ID_RE.test(firstId) || (noteMatch[4] !== undefined && !MERMAID_ID_RE.test(noteMatch[4]))) {
          return fail('unsupported_mermaid_statement', `Unsupported static sequence statement: ${line.slice(0, 60)}`)
        }
        entities.add(firstId)
        if (noteMatch[4]) entities.add(noteMatch[4])
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid sequence diagram exceeds 32 participants')
        }
        continue
      }
      const messageMatch = /^([A-Za-z][A-Za-z0-9_-]{0,47})\s*(?:->>|-->>|->|-->|-x|--x|-\)|--\))\s*([A-Za-z][A-Za-z0-9_-]{0,47})\s*:\s*(.+)$/.exec(line)
      if (messageMatch) {
        const fromId = messageMatch[1]!
        const toId = messageMatch[2]!
        if (!MERMAID_ID_RE.test(fromId) || !MERMAID_ID_RE.test(toId)) {
          return fail('unsupported_mermaid_statement', `Unsupported static sequence statement: ${line.slice(0, 60)}`)
        }
        const msgText = messageMatch[3]!
        if (!isSafeMermaidLabel(msgText)) {
          return fail('mermaid_unsafe_syntax', 'Sequence message contains disallowed characters')
        }
        entities.add(fromId)
        entities.add(toId)
        edgeCount++
        if (entities.size > LEARN_RICH_CONTENT_LIMITS.maxMermaidEntities) {
          return fail('mermaid_entity_limit_exceeded', 'Mermaid sequence diagram exceeds 32 participants')
        }
        if (edgeCount > LEARN_RICH_CONTENT_LIMITS.maxMermaidEdges) {
          return fail('mermaid_edge_limit_exceeded', 'Mermaid sequence diagram exceeds 64 messages')
        }
        continue
      }
      return fail('unsupported_mermaid_statement', `Unsupported static sequence statement: ${line.slice(0, 60)}`)
    }

    if (blockStack.length !== 0) {
      return fail('mermaid_unbalanced_block', 'Unclosed block in sequenceDiagram')
    }

    return {
      ok: true,
      value: {
        diagramType: 'sequenceDiagram',
        source: canonicalSource,
        ...(canonicalDescription === undefined ? {} : { description: canonicalDescription }),
        entityCount: entities.size,
        edgeCount,
      },
    }
  }

  return fail('unsupported_mermaid_diagram', 'Only static flowchart/graph and sequenceDiagram Mermaid families are allowed')
}

function validateSegmentClaimOrders(
  raw: unknown,
  allowedSet: ReadonlySet<number> | null,
): { ok: true, value: number[] } | LearnRichValidationFailure {
  if (!Array.isArray(raw)) {
    return fail('invalid_claim_orders', 'Segment claimOrders must be an array')
  }
  if (raw.length > LEARN_RICH_CONTENT_LIMITS.maxClaimOrdersPerSegment) {
    return fail('invalid_claim_orders', 'Segment exceeds maximum of 8 claim references')
  }
  const seen = new Set<number>()
  const orders: number[] = []
  for (const item of raw) {
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0 || item > LEARN_RICH_CONTENT_LIMITS.maxClaimOrderValue) {
      return fail('invalid_claim_orders', 'Segment claim order must be a safe integer in 0..31')
    }
    if (seen.has(item)) {
      return fail('invalid_claim_orders', 'Segment claim references must be unique')
    }
    if (allowedSet && !allowedSet.has(item)) {
      return fail('invalid_claim_orders', `Segment references claim ${item} outside its enclosing authorized surface`)
    }
    seen.add(item)
    orders.push(item)
  }
  return { ok: true, value: orders }
}

export function validateLearnRichContent(
  input: unknown,
  options: LearnRichContentValidationOptions = {},
): LearnRichContentValidationResult {
  if (!isPlainObject(input)) {
    return fail('invalid_shape', 'Rich content body must be a plain object')
  }
  if (!hasExactKeys(input, ['version', 'segments'])) {
    return fail('invalid_shape', 'Rich content body contains unexpected or missing keys')
  }
  if (input.version !== LEARN_RICH_CONTENT_VERSION) {
    return fail('unsupported_version', 'Rich content version is unsupported')
  }
  if (!Array.isArray(input.segments)) {
    return fail('invalid_shape', 'Rich content segments must be an array')
  }
  if (input.segments.length < LEARN_RICH_CONTENT_LIMITS.minSegments) {
    return fail('empty_segments', 'Rich content body must contain at least one segment')
  }
  if (input.segments.length > LEARN_RICH_CONTENT_LIMITS.maxSegments) {
    return fail('too_many_segments', 'Rich content body exceeds maximum of 16 segments')
  }

  const maxCodeUnits = options.maxCodeUnits ?? LEARN_RICH_CONTENT_LIMITS.maxTotalCodeUnits
  if (!Number.isSafeInteger(maxCodeUnits) || maxCodeUnits < 1 || maxCodeUnits > LEARN_RICH_CONTENT_LIMITS.maxTotalCodeUnits) {
    return fail('code_unit_limit_exceeded', 'Invalid rich-content code-unit limit')
  }
  const allowedClaimSet = options.allowedClaimOrders ? new Set(options.allowedClaimOrders) : null
  const linkOptions: LearnLinkValidationOptions = options.forbiddenOrigins
    ? { forbiddenOrigins: options.forbiddenOrigins }
    : {}

  const normalizedSegments: LearnRichContentSegment[] = []
  const validatedSegments: ValidatedLearnRichSegment[] = []
  const claimUnion = new Set<number>()
  let totalCodeUnits = 0
  let diagramCount = 0

  for (const rawSegment of input.segments) {
    if (!isPlainObject(rawSegment) || typeof rawSegment.kind !== 'string') {
      return fail('invalid_segment_kind', 'Rich content segment must be a typed plain object')
    }

    if (rawSegment.kind === 'markdown') {
      if (!hasExactKeys(rawSegment, ['kind', 'source', 'claimOrders'])) {
        return fail('invalid_shape', 'Markdown segment has unexpected or missing keys')
      }
      const claims = validateSegmentClaimOrders(rawSegment.claimOrders, allowedClaimSet)
      if (!claims.ok) return claims
      const parsed = parseAndValidateLearnMarkdown(rawSegment.source, linkOptions)
      if (!parsed.ok) return parsed

      const separatorUnits = normalizedSegments.length > 0 ? 2 : 0
      totalCodeUnits += separatorUnits + parsed.canonicalSource.length
      if (totalCodeUnits > maxCodeUnits) {
        return fail('code_unit_limit_exceeded', `Rich content body exceeds ${maxCodeUnits} UTF-16 code units`)
      }
      for (const order of claims.value) claimUnion.add(order)
      normalizedSegments.push({ kind: 'markdown', source: parsed.canonicalSource, claimOrders: claims.value })
      validatedSegments.push({ kind: 'markdown', source: parsed.canonicalSource, claimOrders: claims.value, ast: parsed.ast })
    }
    else if (rawSegment.kind === 'mermaid') {
      if (!hasExactKeys(rawSegment, ['kind', 'source', 'description', 'claimOrders'])) {
        return fail('invalid_shape', 'Mermaid segment has unexpected or missing keys')
      }
      if (typeof rawSegment.description !== 'string' || !rawSegment.description.trim()) {
        return fail('missing_mermaid_description', 'Mermaid segment requires a nonblank description')
      }
      const claims = validateSegmentClaimOrders(rawSegment.claimOrders, allowedClaimSet)
      if (!claims.ok) return claims
      const checked = validateLearnMermaid(rawSegment.source, rawSegment.description)
      if (!checked.ok) return checked

      diagramCount++
      if (diagramCount > LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerBody) {
        return fail('too_many_diagrams', 'Rich content body exceeds maximum of 2 diagrams')
      }
      if ((options.existingSessionDiagramCount ?? 0) + diagramCount > LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession) {
        return fail('session_diagram_limit_exceeded', 'Session exceeds maximum of 4 diagrams')
      }

      const description = checked.value.description!
      const separatorUnits = normalizedSegments.length > 0 ? 2 : 0
      // Account for deterministic '\n\n' between segments and between Mermaid source and description.
      totalCodeUnits += separatorUnits + checked.value.source.length + 2 + description.length
      if (totalCodeUnits > maxCodeUnits) {
        return fail('code_unit_limit_exceeded', `Rich content body exceeds ${maxCodeUnits} UTF-16 code units`)
      }
      for (const order of claims.value) claimUnion.add(order)
      normalizedSegments.push({
        kind: 'mermaid',
        source: checked.value.source,
        description,
        claimOrders: claims.value,
      })
      validatedSegments.push({
        kind: 'mermaid',
        source: checked.value.source,
        description,
        claimOrders: claims.value,
        diagramType: checked.value.diagramType,
        entityCount: checked.value.entityCount,
        edgeCount: checked.value.edgeCount,
      })
    }
    else {
      return fail('invalid_segment_kind', `Unsupported rich content segment kind: ${rawSegment.kind}`)
    }
  }

  const claimOrdersUnion = [...claimUnion].sort((a, b) => a - b)
  if (options.requireNonEmptyClaims && claimOrdersUnion.length === 0) {
    return fail('missing_required_claims', 'Factual rich content requires at least one claim association')
  }

  // Enforce the shared accessible plain-text ceiling at publication validation time so
  // no valid published candidate can ever overflow player projection (e.g. non-ASCII URL
  // percent-encoding, deeply indented blockquote code blocks, or wide compact tables).
  const projectedPlainText = validatedSegments.map(segment => (
    segment.kind === 'markdown'
      ? blockNodesToPlainText(segment.ast.children)
      : segment.description
  )).join('\n\n')
  if (projectedPlainText.length > LEARN_RICH_CONTENT_LIMITS.maxPlainTextCodeUnits) {
    return fail(
      'code_unit_limit_exceeded',
      `Rich content plain-text projection exceeds ${LEARN_RICH_CONTENT_LIMITS.maxPlainTextCodeUnits} UTF-16 code units`,
    )
  }

  // Each body occupies 1 enclosing surface plus 1 additional coverage unit per Mermaid description.
  const accountedCoverageUnits = 1 + diagramCount

  return {
    ok: true,
    value: { version: LEARN_RICH_CONTENT_VERSION, segments: normalizedSegments },
    validatedSegments,
    stats: {
      segmentCount: normalizedSegments.length,
      totalCodeUnits,
      diagramCount,
      claimOrdersUnion,
      accountedCoverageUnits,
    },
  }
}

export function assertLearnRichContent(
  input: unknown,
  options: LearnRichContentValidationOptions = {},
): Extract<LearnRichContentValidationResult, { ok: true }> {
  const result = validateLearnRichContent(input, options)
  if (!result.ok) {
    throw new LearnInputValidationError(`${result.code}: ${result.message}`)
  }
  return result
}

function inlineNodesToPlainText(nodes: readonly LearnMarkdownInlineNode[]): string {
  const parts: string[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        parts.push(node.value)
        break
      case 'break':
        parts.push('\n')
        break
      case 'inlineCode':
        parts.push(node.value)
        break
      case 'emphasis':
      case 'strong':
        parts.push(inlineNodesToPlainText(node.children))
        break
      case 'link': {
        const label = inlineNodesToPlainText(node.children).trim()
        parts.push(label ? `${label} (${node.url})` : node.url)
        break
      }
    }
  }
  return parts.join('')
}

function blockNodesToPlainText(nodes: readonly LearnMarkdownBlockNode[], indent = ''): string {
  const blocks: string[] = []
  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
        blocks.push(`${indent}${inlineNodesToPlainText(node.children).trim()}`)
        break
      case 'heading':
        blocks.push(`${indent}${inlineNodesToPlainText(node.children).trim()}`)
        break
      case 'code':
        blocks.push(node.value.split('\n').map(line => `${indent}${line}`).join('\n'))
        break
      case 'thematicBreak':
        blocks.push(`${indent}---`)
        break
      case 'blockquote':
        blocks.push(blockNodesToPlainText(node.children, `${indent}> `))
        break
      case 'list': {
        const start = node.ordered ? (node.start ?? 1) : 1
        const renderedItems = node.children.map((item, idx) => {
          const prefix = node.ordered ? `${start + idx}. ` : '- '
          const body = blockNodesToPlainText(item.children, `${indent}  `).trimStart()
          return `${indent}${prefix}${body}`
        })
        blocks.push(renderedItems.join('\n'))
        break
      }
      case 'table': {
        const headerLine = node.headers.map(cell => inlineNodesToPlainText(cell.children).trim()).join(' | ')
        const rowLines = node.rows.map(row => row.map(cell => inlineNodesToPlainText(cell.children).trim()).join(' | '))
        blocks.push([`${indent}${headerLine}`, ...rowLines.map(line => `${indent}${line}`)].join('\n'))
        break
      }
    }
  }
  return blocks.filter(Boolean).join('\n\n')
}

/**
 * Deterministic canonical surface string covering every segment's full meaning,
 * including both Mermaid diagram relationships/source AND its accessible description,
 * so UTF-16 prose-coverage bindings partition 100% of publishable meaning.
 */
export function canonicalLearnRichContentText(body: LearnRichContentBody, options?: LearnLinkValidationOptions): string {
  const validated = assertLearnRichContent(body, options)
  return validated.validatedSegments.map((segment) => {
    if (segment.kind === 'markdown') return segment.source
    return `${segment.source}\n\n${segment.description}`
  }).join('\n\n')
}

export function projectLearnRichContentPlainText(
  input: unknown,
  options: LearnRichContentValidationOptions = {},
): { ok: true, value: LearnRichPlainTextProjection } | LearnRichValidationFailure {
  const validated = validateLearnRichContent(input, options)
  if (!validated.ok) return validated

  const segments: LearnRichPlainTextSegment[] = validated.validatedSegments.map((segment, index) => ({
    index,
    kind: segment.kind,
    text: segment.kind === 'markdown'
      ? blockNodesToPlainText(segment.ast.children)
      : segment.description,
    claimOrders: [...segment.claimOrders],
  }))

  return {
    ok: true,
    value: {
      version: LEARN_RICH_CONTENT_VERSION,
      text: segments.map(segment => segment.text).join('\n\n'),
      segments,
      claimOrdersUnion: validated.stats.claimOrdersUnion,
    },
  }
}

export function learnRichContentToPlainText(
  input: unknown,
  options: LearnRichContentValidationOptions = {},
): string {
  const projected = projectLearnRichContentPlainText(input, options)
  if (!projected.ok) {
    throw new LearnInputValidationError(`${projected.code}: ${projected.message}`)
  }
  return projected.value.text
}
