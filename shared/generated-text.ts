// Compatibility limits apply per saved section/message, not per conversation.
export const GENERATED_MARKDOWN_LIMITS = { source: 64_000, syntaxWork: 4_000_000, lines: 4_096, blockSyntax: 512, containers: 64, components: 64, depth: 24, nodes: 512, diagrams: 2 } as const

export type GeneratedTextSegment = { type: 'text'; value: string } | { type: 'citation'; index: number }

const citationCandidate = /[[(]|\bsource/gi
const numericMarker = /\[(\d+)\]/y
const labelledMarker = /\[\s*source\s+(\d+)\s*(?:\]|:\s*)/iy
const parenthesizedMarker = /\(\s*sources?\s+(\d+)\s*\)/iy
const bareMarker = /\bsource\s+(\d+)\b/iy
const labelBoundary = /[\]\n]/g
const whitespaceRun = /\s*/y

// A `[Source N: label]` may close after one line end. Failed attempts over the
// same label suffix share this lookup, so a regular expression's rescans cannot return.
function labelCloser(value: string) {
  let stop = -1
  let close = -1
  return (start: number) => {
    if (start > stop) {
      labelBoundary.lastIndex = start
      stop = labelBoundary.exec(value)?.index ?? value.length
      whitespaceRun.lastIndex = stop
      whitespaceRun.test(value)
      const next = value[stop] === '\n' ? whitespaceRun.lastIndex : stop
      close = value[next] === ']' ? next : -1
    }
    return close
  }
}

function citationMarkerAt(value: string, start: number, closeLabel: (start: number) => number) {
  const read = (pattern: RegExp) => { pattern.lastIndex = start; return pattern.exec(value) }
  if (value[start] !== '[') {
    const match = read(value[start] === '(' ? parenthesizedMarker : bareMarker)
    return match && { numeral: match[1]!, end: start + match[0].length }
  }
  const numeric = read(numericMarker)
  if (numeric) return { numeral: numeric[1]!, end: start + numeric[0].length }
  const labelled = read(labelledMarker)
  if (!labelled) return null
  const prefixEnd = start + labelled[0].length
  const end = labelled[0].endsWith(']') ? prefixEnd : closeLabel(prefixEnd) + 1
  return end ? { numeral: labelled[1]!, end } : null
}

export function citationSegments(value: string, sourceCount = 0): GeneratedTextSegment[] {
  const result: GeneratedTextSegment[] = []
  const closeLabel = labelCloser(value)
  let offset = 0
  let cursor = 0
  for (const { index: start } of value.matchAll(citationCandidate)) {
    if (start < cursor) continue
    const marker = citationMarkerAt(value, start, closeLabel)
    if (!marker) continue
    cursor = marker.end
    if (!/^[1-9]\d*$/.test(marker.numeral)) continue
    const index = Number(marker.numeral)
    if (!Number.isSafeInteger(index) || index < 1 || index > sourceCount) continue
    if (start > offset) result.push({ type: 'text', value: value.slice(offset, start) })
    result.push({ type: 'citation', index })
    offset = cursor
  }
  if (offset < value.length) result.push({ type: 'text', value: value.slice(offset) })
  return result
}

// Spaces belong only to the following `>`, so nested quotes cannot backtrack exponentially.
const quotePrefix = String.raw`(?:(?: {0,3}>)+[ \t]?)?`
const indentedCode = new RegExp(`^${quotePrefix}(?: {4}|\\t)`)
const fenceOpening = new RegExp(String.raw`^${quotePrefix}(?: {0,3}(?:[-+*]|\d+[.)]) )? {0,3}(\`{3,}|~{3,})[^\n]*(?:\n|$)`)
const fenceClosing = new RegExp(String.raw`^${quotePrefix} {0,3}(\`+|~+)\s*$`)
const referenceDefinition = String.raw`^${quotePrefix} {0,3}\[([^\]\n]+)\]:`
const literalLine = new RegExp(String.raw`<[a-z/!?]|(?:^|\s):+[\w-]+|${referenceDefinition}`, 'i')

const referenceKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()
export const referenceLabels = (source: string) => new Set(Array.from(source.matchAll(new RegExp(referenceDefinition, 'gm')), match => referenceKey(match[1]!)))

// Index every delimiter once instead of searching nested suffixes repeatedly.
function delimiterEnds(source: string): Uint32Array {
  const escaped = new Uint8Array(source.length)
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 92 && i + 1 < source.length) escaped[++i] = 1
  }
  const ends = new Uint32Array(source.length)
  const brackets: number[] = []
  const parentheses: number[] = []
  for (let i = source.length - 1; i >= 0; i--) {
    const char = source.charCodeAt(i)
    if (char === 93 && !escaped[i]) brackets.push(i + 1)
    if (char === 41 && !escaped[i]) parentheses.push(i + 1)
    const stack = char === 91 ? brackets : char === 40 ? parentheses : null
    if (stack) {
      ends[i] = stack.at(-1) ?? 0
      // A scan beginning at an escaped opener still sees its following suffix.
      if (!escaped[i]) stack.pop()
    }
  }
  return ends
}

