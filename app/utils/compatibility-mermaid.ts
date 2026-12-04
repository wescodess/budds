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

// Read over the whole comment-free source, as Mermaid's lexers match across line breaks.
// Mermaid matches `accDescr {` across lines and lets an empty `accDescr:` take the next line.
// Its `direction` rule takes the rest of the line from any token, hiding a `subgraph` or `end` there.
const refusedAnywhere = [
  /%%/, /^-{3,}$/m,
  /:::|^(?!direction[ \t]+(?:TB|BT|RL|LR|TD)$).*direction\s+(?:TB|BT|RL|LR|TD)/m,
  /::\s*icon\b/i, /@\s*\{|\bacc(?:Title|Descr)(?:\s*\{|[ \t]*\n\s*:)/i, /\bfa[a-z]*\s*:\s*fa-/i,
  /\$\$/, /"\s*`/, /&#?\w+;|#\w+;/,
  /:\/\/|\/\/\S|\bwww\.|\b(?:javascript|vbscript|mailto)\s*:|\bdata:[\w-]+\/|\burl\s*\(/i,
]

const refusedStatements: Record<Family, readonly string[]> = {
  flowchart: ['click', 'call', 'callback', 'href', 'style', 'linkStyle', 'classDef', 'class', 'cssClass'],
  sequence: ['link', 'links', 'properties', 'details', 'click', 'href', 'style', 'classDef', 'class'],
  class: ['click', 'call', 'callback', 'link', 'href', 'style', 'classDef', 'cssClass'],
  mindmap: [],
}
// Mermaid's flowchart lexer tries these before a node name at every token start, so `end-x` or `""end` still reads `end`.
const flowchartKeyword = /(?:(?:call|href|click)(?:\s|$)|(?:style|default|linkStyle|interpolate|classDef|class|flowchart-elk|swimlane-beta|graph|flowchart|subgraph|end|_self|_blank|_parent|_top)\b)/y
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
// A dot run is only read from its first dot, so failed link attempts cannot rescan it.
const flowLink = /(?<![\p{L}\p{N}_])[xo<]?(?:--+[-xo>]|==+[=xo>]|-?(?<!\.)\.+-[xo>]?|~~~+)|--+[-xo>]|==+[=xo>]|-?(?<!\.)\.+-[xo>]?|~~~+/gu
const flowDirection = /^direction\s+(?:TD|TB|BT|LR|RL)$/

const FLOW_PASSES = 8
const charIn = (chars: string, char: string | undefined) => char !== undefined && chars.includes(char)
// Characters Mermaid reads into one node name; a `-` joins only when no link can start at it.
const nodeCharacter = /[A-Za-z0-9!"#$%&'*+.`?\\_/]/
const idBreak = /[\s"[\](){}|]/
type EdgeFamily = 'solid' | 'thick' | 'dotted'
type Frame = 'text' | 'trapezoid' | 'ellipse'
type FlowStatement = { text: string; code: string; labels: string[]; keywords: string[] }
const describes = /acc(?:Title|Descr)\s*:/y

function runLengths(code: string, char: string): Int32Array {
  const runs = new Int32Array(code.length + 2)
  for (let i = code.length - 1; i >= 0; i--) runs[i] = code[i] === char ? runs[i + 1]! + 1 : 0
  return runs
}

/**
 * Splits a line into statements and separates what Mermaid reads as label text
 * from the identifiers and operators around it, in one left-to-right pass that
 * follows Mermaid's flowchart lexer: a string, an edge label or a shape's text
 * runs to its own closing token, nothing inside it can open another, and only
 * a `;` outside all of them ends a statement. A construct left open, or text
 * Mermaid cannot lex, refuses the line.
 */
function flowchartStatements(line: string, tally: Tally): FlowStatement[] | null {
  spend(tally, FLOW_PASSES * line.length)
  const s = line
  const n = s.length
  const dashes = runLengths(s, '-')
  const equals = runLengths(s, '=')
  const dots = runLengths(s, '.')
  const nextQuote = new Int32Array(n + 1).fill(-1)
  const lastAt = new Int32Array(n + 1).fill(-1)
  for (let i = n - 1; i >= 0; i--) {
    nextQuote[i] = s[i] === '"' ? i : nextQuote[i + 1]!
    const breaks = idBreak.test(s[i]!)
    // Mermaid's edge identifier ends at an `@` followed by anything but `{`, `"` or the end.
    const endsId = s[i] === '@' && i + 1 < n && !charIn('{"', s[i + 1])
    lastAt[i] = breaks ? -1 : lastAt[i + 1]! >= 0 ? lastAt[i + 1]! : endsId ? i : -1
  }
  const statements: FlowStatement[] = []
  let labels: string[] = []
  let code: string[] = []
  let keywords: string[] = []
  let statementStart = 0
  const endStatement = (end: number) => {
    statements.push({ text: s.slice(statementStart, end), code: code.join(''), labels, keywords })
    labels = []
    code = []
    keywords = []
    statementStart = end + 1
  }

  const prefixed = (at: number) => charIn('xo<', s[at]) ? at + 1 : at
  // A run of three, or two then `x`, `o` or `>`, closes a link; two alone open a labelled edge.
  const runLink = (runs: Int32Array, at: number) => {
    const length = runs[at]!
    if (length < 2) return { end: 0, opens: false }
    if (length >= 3 || charIn('xo>', s[at + 2])) return { end: at + length + (charIn('xo>', s[at + length]) ? 1 : 0), opens: false }
    return { end: at + 2, opens: true }
  }
  const dottedLink = (at: number) => {
    const first = s[at] === '-' ? at + 1 : at
    const length = dots[first]!
    if (length && s[first + length] === '-') return first + length + 1 + (charIn('xo>', s[first + length + 1]) ? 1 : 0)
    return 0
  }
  /** A link operator at `at`, as Mermaid's rules try them in order. */
  const linkAt = (at: number): { end: number; opens?: EdgeFamily } | null => {
    const core = prefixed(at)
    const solid = runLink(dashes, core)
    if (solid.end) return solid.opens ? { end: solid.end, opens: 'solid' } : { end: solid.end }
    const thick = runLink(equals, core)
    if (thick.end) return thick.opens ? { end: thick.end, opens: 'thick' } : { end: thick.end }
    const dotted = dottedLink(core)
    if (dotted) return { end: dotted }
    if (s[core] === '-' && s[core + 1] === '.') return { end: core + 2, opens: 'dotted' }
    if (s.startsWith('~~~', at)) {
      let end = at + 3
      while (s[end] === '~') end++
      return { end }
    }
    return null
  }
  const closesEdge = (family: EdgeFamily, at: number) => {
    const core = prefixed(at)
    if (family === 'dotted') return dottedLink(core)
    const link = runLink(family === 'solid' ? dashes : equals, core)
    return link.opens ? 0 : link.end
  }
  const stringEnd = (open: number) => {
    const close = nextQuote[open + 1]!
    return close < 0 ? 0 : close + 1
  }
  const shapeOpener = (at: number): [number, Frame] | null => {
    if (s.startsWith('(((', at)) return [3, 'text']
    const two = s.slice(at, at + 2)
    if (two === '(-') return [2, 'ellipse']
    if (two === '[/' || two === '[\\') return [2, 'trapezoid']
    if (two === '([' || two === '[[' || two === '[(') return [2, 'text']
    return charIn('([{', s[at]) ? [1, 'text'] : null
  }
  /** The next token inside shape text: one that closes or opens a frame, plain text, or null where Mermaid's lexer fails. */
  const shapeToken = (frame: Frame, at: number): { length: number; opens?: Frame; closes?: true } | null => {
    if (s.startsWith('~~~', at)) {
      let end = at + 3
      while (s[end] === '~') end++
      return { length: end - at }
    }
    const pair = s.slice(at, at + 2)
    const closer = frame === 'text'
      ? s.startsWith(')))', at) ? 3 : ['])', ']]', ')]'].includes(pair) ? 2 : charIn(')]}|', s[at]) ? 1 : 0
      : frame === 'trapezoid'
        ? charIn('\\(?=])/', s[at]) && s[at + 1] === ']' ? 2 : 0
        : charIn('-/)', s[at]) && s[at + 1] === ')' ? 2 : 0
    if (closer) return { length: closer, closes: true }
    const opener = shapeOpener(at)
    if (opener) return { length: opener[0], opens: opener[1] }
    if (frame === 'trapezoid' && !charIn('/\\', s[at])) {
      let end = at
      while (end < n && !charIn('\\[](){}/', s[end])) end++
      return end > at ? { length: end - at } : null
    }
    return frame !== 'text' && charIn('()[]{}', s[at]) ? null : { length: 1 }
  }

  let at = 0
  scan: while (at < n) {
    const char = s[at]!
    describes.lastIndex = at
    if (char === 'a' && describes.test(s)) {
      // Mermaid reads the rest of the line as the title or description, `;` included.
      endStatement(at)
      statements.push({ text: s.slice(at), code: '', labels: [], keywords: [] })
      return statements
    }
    if (char === '"') {
      const end = stringEnd(at)
      if (!end) return null
      labels.push(s.slice(at + 1, end - 1))
      code.push('\0')
      at = end
      continue
    }
    if (isSpace(char)) {
      code.push(char)
      at++
      continue
    }
    flowchartKeyword.lastIndex = at
    const keyword = flowchartKeyword.exec(s)
    if (keyword) {
      keywords.push(keyword[0].trim())
      code.push(keyword[0])
      at += keyword[0].length
      continue
    }
    const edgeId = lastAt[at]!
    if (edgeId > at) {
      code.push(s.slice(at, edgeId + 1))
      at = edgeId + 1
      continue
    }
    if (/[0-9]/.test(char)) {
      let end = at + 1
      while (/[0-9]/.test(s[end] ?? '')) end++
      code.push(s.slice(at, end))
      at = end
      continue
    }
    if (char === ';') {
      endStatement(at)
      at++
      continue
    }
    if (charIn('#:&,*', char)) {
      code.push(char)
      at++
      continue
    }
    const link = linkAt(at)
    if (link?.opens) {
      let cursor = link.end
      while (cursor < n) {
        if (s[cursor] === '"') {
          cursor = stringEnd(cursor)
          if (!cursor) return null
          continue
        }
        const close = closesEdge(link.opens, cursor)
        if (close) {
          labels.push(s.slice(link.end, cursor).trim())
          code.push(' --> ')
          at = close
          continue scan
        }
        cursor++
      }
      return null
    }
    if (link) {
      code.push(' --> ')
      at = link.end
      continue
    }
    if (s.startsWith('[|', at)) {
      code.push('[|')
      at += 2
      continue
    }
    const shape = charIn('|>', char) ? [1, 'text'] as const : shapeOpener(at)
    if (shape) {
      const frames: Frame[] = [shape[1]]
      let cursor = at + shape[0]
      while (frames.length) {
        if (cursor >= n) return null
        if (s[cursor] === '"') {
          cursor = stringEnd(cursor)
          if (!cursor) return null
          continue
        }
        const token = shapeToken(frames.at(-1)!, cursor)
        if (!token) return null
        if (token.closes) frames.pop()
        else if (token.opens) frames.push(token.opens)
        cursor += token.length
        if (!frames.length) labels.push(s.slice(at + shape[0], cursor - token.length))
      }
      code.push('\0')
      at = cursor
      continue
    }
    if (s.startsWith('\\|', at)) {
      code.push('\\|')
      at += 2
      continue
    }
    let end = at
    while (end < n && (nodeCharacter.test(s[end]!) || (s[end] === '-' && end + 1 < n && !charIn('>-.', s[end + 1])))) end++
    end = Math.max(end, at + 1)
    code.push(s.slice(at, end))
    at = end
  }
  endStatement(n)
  return statements
}

function flowchartStatement(statement: string, tally: Tally, view?: FlowStatement): boolean {
  const opensSubgraph = /^subgraph(?:\s|$)/i.test(statement)
  if (opensSubgraph ? statement.includes('\\') : statement.replace(slantedShape, '').includes('\\')) return false
  const lexed = view ?? flowchartStatements(statement, tally)?.[0]
  if (!lexed || lexed.text.trim() !== statement) return false
  const { code, labels, keywords } = lexed
  // A keyword anywhere but at the start of its own statement would open or close a block, or style a node, unseen.
  if (keywords.length > 1 || (keywords.length && !(statement === 'end' || (opensSubgraph && keywords[0] === 'subgraph')))) return false
  // Any `>` left outside a link would open label text Mermaid draws without it, and
  // a `;` left in code (inside an edge identifier) would hide a statement from these checks.
  if (tagLike.test(code) || labels.some(flowLabelRefused) || /[>;]/.test(code.replace(flowLink, ' '))) return false
  if (flowDirection.test(statement)) return true
  if (statement === 'end') return --tally.depth >= 0
  if (opensSubgraph) {
    tally.entities.add(`subgraph:${statement}`)
    return ++tally.depth <= MAX_BLOCK_DEPTH
  }
  // `A & B --> C & D` draws an edge from every node on one side to every node on the other.
  const groups = code.split(flowLink).map(group => group.split('&').length)
  for (let at = 1; at < groups.length; at++) tally.edges += groups[at - 1]! * groups[at]!
  for (const id of code.replace(flowLink, ' ').split(/[\s&\0]+/)) {
    if (id) tally.entities.add(id)
  }
  return true
}

const sequenceArrow = /<<-->>|<<->>|\/\/--|\/\|--|-->>|--\/\/|--\|\/|->>|-->|-\/\/|-\|\/|->|--x|-x|--\)|-\)|\/\/-|\/\|-/
const sequenceCommand = /^(?:autonumber|activate|deactivate|destroy|else|and|option|title)\b/i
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
function sequenceMessage(statement: string): { from: string; to: string; text: string; activates: boolean } | null {
  const colon = statement.indexOf(':')
  if (colon < 0) return null
  const head = statement.slice(0, colon)
  const arrow = sequenceArrow.exec(head)
  if (!arrow) return null
  let receiver = arrow.index + arrow[0].length
  const activates = charIn('+-', head[receiver])
  if (activates) receiver++
  receiver = trimmedStart(head, receiver, head.length)
  return { from: head.slice(0, trimmedEnd(head, 0, arrow.index)), to: head.slice(receiver, trimmedEnd(head, receiver, head.length)), text: statement.slice(colon + 1), activates }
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
  const declared = sequenceDeclaration(statement)
  if (declared) {
    tally.entities.add(declared[0])
    return !tagLike.test(declared[0]) && !labelHasMarkup(declared[1])
  }
  // Everything else draws something, notes, activations and block edges included, so each counts as an edge.
  tally.edges++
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
  const message = sequenceMessage(statement)
  if (message) {
    // A `()` central connection draws messages of its own.
    if (/[()]/.test(message.from + message.to)) return false
    if (message.activates) tally.edges++
    tally.entities.add(message.from).add(message.to)
    return !tagLike.test(message.from) && !tagLike.test(message.to) && !labelHasMarkup(message.text)
  }
  // Anything else could be a message this scan does not count, so only known commands pass.
  return sequenceCommand.test(statement) && !tagLike.test(statement)
}

const classAnnotation = /<<\w+>>/g
const className = '(`[^`]+`|[\\p{L}\\p{N}_]+(?:[-.][\\p{L}\\p{N}_]+)*)'
// Each optional part carries its own trailing spaces, so no two space runs meet and a failed match backtracks linearly.
const classGeneric = String.raw`(?:~[^~]*~\s*)?`
const classCardinality = String.raw`(?:"[^"]*"\s*)?`
const classLine = String.raw`(?:(?:<\||\*|o|<|\(\))\s*)?(?:--|\.\.)\s*(?:(?:\|>|\*|o|>|\(\))\s*)?`
const classDeclaration = new RegExp(String.raw`^class\s+${className}\s*${classGeneric}(?:\["[^"]*"\]\s*)?(?:<<\w+>>\s*)?(\{.*)?$`, 'u')
const classRelation = new RegExp(String.raw`^${className}\s*${classGeneric}${classCardinality}${classLine}${classCardinality}${className}\s*${classGeneric}(?::.*)?$`, 'u')
const classMemberOf = new RegExp(String.raw`^${className}\s*${classGeneric}:`, 'u')
const classAnnotated = new RegExp(String.raw`^<<\w+>>\s*${className}$`, 'u')
const classNote = new RegExp(String.raw`^note(?:\s+for\s+${className})?\s+"[^"]*"$`, 'u')
const classNamespace = new RegExp(String.raw`^namespace\s+${className}\s*\{$`, 'u')

/** Only the statements below pass; anything else could draw, link or style what this scan does not see. */
function classStatement(statement: string, tally: Tally): boolean {
  if (tagLike.test(statement.replace(classAnnotation, ''))) return false
  if (tally.classBody) {
    if (!statement.includes('}')) return true
    tally.classBody = false
    return !statement.slice(statement.indexOf('}') + 1).trim()
  }
  if (statement === '}') return --tally.depth >= 0
  if (flowDirection.test(statement)) return true
  const namespace = classNamespace.exec(statement)
  if (namespace) {
    tally.entities.add(`namespace:${namespace[1]}`)
    return ++tally.depth <= MAX_BLOCK_DEPTH
  }
  const declared = classDeclaration.exec(statement)
  if (declared) {
    tally.entities.add(declared[1]!)
    const body = declared[2]
    if (!body) return true
    const close = body.indexOf('}')
    if (close < 0) tally.classBody = true
    return close < 0 || (!body.slice(1, close).includes('{') && !body.slice(close + 1).trim())
  }
  const related = classRelation.exec(statement)
  if (related) {
    tally.edges++
    tally.entities.add(related[1]!).add(related[2]!)
    return true
  }
  const note = classNote.exec(statement)
  if (note) {
    tally.entities.add(`note:${tally.entities.size}`)
    if (note[1]) tally.entities.add(note[1])
    return true
  }
  const named = classMemberOf.exec(statement) ?? classAnnotated.exec(statement)
  if (named) tally.entities.add(named[1]!)
  return Boolean(named)
}

function mindmapStatement(statement: string, tally: Tally): boolean {
  tally.entities.add(`node:${tally.entities.size}`)
  return !tagLike.test(statement)
}

const statementHandlers: Record<Family, (statement: string, tally: Tally, view?: FlowStatement) => boolean> = {
  flowchart: flowchartStatement, sequence: sequenceStatement, class: classStatement, mindmap: mindmapStatement,
}

function familyOf(header: string): Family | null {
  if (/^(?:flowchart|graph)(?:[ \t]+(?:TD|TB|BT|LR|RL))?$/.test(header)) return 'flowchart'
  if (header === 'sequenceDiagram') return 'sequence'
  if (header === 'classDiagram' || header === 'classDiagram-v2') return 'class'
  return header === 'mindmap' ? 'mindmap' : null
}

// Mermaid's flowchart and class lexers are case-sensitive, so `ACCDESCR:` there is a node.
const accessibility: Record<Family, RegExp | null> = {
  flowchart: /^acc(Title|Descr)\s*:\s*(.*)$/, class: /^acc(Title|Descr)\s*:\s*(.*)$/, sequence: /^acc(title|descr)\s*:\s*(.*)$/i, mindmap: null,
}

function statementsOf(line: string, family: Family, tally: Tally): { text: string; view?: FlowStatement }[] | null {
  if (family === 'flowchart') {
    // A label still open at the line end would carry on into the next line, where this pass cannot follow it.
    return flowchartStatements(line, tally)?.map(view => ({ text: view.text, view })) ?? null
  }
  spend(tally, 2 * (line.length + 1))
  if (family === 'mindmap') return [{ text: line }]
  // A title or description runs to the line end, `;` included.
  const parts = line.split(';')
  const described = parts.findIndex(part => accessibility[family]!.test(part.trimStart()))
  const statements = described < 0 ? parts : [...parts.slice(0, described), parts.slice(described).join(';')]
  return statements.map(text => ({ text }))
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
  const joined = lines.join('\n')
  spend(tally, refusedAnywhere.length * (joined.length + 1))
  if (refusedAnywhere.some(pattern => pattern.test(joined))) return null
  if ((family === 'class' || family === 'mindmap') && header !== lines[0]) return null
  if (family !== 'flowchart' && normalized.includes('\\')) return null

  const [, ...firstLine] = lines[0]!.split(';')
  for (const line of [firstLine.join(';'), ...lines.slice(1)]) {
    const statements = statementsOf(line, family, tally)
    if (!statements) return null
    for (const { text, view } of statements) {
      const statement = text.trim()
      if (!statement) continue
      spend(tally, STATEMENT_PASSES * (statement.length + 1))
      if (opensRefusedStatement(statement, family)) return null
      const described = tally.classBody ? null : accessibility[family]?.exec(statement)
      if (described) {
        const text = described[2]!.trim()
        if (!text || /[<>\\]/.test(text) || text.length > MERMAID_LIMITS.description) return null
        if (described[1]!.toLowerCase() === 'descr') {
          if (tally.description) return null
          tally.description = text
        }
        continue
      }
      if (!statementHandlers[family](statement, tally, view)) return null
      if (tally.edges > MERMAID_LIMITS.edges || tally.entities.size > MERMAID_LIMITS.entities) return null
    }
  }
  if (tally.depth !== 0 || tally.classBody || tally.entities.size === 0) return null
  return { description: tally.description || GENERIC_ACCESSIBLE_NAME }
}
