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
// A label may span lines but not a blank line, holds no unescaped bracket, and has at most 999 characters.
const referenceDefinition = String.raw`^${quotePrefix} {0,3}\[((?:\\[^\r\n]|[^[\]\\\r\n]|(?:\r\n?|\n)(?![ \t]*[\r\n]))+)\]:`
const literalLine = new RegExp(String.raw`<[a-z/!?]|(?:^|\s):+[\w-]+|${referenceDefinition}`, 'i')

type Container = { width: number; initialBlank?: boolean; furtherBlank?: boolean }
type Leaf = 'none' | 'paragraph' | 'table' | 'indented' | 'fence' | 'loose'
type LineKind = 'fence' | 'heading' | 'break' | 'underline' | 'delimiter' | 'refused' | 'text'
const QUOTE = -1
const listItem = /(?:[-+*]|(\d{1,9})[.)])(?= |$)/y
const fenceRun = /(`{3,})[^`]*$|(~{3,})/y
const fenceClosing = / {0,3}(`{3,}|~{3,}) *$/y
const thematicBreak = /([-*_])(?: *\1){2,} *$/y
const atxHeading = /#{1,6}(?: |$)/y
const setextUnderline = /(?:=+|-+) *$/y
const tableDelimiter = /(?=[^|]*\|)\|? *:?-+:? *(?:\| *:?-+:? *)*(?:\| *)?$/y
const matchesAt = (pattern: RegExp, line: string, at: number) => {
  pattern.lastIndex = at
  return pattern.test(line)
}

// Tabs advance to the next multiple of four columns, as CommonMark reads indentation.
function expandTabs(line: string): string {
  if (!line.includes('\t')) return line
  let expanded = ''
  for (const char of line) expanded += char === '\t' ? ' '.repeat(4 - (expanded.length % 4)) : char
  return expanded
}

const spacesFrom = (line: string, at: number) => {
  let end = at
  while (line[end] === ' ') end++
  return end - at
}

const fenceAt = (line: string, at: number) => {
  fenceRun.lastIndex = at
  const run = fenceRun.exec(line)
  return run ? run[1] ?? run[2]! : null
}

const breaksAt = (line: string, at: number) => '-*_'.includes(line[at] ?? '\n') && matchesAt(thematicBreak, line, at)

/** What a line's content starting at `at`, after at most three spaces, opens. */
function lineKind(line: string, at: number): LineKind {
  const char = line[at]
  if (char === '`' || char === '~') return fenceAt(line, at) ? 'fence' : 'text'
  if (char === '#') return matchesAt(atxHeading, line, at) ? 'heading' : 'text'
  // HTML and component lines are refused by the rich parser, so they end a paragraph here, the safer reading.
  if (char === '<' || char === ':') return 'refused'
  if (breaksAt(line, at)) return 'break'
  if ((char === '=' || char === '-') && matchesAt(setextUnderline, line, at)) return 'underline'
  return (char === '|' || char === '-' || char === ':') && matchesAt(tableDelimiter, line, at) ? 'delimiter' : 'text'
}

/** A list marker at `at` after at most three spaces, and the column its content starts at. */
function listItemAt(line: string, at: number): { number?: number; blank: boolean; content: number } | null {
  listItem.lastIndex = at + spacesFrom(line, at)
  if (listItem.lastIndex - at > 3) return null
  const marker = listItem.exec(line)
  if (!marker) return null
  const end = listItem.lastIndex
  const gap = spacesFrom(line, end)
  const blank = end + gap >= line.length
  return { number: marker[1] === undefined ? undefined : Number(marker[1]), blank, content: blank || gap > 4 ? end + 1 : end + gap }
}

/** The offset in `raw` of the character at tab-expanded column `column`. */
function rawOffset(raw: string, column: number): number {
  let width = 0
  let at = 0
  while (at < raw.length && width < column) width += raw[at++] === '\t' ? 4 - (width % 4) : 1
  return at
}

/**
 * Reads the block structure as micromark does: the open quotes and list items,
 * the leaf block inside them, lazy paragraph lines and the paragraph
 * interruption rules. It returns the code lines by start offset, the line
 * starts that certainly end a paragraph, where no code span continues, the
 * line breaks between blocks, which no citation marker may span, and where
 * text lines open with `[`, so a reference definition may start.
 */