const backtickRun = /`+/y

/** For each offset, the first index at or after it whose character is in `chars`, or -1. */
function nextOf(source: string, chars: string): Int32Array {
  const next = new Int32Array(source.length + 1).fill(-1)
  for (let i = source.length - 1; i >= 0; i--) next[i] = chars.includes(source[i]!) ? i : next[i + 1]!
  return next
}

// This lexer grants only citation controls in refused text. Everything else is
// interpolated text. Code, link labels/destinations and authored markup stay literal.
export function generatedTextFallback(source: string, sourceCount = 0, references?: ReadonlySet<string>): GeneratedTextSegment[] {
  const literal = (): GeneratedTextSegment[] => [{ type: 'text', value: source }]
  if (!sourceCount || source.length > GENERATED_MARKDOWN_LIMITS.source) return literal()
  const labels = references ?? referenceLabels(source)
  const ends = delimiterEnds(source)
  // Escaped openers can share a label end, so its following whitespace is read once.
  const suffixStarts = new Uint32Array(source.length + 1)
  const suffixStartAfter = (labelEnd: number) => {
    if (!suffixStarts[labelEnd]) {
      whitespaceRun.lastIndex = labelEnd
      whitespaceRun.test(source)
      suffixStarts[labelEnd] = whitespaceRun.lastIndex
    }
    return suffixStarts[labelEnd]!
  }
  // Reference normalization must also be bounded for overlapping nested labels.
  let referenceWork = source.length * 4
  const hasReference = (start: number, end: number) => {
    if (!labels.size) return false
    referenceWork -= Math.max(0, end - start)
    return referenceWork >= 0 && labels.has(referenceKey(source.slice(start, end)))
  }
  let stops: { space: Int32Array; quote: Int32Array; apostrophe: Int32Array; angleClose: Int32Array; angleBreak: Int32Array } | undefined
  const stop = () => stops ??= {
    space: nextOf(source, ' \t\n\r\f\v'), quote: nextOf(source, '"'), apostrophe: nextOf(source, "'"),
    angleClose: nextOf(source, '>'), angleBreak: nextOf(source, '<\n'),
  }
  // A CommonMark inline link: `(`, optional destination, optional quoted or
  // parenthesized title, `)`. Anything else, such as `(Source 2)`, is text.
  // An unclosed `(` keeps the rest literal, like an unclosed label.
  const inlineLinkEnd = (open: number) => {
    const end = ends[open]!
    if (!end) return source.length
    const close = end - 1
    let at = suffixStartAfter(open + 1)
    if (at >= close) return end
    const { space, quote, apostrophe, angleClose, angleBreak } = stop()
    if (source[at] === '<') {
      const angle = angleClose[at + 1]!
      const broken = angleBreak[at + 1]!
      if (angle < 0 || angle >= close || (broken >= 0 && broken < angle)) return 0
      at = angle + 1
    } else {
      const spaceAt = space[at]!
      at = spaceAt < 0 || spaceAt > close ? close : spaceAt
    }
    const title = suffixStartAfter(at)
    if (title >= close) return end
    if (title === at) return 0
    const titleEnd = source[title] === '"' ? quote[title + 1]! + 1
      : source[title] === "'" ? apostrophe[title + 1]! + 1
        : source[title] === '(' ? ends[title]! : 0
    return titleEnd > title && titleEnd <= close && suffixStartAfter(titleEnd) === close ? end : 0
  }
  // `[text][label]` and `[text][]` are links only when the label is defined.
  const referenceLinkEnd = (open: number, labelEnd: number) => {
    const end = ends[labelEnd]!
    if (!end) return 0
    const defined = end === labelEnd + 2 ? hasReference(open + 1, labelEnd - 1) : hasReference(labelEnd + 1, end - 1)
    return defined ? end : 0
  }
  const ranges = new Int32Array(source.length + 1)
  const protect = (start: number, end: number) => { ranges[start]!++; ranges[end]!-- }
  for (const match of source.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>]+/gi)) protect(match.index, match.index + match[0].length)
  const lineEnd = (offset: number) => { const end = source.indexOf('\n', offset); return end < 0 ? source.length : end + 1 }
  let cursor = 0
  if (/^\uFEFF?---/.test(source)) {
    const closing = /^---\s*$/gm
    closing.lastIndex = lineEnd(0)
    const end = closing.exec(source)
    cursor = end ? lineEnd(end.index) : source.length
    protect(0, cursor)
  }
  while (cursor < source.length) {
    if (cursor === 0 || source[cursor - 1] === '\n') {
      const end = lineEnd(cursor)
      const line = source.slice(cursor, end)
      if (indentedCode.test(line)) {
        protect(cursor, end); cursor = end; continue
      }
      const boundary = fenceOpening.exec(line)
      if (boundary) {
        const fence = boundary[1]!
        let end = cursor + boundary[0].length
        while (end < source.length) {
          const next = lineEnd(end)
          const closing = fenceClosing.exec(source.slice(end, next))?.[1]
          end = next
          if (closing && closing[0] === fence[0] && closing.length >= fence.length) break
        }
        protect(cursor, end); cursor = end; continue
      }
    }
    if (source[cursor] === '`') {
      backtickRun.lastIndex = cursor
      const ticks = backtickRun.exec(source)![0]
      const closing = /`+/g
      closing.lastIndex = cursor + ticks.length
      let match: RegExpExecArray | null
      let end = source.length
      while ((match = closing.exec(source))) {
        if (match[0] === ticks) { end = match.index + ticks.length; break }
      }
      protect(cursor, end); cursor = end; continue
    }
    if (source[cursor] === '\\' && source[cursor + 1] !== '\n') { cursor += 2; continue }
    if (source[cursor] === '[') {
      const labelEnd = ends[cursor]!
      if (!labelEnd) { protect(cursor, source.length); break }
      const linkEnd = source[labelEnd] === '(' ? inlineLinkEnd(labelEnd) : source[labelEnd] === '[' ? referenceLinkEnd(cursor, labelEnd) : 0
      if (referenceWork < 0) return literal()
      // Links are protected without skipping their content, so every later pass
      // meets the same openers even after a citation becomes a new `[N]` label.
      if (linkEnd) protect(cursor, linkEnd)
      else if (hasReference(cursor + 1, labelEnd - 1)) protect(cursor, labelEnd)
      if (referenceWork < 0) return literal()
    }
    cursor++
  }
  let offset = 0
  for (const line of source.split(/(?<=\n)/)) {
    if (literalLine.test(line)) protect(offset, offset + line.length)
    offset += line.length
  }
  for (const match of source.matchAll(/(?:\[[^[\]\n]*\])?\{[^}\n]*(?:\}|$)/gm)) protect(match.index, match.index + match[0].length)
  const result: GeneratedTextSegment[] = []
  offset = 0
  let coverage = 0
  for (let i = 0; i <= source.length; i++) {
    const wasProtected = coverage > 0
    coverage += ranges[i]!
    if (wasProtected === (coverage > 0)) continue
    if (wasProtected) result.push({ type: 'text', value: source.slice(offset, i) })
    else result.push(...citationSegments(source.slice(offset, i), sourceCount))
    offset = i
  }
  result.push(...citationSegments(source.slice(offset), sourceCount))
  return result.length > GENERATED_MARKDOWN_LIMITS.nodes ? [{ type: 'text', value: source }] : result
}
