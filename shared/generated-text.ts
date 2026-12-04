// Compatibility limits apply per saved section/message, not per conversation.
export const GENERATED_MARKDOWN_LIMITS = { source: 64_000, syntaxWork: 4_000_000, lines: 4_096, blockSyntax: 512, containers: 64, components: 64, depth: 24, nodes: 512, diagrams: 2 } as const

export type GeneratedTextSegment = { type: 'text'; value: string } | { type: 'citation'; index: number }

const citationCandidate = /[[(]|\bsource/gi
const numericMarker = /\[(\d+)\]/y
const labelledMarker = /\[\s*source\s+(\d+)\s*(?:\]|:\s*)/iy
const parenthesizedMarker = /\(\s*sources?\s+(\d+)\s*\)/iy
const bareMarker = /\bsource\s+(\d+)\b/iy
const labelBoundary = /[\]\n\r]/g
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
      const next = value[stop] === '\n' || value[stop] === '\r' ? whitespaceRun.lastIndex : stop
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
const fenceClosing = /^ {0,3}(`+|~+)[ \t]*(?:\r\n?|\n)?$/
// A label may span lines but not a blank line, holds no unescaped bracket, and has at most 999 characters.
const referenceDefinition = String.raw`^${quotePrefix} {0,3}\[((?:\\[^\r\n]|[^[\]\\\r\n]|(?:\r\n?|\n)(?![ \t]*[\r\n]))+)\]:`
const literalLine = new RegExp(String.raw`<[a-z/!?]|(?:^|\s):+[\w-]+|${referenceDefinition}`, 'i')

// A container is a `>` marker (QUOTE) or a list item's content width in columns.
const QUOTE = -1
const listMarker = /(?:[-+*]|(\d{1,9})[.)])(?= )/y
const fenceRun = /(?:(`{3,})[^`\r\n]*|(~{3,})[^\r\n]*)(?:\r\n?|\n)?$/y
const listLine = /^(?: {0,3}>)* {0,4}(?:[-+*]|\d{1,9}[.)])(?: |\r|\n|$)/
const orderedFrom = /^ {0,3}(\d{1,9})[.)](?: |\r|\n|$)/
// Citation normalization turns `Source 1` or `(Source 1)` into `[1]`, so text starting
// with `[` or `(` reads the same, except a definition no normalization writes.
const paragraphText = /^ {0,3}[\p{L}\p{N}`[(]/u
const namedDefinition = /^ {0,3}\[(?!\d+\]:)(?:\\.|[^[\]\\\r\n])+\]:/

// Tabs advance to the next multiple of four columns, as CommonMark reads indentation.
function expandTabs(line: string): string {
  if (!line.includes('\t')) return line
  let expanded = ''
  for (const char of line) expanded += char === '\t' ? ' '.repeat(4 - (expanded.length % 4)) : char
  return expanded
}

const skipIndent = (line: string, at: number) => {
  const start = at
  while (line[at] === ' ' && at - start < 3) at++
  return at
}

/** The quotes and list items opening a tab-expanded line, read in one pass, and where its content starts. */
function openingContainers(line: string): { at: number; containers: number[]; renumbered: boolean } | null {
  const containers: number[] = []
  let renumbered = false
  let at = 0
  while (containers.length <= GENERATED_MARKDOWN_LIMITS.containers) {
    const start = at
    at = skipIndent(line, at)
    if (line[at] === '>') {
      at += line[at + 1] === ' ' ? 2 : 1
      containers.push(QUOTE)
      continue
    }
    listMarker.lastIndex = at
    const marker = listMarker.exec(line)
    if (!marker) return { at, containers, renumbered }
    if (!containers.length && marker[1] !== undefined && Number(marker[1]) !== 1) renumbered = true
    const markerEnd = at + marker[0].length
    let content = markerEnd
    while (line[content] === ' ') content++
    if (content - markerEnd > 4) content = markerEnd + 1
    containers.push(content - start)
    at = content
  }
  return null
}

// The rich parser disables indented code, so a fence opens after any indentation.
function fenceOpening(line: string): { fence: string; containers: number[]; renumbered: boolean } | null {
  const opening = openingContainers(line)
  if (!opening) return null
  while (line[opening.at] === ' ') opening.at++
  fenceRun.lastIndex = opening.at
  const fence = fenceRun.exec(line)
  return fence ? { fence: fence[1] ?? fence[2]!, containers: opening.containers, renumbered: opening.renumbered } : null
}

// Four columns of indentation after any containers. Without a container, a
// line continuing paragraph text is that paragraph's text instead.
const indentedCode = (line: string, continuesText: boolean) => {
  const opening = openingContainers(line)
  if (!opening) return true
  return line[opening.at] === ' ' && /\S/.test(line.slice(opening.at)) && !(continuesText && !opening.containers.length)
}

/** The line inside every container, or null where a missing `>` or a short indent ends one. */
function insideContainers(line: string, containers: number[]): string | null {
  let last = line.length - 1
  while (last >= 0 && /\s/.test(line[last]!)) last--
  let at = 0
  for (const container of containers) {
    if (container === QUOTE) {
      at = skipIndent(line, at)
      if (line[at] !== '>') return null
      at += line[at + 1] === ' ' ? 2 : 1
    } else if (at <= last) {
      for (const end = at + container; at < end; at++) if (line[at] !== ' ') return null
    }
  }
  return line.slice(at)
}

/**
 * Code blocks by start offset, read line by line as CommonMark reads them.
 * Neither indented code nor a list numbered other than 1 can interrupt a
 * paragraph, so after paragraph text both are text, unless a list is open.
 */
function codeBlocks(source: string, from: number, lineEnd: (offset: number) => number): Map<number, { end: number; fence: boolean }> {
  const blocks = new Map<number, { end: number; fence: boolean }>()
  let paragraph: 'none' | 'text' | 'other' = 'none'
  let inText = false
  let listOpen = false
  for (let at = from; at < source.length;) {
    const next = lineEnd(at)
    const line = expandTabs(source.slice(at, next))
    const continues = paragraph === 'text' && !listOpen
    const open = fenceOpening(line)
    if (open && !(open.renumbered && continues)) {
      let end = next
      while (end < source.length) {
        const following = lineEnd(end)
        const rest = insideContainers(expandTabs(source.slice(end, following)), open.containers)
        if (rest === null) break
        end = following
        const closing = fenceClosing.exec(rest)?.[1]
        if (closing && closing[0] === open.fence[0] && closing.length >= open.fence.length) break
      }
      blocks.set(at, { end, fence: true })
      listOpen ||= open.containers.some(container => container !== QUOTE)
      paragraph = 'other'
      inText = false
      at = end
      continue
    }
    if (indentedCode(line, inText)) {
      blocks.set(at, { end: next, fence: false })
      paragraph = 'other'
      inText = false
      at = next
      continue
    }
    const text = paragraphText.test(line) && !namedDefinition.test(line)
    inText = text || (inText && /^ {4}\s*\S/.test(line))
    const ordered = orderedFrom.exec(line)
    if (!/\S/.test(line)) paragraph = 'none'
    else if (listLine.test(line) && !(ordered && Number(ordered[1]) !== 1 && continues)) {
      listOpen = true
      paragraph = 'other'
    } else paragraph = paragraph !== 'other' && text ? 'text' : 'other'
    at = next
  }
  return blocks
}

const referenceKey = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase()
const referenceDefinitions = new RegExp(referenceDefinition, 'gm')
export const referenceLabels = (source: string) => new Set(Array.from(source.matchAll(referenceDefinitions), match => match[1]!).filter(label => label.length <= 999).map(referenceKey))

// A backslash before a line ending is a hard break, not an escape.
function escapedOffsets(source: string): Uint8Array {
  const escaped = new Uint8Array(source.length)
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 92 && i + 1 < source.length && source[i + 1] !== '\n' && source[i + 1] !== '\r') escaped[++i] = 1
  }
  return escaped
}

// Index every bracket once instead of searching nested suffixes repeatedly.
function bracketEnds(source: string, escaped: Uint8Array): Uint32Array {
  const ends = new Uint32Array(source.length)
  const closers: number[] = []
  for (let i = source.length - 1; i >= 0; i--) {
    const char = source.charCodeAt(i)
    if (char === 93 && !escaped[i]) closers.push(i + 1)
    if (char === 91) {
      ends[i] = closers.at(-1) ?? 0
      // A scan beginning at an escaped opener still sees its following suffix.
      if (!escaped[i]) closers.pop()
    }
  }
  return ends
}

const backtickRun = /`+/y
const firstAfter = (sorted: number[], at: number) => {
  let low = 0
  let high = sorted.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (sorted[middle]! > at) high = middle
    else low = middle + 1
  }
  return sorted[low]
}
const lineBreak = /\r\n?|\n/g

/** For each offset, the first index at or after it whose character is in `chars` and not escaped, or -1. */
function nextOf(source: string, chars: string, escaped?: Uint8Array): Int32Array {
  const next = new Int32Array(source.length + 1).fill(-1)
  for (let i = source.length - 1; i >= 0; i--) next[i] = chars.includes(source[i]!) && !escaped?.[i] ? i : next[i + 1]!
  return next
}

/**
 * Unescaped parenthesis depth before each offset, and for each offset the first
 * later offset where depth falls below it, or -1. The character before that is
 * the `)` closing a bare destination starting there.
 */
function parenthesisDepths(source: string, escaped: Uint8Array): { depth: Int32Array; drops: Int32Array } {
  const depth = new Int32Array(source.length + 1)
  for (let i = 0; i < source.length; i++) {
    const char = escaped[i] ? '' : source[i]
    depth[i + 1] = depth[i]! + (char === '(' ? 1 : char === ')' ? -1 : 0)
  }
  const drops = new Int32Array(source.length + 1).fill(-1)
  const lower: number[] = []
  for (let i = source.length; i >= 0; i--) {
    while (lower.length && depth[lower.at(-1)!]! >= depth[i]!) lower.pop()
    drops[i] = lower.at(-1) ?? -1
    lower.push(i)
  }
  return { depth, drops }
}

// This lexer grants only citation controls in refused text. Everything else is
// interpolated text. Code, link labels/destinations and authored markup stay literal.
export function generatedTextFallback(source: string, sourceCount = 0, references?: ReadonlySet<string>): GeneratedTextSegment[] {
  const literal = (): GeneratedTextSegment[] => [{ type: 'text', value: source }]
  if (!sourceCount || source.length > GENERATED_MARKDOWN_LIMITS.source) return literal()
  const labels = references ?? referenceLabels(source)
  const escaped = escapedOffsets(source)
  const ends = bracketEnds(source, escaped)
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
  let stops: Record<'space' | 'quote' | 'apostrophe' | 'angleClose' | 'angleBreak' | 'close' | 'depth' | 'drops', Int32Array> | undefined
  const stop = () => stops ??= {
    space: nextOf(source, ' \t\n\r\f\v'), quote: nextOf(source, '"', escaped), apostrophe: nextOf(source, "'", escaped),
    angleClose: nextOf(source, '>', escaped), angleBreak: nextOf(source, '<\n\r', escaped),
    close: nextOf(source, ')', escaped), ...parenthesisDepths(source, escaped),
  }
  // A CommonMark inline link: `(`, optional destination, optional quoted or
  // parenthesized title, `)`. A parenthesized title ends at its first `)`, as
  // micromark reads it, and parentheses inside a `<...>` destination or quoted
  // title do not close the link. Escaped characters never delimit. Anything
  // else, such as `(Source 2)`, is text. With no `)` left, the rest stays literal.
  const inlineLinkEnd = (open: number) => {
    const { space, quote, apostrophe, angleClose, angleBreak, close, depth, drops } = stop()
    const closedAt = (at: number) => source[at] === ')' && !escaped[at] ? at + 1 : 0
    const parse = () => {
      const start = suffixStartAfter(open + 1)
      if (closedAt(start)) return start + 1
      let destinationEnd: number
      if (source[start] === '<') {
        const angle = angleClose[start + 1]!
        const broken = angleBreak[start + 1]!
        if (angle < 0 || (broken >= 0 && broken < angle)) return 0
        destinationEnd = angle + 1
      } else {
        const drop = drops[start]!
        const spaceAt = space[start]! < 0 ? source.length : space[start]!
        if (drop >= 0 && drop - 1 < spaceAt) return drop
        if (depth[spaceAt] !== depth[start]) return 0
        destinationEnd = spaceAt
      }
      const title = suffixStartAfter(destinationEnd)
      if (closedAt(title)) return title + 1
      if (title === destinationEnd) return 0
      const titleClose = source[title] === '"' ? quote[title + 1]!
        : source[title] === "'" ? apostrophe[title + 1]!
          : source[title] === '(' ? close[title + 1]! : -1
      return titleClose < 0 ? 0 : closedAt(suffixStartAfter(titleClose + 1))
    }
    return parse() || (close[open + 1]! < 0 ? source.length : 0)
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
  const lineEnd = (offset: number) => {
    lineBreak.lastIndex = offset
    const match = lineBreak.exec(source)
    return match ? match.index + match[0].length : source.length
  }
  const lineStart = (at: number) => at === 0 || source[at - 1] === '\n' || (source[at - 1] === '\r' && source[at] !== '\n')
  let runs: { closers: Map<number, number[]>; fenceLines: number[] } | undefined
  const codeRuns = () => {
    if (runs) return runs
    const closers = new Map<number, number[]>()
    for (const match of source.matchAll(/`+/g)) {
      const starts = closers.get(match[0].length)
      if (starts) starts.push(match.index)
      else closers.set(match[0].length, [match.index])
    }
    return runs = { closers, fenceLines: [...blocks].filter(([, block]) => block.fence).map(([start]) => start) }
  }
  let cursor = 0
  if (/^\uFEFF?---/.test(source)) {
    const closing = /^---\s*$/gm
    closing.lastIndex = lineEnd(0)
    const end = closing.exec(source)
    cursor = end ? lineEnd(end.index) : source.length
    protect(0, cursor)
  }
  const blocks = codeBlocks(source, cursor, lineEnd)
  while (cursor < source.length) {
    const block = lineStart(cursor) ? blocks.get(cursor) : undefined
    if (block) {
      protect(cursor, block.end); cursor = block.end; continue
    }
    if (source[cursor] === '`') {
      backtickRun.lastIndex = cursor
      const runEnd = cursor + backtickRun.exec(source)![0].length
      const { closers, fenceLines } = codeRuns()
      const close = firstAfter(closers.get(runEnd - cursor) ?? [], runEnd - 1)
      // A fence line ends the paragraph, and any span still open, before its closing run.
      const paragraphEnd = firstAfter(fenceLines, cursor) ?? source.length
      const end = close === undefined || close >= paragraphEnd ? paragraphEnd : close + runEnd - cursor
      protect(cursor, end); cursor = end; continue
    }
    if (source[cursor] === '\\' && source[cursor + 1] !== '\n' && source[cursor + 1] !== '\r') { cursor += 2; continue }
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
  for (const line of source.split(/(?<=\r\n|\n|\r(?!\n))/)) {
    if (literalLine.test(line)) protect(offset, offset + line.length)
    offset += line.length
  }
  for (const match of source.matchAll(/(?:\[[^[\]\r\n]*\])?\{[^}\r\n]*(?:\}|$)/gm)) protect(match.index, match.index + match[0].length)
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