function blockStructure(source: string, from: number, lineEnd: (offset: number) => number) {
  const code = new Map<number, number>()
  const breaks: number[] = []
  const blockBreaks: number[] = []
  const brackets: number[] = []
  const open: Container[] = []
  let leaf: Leaf = 'none'
  let fence = ''

  /** Reads one line and says whether it continues a paragraph. */
  const read = (at: number, next: number, raw: string): boolean => {
    const line = expandTabs(raw)
    const closes = (start: number) => {
      fenceClosing.lastIndex = start
      const closing = fenceClosing.exec(line)?.[1]
      return closing?.[0] === fence[0] && closing!.length >= fence.length
    }
    let pos = 0
    let matched = 0
    for (; matched < open.length; matched++) {
      const container = open[matched]!
      const indent = spacesFrom(line, pos)
      if (container.width === QUOTE) {
        if (indent > 3 || line[pos + indent] !== '>') break
        pos += indent + (line[pos + indent + 1] === ' ' ? 2 : 1)
      } else if (pos + indent >= line.length) {
        container.furtherBlank ||= container.initialBlank
      } else {
        // An item that opened blank ends at its first content after another blank line.
        const ended = container.furtherBlank
        container.initialBlank = container.furtherBlank = false
        if (indent < container.width || ended) break
        pos += container.width
      }
    }
    const all = matched === open.length
    if (leaf === 'fence' && all) {
      if (closes(pos)) leaf = 'none'
      code.set(at, next)
      return false
    }
    // Only an open paragraph, or an open construct that is not concrete, restricts what may interrupt it.
    const interrupting = all && (leaf === 'paragraph' || leaf === 'loose' || leaf === 'indented')
    const fresh: Container[] = []
    let start = pos
    while (matched + fresh.length < GENERATED_MARKDOWN_LIMITS.containers) {
      const indent = spacesFrom(line, start)
      if (indent > 3) break
      if (line[start + indent] === '>') {
        fresh.push({ width: QUOTE })
        start += indent + (line[start + indent + 1] === ' ' ? 2 : 1)
        continue
      }
      if (breaksAt(line, start + indent)) break
      const item = listItemAt(line, start)
      if (!item || (interrupting && !fresh.length && (item.blank || (item.number !== undefined && item.number !== 1)))) break
      fresh.push({ width: item.content - start, initialBlank: item.blank })
      start = item.content
    }
    if (matched + fresh.length >= GENERATED_MARKDOWN_LIMITS.containers) {
      code.set(at, next)
      return false
    }
    const opened = fresh.length > 0
    const content = start + spacesFrom(line, start)
    const indent = content - start
    const blank = content >= line.length
    const kind = blank || indent > 3 ? 'text' : lineKind(line, content)
    const interrupts = kind === 'fence' || kind === 'heading' || kind === 'break' || kind === 'refused'
    const bracket = () => { if (line[content] === '[') brackets.push(at + rawOffset(raw, content)) }
    if (!all && !opened && leaf === 'paragraph' && !blank && !interrupts) {
      bracket()
      return true
    }
    if (all && !opened && leaf === 'loose') {
      if (closes(start)) leaf = 'none'
      code.set(at, next)
      return false
    }
    if (all && !opened && leaf === 'indented' && (blank || indent > 3)) {
      code.set(at, next)
      return false
    }
    if (!all) open.length = matched
    if (!all || opened || (leaf !== 'paragraph' && leaf !== 'table')) leaf = 'none'
    open.push(...fresh)
    const underline = kind === 'underline' && leaf === 'paragraph'
    if (!all || opened || blank || (interrupts && kind !== 'refused') || underline) breaks.push(at)
    if (blank) {
      leaf = 'none'
      return false
    }
    if (kind === 'fence' || indent > 3) {
      if (indent > 3 && leaf === 'paragraph') return true
      // remark-mdc reads an indented backtick fence itself; an indented tilde one stays indented code.
      const run = fenceAt(line, content)
      // Indented code read from a lazy line ends with that line, so nothing restricts what follows.
      leaf = kind === 'fence' ? 'fence' : run?.[0] === '`' ? 'loose' : !all && !opened ? 'none' : 'indented'
      fence = run ?? ''
      code.set(at, next)
      return false
    }
    if (interrupts || underline) {
      leaf = 'none'
      return false
    }
    if (kind === 'delimiter' && leaf === 'paragraph') {
      leaf = 'table'
      return false
    }
    bracket()
    const continues = leaf === 'paragraph'
    if (leaf !== 'table') leaf = 'paragraph'
    return continues
  }

  let previousEnd = from
  for (let at = from; at < source.length; at = lineEnd(at)) {
    const next = lineEnd(at)
    let contentEnd = next
    while (contentEnd > at && (source[contentEnd - 1] === '\n' || source[contentEnd - 1] === '\r')) contentEnd--
    if (!read(at, next, source.slice(at, contentEnd)) && previousEnd < at) blockBreaks.push(previousEnd, at)
    previousEnd = contentEnd
  }
  return { code, breaks, blockBreaks, brackets }
}

const lineBreakAt = (source: string, at: number) => source[at] === '\r' ? (source[at + 1] === '\n' ? 2 : 1) : source[at] === '\n' ? 1 : 0
// After a line break, the next line's quote markers and indentation; a blank line ends any definition part.
const continuationPrefix = /(?: {0,3}>)*[ \t]*/y
const blankAfterPrefix = (source: string, at: number) => {
  continuationPrefix.lastIndex = at
  continuationPrefix.exec(source)
  const end = continuationPrefix.lastIndex
  return { end, blank: end >= source.length || lineBreakAt(source, end) > 0 }
}

