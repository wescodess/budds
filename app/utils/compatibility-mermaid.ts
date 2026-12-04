import { MERMAID_LIMITS } from './passive-mermaid'

const GENERIC_ACCESSIBLE_NAME = 'Diagram'
const MAX_BLOCK_DEPTH = 4

type Family = 'flowchart' | 'sequence' | 'class' | 'mindmap'
type Tally = { entities: Set<string>; edges: number; depth: number; classBody: boolean; description: string; work: number; budget: number }

// Every scan below is linear, so validation cost is metered in characters read
// against MERMAID_LIMITS.work. Exceeding that deterministic ceiling refuses the diagram.
const STATEMENT_PASSES = 16

class WorkBudgetExceeded extends Error {}

function spend(tally: Tally, units: number) {
  tally.work += units
  if (tally.work > tally.budget) throw new WorkBudgetExceeded()
}

const space = /\s/
const isSpace = (char: string | undefined) => char !== undefined && space.test(char)

// Mermaid's lexers read most of these as whitespace or line breaks, so they could hide a statement from this scan.
const hiddenCharacter = /(?![ \t\n‌‍])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Zs}]/u
const comment = /^%%[^{}]*$/

const refusedAnywhere = [
  /%%/, /^-{3,}$/,
  /:::/, /::\s*icon\b/i, /@\s*\{/, /\bfa[a-z]*\s*:\s*fa-/i,
  /\$\$/, /"\s*`/, /&#?\w+;|#\w+;/,
  /:\/\/|\/\/\S|\bwww\.|\b(?:javascript|vbscript|mailto)\s*:|\bdata:[\w-]+\/|\burl\s*\(/i,
]

const refusedStatements: Record<Family, readonly string[]> = {
  flowchart: ['click', 'call', 'callback', 'href', 'style', 'linkStyle', 'classDef', 'class', 'cssClass'],
  sequence: ['link', 'links', 'properties', 'details', 'click', 'href', 'style', 'classDef', 'class'],
  class: ['click', 'call', 'callback', 'link', 'href', 'style', 'classDef', 'cssClass'],
  mindmap: [],
}
const flowchartKeywords = new Set(refusedStatements.flowchart)
const colourBlock = /^(?:rect|box)\b/i
const longerIdentifier = /^-?[\p{L}\p{N}_]/u
const classMemberUse = /^\s*[(:]/
// Flowchart and class lexing is case-sensitive, and a sequence keyword needs a following name, so a differently cased word used as a node stays a node.
const nodeUse = /^(?:[[({>]|\s*(?:[xo<]?(?:--|==|-\.|~~)|->|<<|<\||\.\.|\*--|o--))/

function opensRefusedStatement(statement: string, family: Family): boolean {
  if (family === 'sequence' && colourBlock.test(statement)) return true
  const word = /^[\p{L}\p{N}_]+/u.exec(statement)?.[0]
  const keyword = word && refusedStatements[family].find(candidate => candidate.toLowerCase() === word.toLowerCase())
  if (!word || !keyword) return false
  const rest = statement.slice(word.length)
  if (longerIdentifier.test(rest) || (family === 'class' && classMemberUse.test(rest))) return false
  return word === keyword || !nodeUse.test(rest)
}

const tagLike = /<[a-z/!?]|<\s+[a-z/!?][^<>]*>/i
const lineBreakToken = /<br\/?>(?!>)/g
const labelHasMarkup = (label: string) => tagLike.test(label.replace(lineBreakToken, ' '))
// Mermaid's SVG text path erases this sign from flowchart labels, which would change what a diagram says.
const flowLabelRefused = (label: string) => labelHasMarkup(label) || label.replace(lineBreakToken, ' ').includes('>')

const slantedShape = /(?<=[\p{L}\p{N}_])\[(?:\\[^\\[\]]*[\\/]|\/[^\\[\]]*\\)\]/gu
const asymmetricOwner = /[\p{L}\p{N}_\0]$/u
const pipeLabel = /\|([^|]*)\|/g
const quotedLabel = /"([^"]*)"/g
const opening = new Set(['[', '(', '{'])
const closing = new Set([']', ')', '}'])

type InlineEdge = { open: string; close: string; blocked: (code: string, at: number) => boolean; tail: string }
const charIn = (chars: string, char: string | undefined) => char !== undefined && chars.includes(char)
const blockedBy = (chars: string) => (code: string, at: number) =>
  charIn(chars, code[at]) || (charIn('xo', code[at]) && isSpace(code[at + 1]))
// Mermaid's `A-- label -->`, `A== label ==>` and `A-. label .->` forms.
const inlineEdges: InlineEdge[] = [
  { open: '--', close: '--', blocked: blockedBy('->=.'), tail: '-' },
  { open: '==', close: '==', blocked: blockedBy('=>-'), tail: '=' },
  { open: '-.', close: '.-', blocked: (code, at) => charIn('-.', code[at]), tail: '' },
]
// A dot run is only read from its first dot, so failed link attempts cannot rescan it.
const flowLink = /(?<![\p{L}\p{N}_])[xo<]?(?:--+[-xo>]|==+[=xo>]|-?(?<!\.)\.+-[xo>]?|~~~+)|--+[-xo>]|==+[=xo>]|-?(?<!\.)\.+-[xo>]?|~~~+/gu
const flowDirection = /^direction\s+(?:TD|TB|BT|LR|RL)$/

/** Replaces matched bracket groups, innermost first, in one pass. A group's own label keeps a placeholder for each nested group. */
function extractBrackets(code: string, labels: string[], tally: Tally): string {
  spend(tally, code.length)
  const groups: string[] = ['']
  const openers: string[] = []
  for (const char of code) {
    if (opening.has(char)) {
      openers.push(char)
      groups.push('')
    } else if (closing.has(char) && openers.length) {
      openers.pop()
      labels.push(groups.pop()!)
      groups[groups.length - 1] += '\0'
    } else groups[groups.length - 1] += char
  }
  while (openers.length) {
    const unclosed = openers.pop()! + groups.pop()!
    groups[groups.length - 1] += unclosed
  }
  return groups[0]!
}

/** Finds the first `close` at or after each offset, so every edge attempt is constant time. */
function nextOccurrences(code: string, close: string): Int32Array {
  const next = new Int32Array(code.length + 1).fill(-1)
  for (let i = code.length - 2; i >= 0; i--) {
    next[i] = code[i] === close[0] && code[i + 1] === close[1] ? i : next[i + 1]!
  }
  return next
}

/**
 * Reads inline edge labels and asymmetric `id>label]` shapes left to right, as
 * Mermaid's lexer meets them, so neither can open inside the other's label.
 */
function extractFlowLabels(code: string, labels: string[], tally: Tally): string {
  spend(tally, (2 * inlineEdges.length + 1) * code.length)
  const closes = inlineEdges.map(edge => nextOccurrences(code, edge.close))
  const closed = inlineEdges.map(() => false)
  let asymmetricClosed = false
  let result = ''
  let copied = 0
  let replaced: string | undefined
  const before = (at: number) => at === copied ? replaced : code[at - 1]
  for (let at = 0; at < code.length; at++) {
    if (code[at] === '>' && !asymmetricClosed && asymmetricOwner.test(before(at) ?? '')) {
      const end = code.indexOf(']', at)
      if (end < 0) {
        asymmetricClosed = true
        continue
      }
      labels.push(code.slice(at + 1, end))
      result += `${code.slice(copied, at)}\0`
      copied = end + 1
      replaced = '\0'
      at = end
      continue
    }
    if (charIn('-=.', before(at))) continue
    const index = inlineEdges.findIndex((edge, i) => !closed[i] && code[at] === edge.open[0] && code[at + 1] === edge.open[1] && !edge.blocked(code, at + 2))
    if (index < 0) continue
    const edge = inlineEdges[index]!
    const close = closes[index]![at + 2]!
    if (close < 0) {
      closed[index] = true
      continue
    }
    let start = at + 2
    while (start < close && isSpace(code[start])) start++
    let end = close
    while (end > start && isSpace(code[end - 1])) end--
    labels.push(start === close ? code[close - 1]! : code.slice(start, end))
    let after = close + 2
    if (edge.tail) while (code[after] === edge.tail) after++
    if (charIn('xo>', code[after])) after++
    result += `${code.slice(copied, at)} --> `
    copied = after
    replaced = ' '
    at = after - 1
  }
  return result + code.slice(copied)
}

/** Separates what Mermaid reads as label text from the identifiers and operators around it. */
function flowchartView(statement: string, tally: Tally): { code: string; labels: string[] } {
  const labels: string[] = []
  const extract = (pattern: RegExp, replacement: string, code: string) => code.replace(pattern, (_match, label: string) => {
    labels.push(label)
    return replacement
  })
  const code = extractBrackets(extract(pipeLabel, '\0', extract(quotedLabel, '\0', statement)), labels, tally)
  return { code: extractFlowLabels(code, labels, tally), labels }
}

function flowchartStatement(statement: string, tally: Tally): boolean {
  const opensSubgraph = /^subgraph(?:\s|$)/i.test(statement)
  if (opensSubgraph ? statement.includes('\\') : statement.replace(slantedShape, '').includes('\\')) return false
  const { code, labels } = flowchartView(statement, tally)
  if (tagLike.test(code) || labels.some(flowLabelRefused)) return false
  if (flowDirection.test(statement)) return true
  if (statement === 'end') return --tally.depth >= 0
  if (opensSubgraph) {
    tally.entities.add(`subgraph:${statement}`)
    return ++tally.depth <= MAX_BLOCK_DEPTH
  }
  tally.edges += code.match(flowLink)?.length ?? 0
  for (const id of code.replace(flowLink, ' ').split(/[\s&\0]+/)) {
    if (flowchartKeywords.has(id)) return false
    if (id) tally.entities.add(id)
  }
  return true
}

const sequenceArrow = /<<-->>|<<->>|-->>|->>|-->|->|--x|-x|--\)|-\)/
const sequenceNote = /^(note\s+(?:left of|right of|over)\s+)([^:]*):(.*)$/iu
const sequenceDeclarationHead = /^(?:create\s+)?(?:participant|actor)\s+/iuy
const sequenceAlias = /as\s/iuy

const trimmedEnd = (text: string, start: number, end: number) => {
  while (end > start && isSpace(text[end - 1])) end--
  return end
}
const trimmedStart = (text: string, start: number, end: number) => {
  while (start < end && isSpace(text[start])) start++
  return start
}

/** `sender arrow receiver: text`, read in one pass: everything before the first colon, then the leftmost arrow. */
function sequenceMessage(statement: string): [string, string, string] | null {
  const colon = statement.indexOf(':')
  if (colon < 0) return null
  const head = statement.slice(0, colon)
  const arrow = sequenceArrow.exec(head)
  if (!arrow) return null
  let receiver = arrow.index + arrow[0].length
  if (charIn('+-', head[receiver])) receiver++
  receiver = trimmedStart(head, receiver, head.length)
  return [head.slice(0, trimmedEnd(head, 0, arrow.index)), head.slice(receiver, trimmedEnd(head, receiver, head.length)), statement.slice(colon + 1)]
}

/** `participant Name as Alias`; the name ends at the first whitespace run followed by `as`. */
function sequenceDeclaration(statement: string): [string, string] | null {
  sequenceDeclarationHead.lastIndex = 0
  if (!sequenceDeclarationHead.test(statement)) return null
  const start = sequenceDeclarationHead.lastIndex
  if (start >= statement.length) return null
  for (let at = start + 1; at < statement.length; at++) {
    if (!isSpace(statement[at])) continue
    const runEnd = trimmedStart(statement, at, statement.length)
    sequenceAlias.lastIndex = runEnd
    if (sequenceAlias.test(statement)) return [statement.slice(start, at), statement.slice(trimmedStart(statement, runEnd + 2, statement.length))]
    at = runEnd
  }
  return [statement.slice(start), '']
}
const sequenceBlock = /^(?:loop|alt|opt|par|par_over|critical|break)(?:\s|$)/i

function sequenceStatement(statement: string, tally: Tally): boolean {
  // Mermaid reads the rest of the line as a comment, which would silently cut the text.
  if (statement.includes('#')) return false
  if (/^end$/i.test(statement)) return --tally.depth >= 0
  if (sequenceBlock.test(statement)) {
    if (tagLike.test(statement)) return false
    return ++tally.depth <= MAX_BLOCK_DEPTH
  }
  const note = statement.includes(':') ? sequenceNote.exec(statement) : null
  if (note) {
    const targets = note[2]!.split(',').map(target => target.trim())
    targets.forEach(target => tally.entities.add(target))
    return !tagLike.test(note[2]!) && !labelHasMarkup(note[3]!)
  }
  const declared = sequenceDeclaration(statement)
  if (declared) {
    tally.entities.add(declared[0])
    return !tagLike.test(declared[0]) && !labelHasMarkup(declared[1])
  }
  const message = sequenceMessage(statement)
  if (message) {
    tally.edges++
    tally.entities.add(message[0]).add(message[1])
    return !tagLike.test(message[0]) && !tagLike.test(message[1]) && !labelHasMarkup(message[2])
  }
  return !tagLike.test(statement)
}

const classAnnotation = /<<\w+>>/g
const classDeclaration = /^class\s+(`[^`]+`|[^\s{["~:]+)/
const classRelation = /^(`[^`]+`|[^\s"~:]+)(?:~[^~]*~)?(?:\s+"[^"]*")?\s*(?:<\||\*|o|<|\(\))?(?:--|\.\.)(?:\|>|\*|o|>|\(\))?\s*(?:"[^"]*"\s*)?(`[^`]+`|[^\s"~:]+)/
const classMemberOf = /^(`[^`]+`|[^\s"~:]+)(?:~[^~]*~)?\s*:/
const classAnnotated = /^<<\w+>>\s+(\S+)/
const classNoteFor = /^note\s+for\s+(\S+)/

function classStatement(statement: string, tally: Tally): boolean {
  if (tagLike.test(statement.replace(classAnnotation, ''))) return false
  if (tally.classBody) {
    if (!statement.includes('}')) return true
    tally.classBody = false
    return !statement.slice(statement.indexOf('}') + 1).trim()
  }
  const declared = classDeclaration.exec(statement)
  if (declared) {
    tally.entities.add(declared[1]!)
    tally.classBody = /\{\s*$/.test(statement)
    return true
  }
  const related = classRelation.exec(statement)
  if (related) {
    tally.edges++
    tally.entities.add(related[1]!).add(related[2]!)
    return true
  }
  const named = classMemberOf.exec(statement) ?? classAnnotated.exec(statement) ?? classNoteFor.exec(statement)
  if (named) tally.entities.add(named[1]!)
  return true
}

function mindmapStatement(statement: string, tally: Tally): boolean {
  tally.entities.add(`node:${tally.entities.size}`)
  return !tagLike.test(statement)
}

const statementHandlers: Record<Family, (statement: string, tally: Tally) => boolean> = {
  flowchart: flowchartStatement, sequence: sequenceStatement, class: classStatement, mindmap: mindmapStatement,
}

function familyOf(header: string): Family | null {
  if (/^(?:flowchart|graph)(?:[ \t]+(?:TD|TB|BT|LR|RL))?$/.test(header)) return 'flowchart'
  if (header === 'sequenceDiagram') return 'sequence'
  if (header === 'classDiagram' || header === 'classDiagram-v2') return 'class'
  return header === 'mindmap' ? 'mindmap' : null
}

function splitOutsideQuotes(line: string): string[] {
  const parts = ['']
  let quoted = false
  for (const char of line) {
    if (char === '"') quoted = !quoted
    if (char === ';' && !quoted) parts.push('')
    else parts[parts.length - 1] += char
  }
  return parts
}

const accessibility = /^acc(title|descr)\s*:\s*(.*)$/i

function statementsOf(line: string, family: Family): string[] | null {
  if (family === 'mindmap') return [line]
  if (family !== 'flowchart' || accessibility.test(line)) return line.split(';')
  // A label's closing quote may be on another line, where this scan cannot tell text from statements.
  return (line.match(/"/g)?.length ?? 0) % 2 ? null : splitOutsideQuotes(line)
}

/**
 * The V1 and chat source gate. It refuses configuration, interaction, styling,
 * HTML and resource constructs and leaves other syntax to Mermaid's parser;
 * sanitizeGeneratedMermaidSvg remains the boundary. Session content keeps
 * validatePassiveMermaid.
 */
export function validateCompatibilityMermaid(source: string, budget: number = MERMAID_LIMITS.work): { description: string } | null {
  if (source.length > MERMAID_LIMITS.source) return null
  const tally: Tally = { entities: new Set(), edges: 0, depth: 0, classBody: false, description: '', work: 0, budget }
  try {
    return validate(source, tally)
  } catch (error) {
    if (error instanceof WorkBudgetExceeded) return null
    throw error
  }
}

function validate(source: string, tally: Tally): { description: string } | null {
  spend(tally, 4 * source.length)
  const normalized = source.replace(/\r\n/g, '\n')
  if (hiddenCharacter.test(normalized)) return null
  const lines = normalized.split('\n').map(line => line.trim()).filter(line => line && !comment.test(line))
  const header = lines[0]?.split(';')[0] ?? ''
  const family = familyOf(header.trim())
  if (!family) return null
  for (const line of lines) {
    spend(tally, refusedAnywhere.length * (line.length + 1))
    if (refusedAnywhere.some(pattern => pattern.test(line))) return null
  }
  if ((family === 'class' || family === 'mindmap') && header !== lines[0]) return null
  if (family !== 'flowchart' && normalized.includes('\\')) return null

  const [, ...firstLine] = lines[0]!.split(';')
  for (const line of [firstLine.join(';'), ...lines.slice(1)]) {
    spend(tally, 2 * (line.length + 1))
    const statements = statementsOf(line, family)
    if (!statements) return null
    for (const part of statements) {
      const statement = part.trim()
      if (!statement) continue
      spend(tally, STATEMENT_PASSES * (statement.length + 1))
      if (opensRefusedStatement(statement, family)) return null
      const described = family === 'mindmap' || tally.classBody ? null : accessibility.exec(statement)
      if (described) {
        const text = described[2]!.trim()
        if (/[<>\\]/.test(text) || text.length > MERMAID_LIMITS.description) return null
        if (described[1]!.toLowerCase() === 'descr') {
          if (tally.description) return null
          tally.description = text
        }
        continue
      }
      if (!statementHandlers[family](statement, tally)) return null
      if (tally.edges > MERMAID_LIMITS.edges || tally.entities.size > MERMAID_LIMITS.entities) return null
    }
  }
  if (tally.depth !== 0 || tally.classBody || tally.entities.size === 0) return null
  return { description: tally.description || GENERIC_ACCESSIBLE_NAME }
}