/**
 * The end of the line ending a reference definition that starts at `start`,
 * or 0. Its label, destination and title may each continue on the next line,
 * as micromark reads them; nothing but a blank line or the source end stops one.
 */
function definitionEnd(source: string, start: number): number {
  let at = start + 1
  let label = false
  for (let size = 0; source[at] !== ']'; size++) {
    const char = source[at]
    if (char === undefined || char === '[' || size > 999) return 0
    const breakLength = lineBreakAt(source, at)
    if (breakLength) {
      const after = blankAfterPrefix(source, at + breakLength)
      if (after.blank) return 0
      at = after.end
      continue
    }
    if (!/\s/.test(char)) label = true
    at += char === '\\' && source[at + 1] && !lineBreakAt(source, at + 1) ? 2 : 1
  }
  if (!label || source[++at] !== ':') return 0
  const gap = (from: number) => {
    let end = from
    while (source[end] === ' ' || source[end] === '\t') end++
    const breakLength = lineBreakAt(source, end)
    if (!breakLength) return { end, broke: false }
    const after = blankAfterPrefix(source, end + breakLength)
    return after.blank ? null : { end: after.end, broke: true }
  }
  const beforeDestination = gap(at + 1)
  if (!beforeDestination) return 0
  at = beforeDestination.end
  if (source[at] === '<') {
    for (at++; source[at] !== '>'; at++) {
      if (source[at] === undefined || source[at] === '<' || lineBreakAt(source, at)) return 0
      if (source[at] === '\\') at++
    }
    at++
  } else {
    const destination = at
    let depth = 0
    for (; at < source.length && !/[\s\p{Cc}]/u.test(source[at]!); at++) {
      if (source[at] === '\\') at++
      else if (source[at] === '(') depth++
      else if (source[at] === ')' && --depth < 0) break
    }
    if (at === destination || depth !== 0) return 0
  }
  const lineEndFrom = (from: number) => {
    let end = from
    while (source[end] === ' ' || source[end] === '\t') end++
    const breakLength = lineBreakAt(source, end)
    return end >= source.length ? end : breakLength ? end + breakLength : -1
  }
  const afterDestination = lineEndFrom(at)
  const beforeTitle = gap(at)
  const opener = beforeTitle && beforeTitle.end > at ? source[beforeTitle.end] : undefined
  const title = opener === '"' || opener === "'" || opener === '(' ? beforeTitle!.end : -1
  if (title >= 0) {
    const closer = source[title] === '(' ? ')' : source[title]!
    let end = title + 1
    for (; source[end] !== closer; end++) {
      if (source[end] === undefined || (closer === ')' && source[end] === '(')) { end = -1; break }
      const breakLength = lineBreakAt(source, end)
      if (breakLength) {
        const after = blankAfterPrefix(source, end + breakLength)
        if (after.blank) { end = -1; break }
        end = after.end - 1
      } else if (source[end] === '\\') end++
    }
    const titled = end < 0 ? -1 : lineEndFrom(end + 1)
    if (titled >= 0) return titled
    if (!beforeTitle!.broke) return 0
  }
  return afterDestination < 0 ? 0 : afterDestination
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
  let closers: Map<number, number[]> | undefined
  const codeRuns = () => {
    if (closers) return closers
    closers = new Map<number, number[]>()
    for (const match of source.matchAll(/`+/g)) {
      const starts = closers.get(match[0].length)
      if (starts) starts.push(match.index)
      else closers.set(match[0].length, [match.index])
    }
    return closers
  }
  let cursor = 0
  if (/^\uFEFF?---/.test(source)) {
    const closing = /^---\s*$/gm
    closing.lastIndex = lineEnd(0)
    const end = closing.exec(source)
    cursor = end ? lineEnd(end.index) : source.length
    protect(0, cursor)
  }
  const { code, breaks, blockBreaks, brackets } = blockStructure(source, cursor, lineEnd)
  for (let i = 0; i < blockBreaks.length; i += 2) protect(blockBreaks[i]!, blockBreaks[i + 1]!)
  let defined = 0
  for (const start of brackets) {
    if (start < defined) continue
    const end = definitionEnd(source, start)
    if (end) protect(start, defined = end)
  }
  while (cursor < source.length) {
    const block = lineStart(cursor) ? code.get(cursor) : undefined
    if (block) {
      protect(cursor, block); cursor = block; continue
    }
    if (source[cursor] === '`') {
      backtickRun.lastIndex = cursor
      const runEnd = cursor + backtickRun.exec(source)![0].length
      const close = firstAfter(codeRuns().get(runEnd - cursor) ?? [], runEnd - 1)
      // A line that certainly ends the paragraph ends any span still open before its closing run.
      const paragraphEnd = firstAfter(breaks, cursor) ?? source.length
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
