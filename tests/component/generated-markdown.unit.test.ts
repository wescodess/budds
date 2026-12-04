import { describe, expect, it } from 'vitest'
import type { MDCElement, MDCNode, MDCRoot } from '@nuxtjs/mdc'
import { GENERATED_MARKDOWN_LIMITS, generatedTextFallback, parseGeneratedMarkdown, validateGeneratedLink } from '~/utils/generated-markdown'
import { MERMAID_LIMITS, validatePassiveMermaid } from '~/utils/passive-mermaid'
import { validateCompatibilityMermaid } from '~/utils/compatibility-mermaid'
import { compatibleDiagrams, disguisedRefusals, mermaidQuadraticSources, mermaidStallSources, modelStyleDiagrams, refusedDiagrams } from '../support/generated-content-fixtures'
import { normalizeAssistantCitations } from '~/utils/normalize-assistant-citations'

const context = { applicationOrigins: ['https://budds-ci.invalid'], sourceCount: 2 }
const citationIndexes = (node: MDCNode): number[] => node.type === 'element' && node.tag === 'citation'
  ? [node.props!.index as number]
  : 'children' in node ? (node.children ?? []).flatMap(citationIndexes) : []
const richCitations = async (source: string) => (await parseGeneratedMarkdown(source, { ...context, sourceCount: 3 })).body!.children.flatMap(citationIndexes)
const fallbackCitations = (source: string) => generatedTextFallback(source, 3).flatMap(segment => segment.type === 'citation' ? [segment.index] : [])

describe('passive generated content policy', () => {
  it('rebuilds only approved fields, with no generated data or heading IDs', async () => {
    const result = await parseGeneratedMarkdown('# Topic\n\nText **bold** [1]', context)
    expect(result.body).toEqual({ type: 'root', children: [
      { type: 'element', tag: 'h2', props: { __ignoreMap: '' }, children: [{ type: 'text', value: 'Topic' }] },
      { type: 'element', tag: 'p', props: { __ignoreMap: '' }, children: [
        { type: 'text', value: 'Text ' },
        { type: 'element', tag: 'strong', props: { __ignoreMap: '' }, children: [{ type: 'text', value: 'bold' }] },
        { type: 'text', value: ' ' },
        { type: 'element', tag: 'citation', props: { index: 1 }, children: [] },
      ] },
    ] })
  })

  it('keeps fallback code, links, metadata, authored tags and unknown markers literal', () => {
    const content = 'Fact [1] [0] [3] [9007199254740992]\n`[1]` [Label [1]](https://example.invalid/[2])\n```text\n[1]\n```\n:citation[1]\nEnd (Source 2)'
    expect(generatedTextFallback(content, 2).filter(segment => segment.type === 'citation')).toEqual([
      { type: 'citation', index: 1 }, { type: 'citation', index: 2 },
    ])
  })

  it('keeps code and link text literal when transport normalizes historical citations', () => {
    const source = 'Fact (Source 1)\n`Source 2`\n```text\n[Source 1]\n```\n[Source 2](https://example.invalid/Source_1)'
    expect(normalizeAssistantCitations(source)).toBe('Fact [1]\n`Source 2`\n```text\n[Source 1]\n```\n[Source 2](https://example.invalid/Source_1)')
  })

  it.each([
    '[1][a](Source 2)',
    'Fact [1][2].',
    'Fact [Source 1][Source 2].',
    'Fact [1](Source 2).',
    'Source 1[a](Source 2)[b](Source 3)',
    'Source 1 [text](Source 2)\n\n[text]: https://example.invalid',
    '[a](x "Source 2") Source 1',
    '[a](<Source 2>) and [b][r] Source 1\n\n[r]: https://example.invalid',
    '[1](https://example.invalid/a) (Source 2)',
    '[label [1]] [ref]\n\n[ref]: https://example.invalid\nTail [2]',
    '[label [1]]\n\n  [ref]\n\n[ref]: https://example.invalid\nTail [2]',
    '[Source 1](https://example.invalid "a ( Source 2") Tail Source 3',
    '[a](x "\\" [a](x "\\" ) Source 2',
    '[a](<\\>[a](<\\>>) Source 2',
    '[a](x "( [a](x "( ") Source 2',
    '[a](x "[a](x ") Source 2',
    '[a](<([a](<(>) Source 2',
    '[Source 1](<1\\\nSource 2>)',
    '[Source 1](<1\\\r\nSource 2>)',
    '[Source 1](<1\\\rSource 2>)',
    '[Source 1](<1\rSource 2>)',
    '[Source 1](<1\\>Source 2\n>)',
    '[Source 1](x "a\\\nSource 2")',
    '[Source 1](https://example.invalid (a (Source 2))',
    '[Source 1](https://example.invalid (a (b) Source 2))',
    '[Source 1](https://example.invalid (a (Source 2)) **x**{.c}',
    'foo\r~~~\rSource 1\r~~~',
    'foo\r\r    Source 1',
    'foo\r>     Source 1',
    'hello\r\r[a]: https://example.invalid "Source 1"',
    '[Source 1: a\rfoo]',
    '[Source 1: a\nfoo]',
    'Fact\r```\rSource 1\r```\rTail Source 2',
    ' \tSource 2',
    '1.      Source 1',
    '-  \t    Source 1',
    ' Source 1 \r\n    \n \tSource 2',
    'hello\n\t1) ```a\nSource 1```',
    '\t```\nSource 1',
    '  \t```\nSource 1',
    '    ```\nSource 1',
    '- a\n\n        ```\n  Source 1',
    '>      ```\n> Source 1',
    '1234567890. ~~~\n            Source 1',
  ])('grants the same fallback citations as the rich render for %j', async (source) => {
    expect(fallbackCitations(source)).toEqual(await richCitations(source))
  })

  it.each([
    'Source 1\r\n    [a\\]b][a    foo`[a\nb]: https://e.invalid>Source 1 \t1. ',
    '(Source 1)\n    `a\nSource 2`',
    'Source 1: https://example.invalid\n    Source 2',
  ])('reads paragraph text the same before and after normalization in %j', (source) => {
    const once = normalizeAssistantCitations(source)
    expect(normalizeAssistantCitations(once)).toBe(once)
  })

  it.each([
    '[Source 1](https://budds-ci.invalid/app "foo \\"Source 2\\"")',
    '[Source 1](javascript:alert(1) "foo ) Source 2")',
    '[Source 1](/internal/path "foo \\"Source 2\\"")',
    "[Source 1](https://example.invalid 'foo \\'Source 2\\'') **x**{.canary}",
    '[Source 1](<1)Source 2>) **x**{.canary}',
    '[Source 1](<1\\>Source 2>) **x**{.canary}',
    '[Source 1](https://example.invalid "a ) Source 2")',
    '[Source 1](javascript:alert(1) (a (Source 2))',
    '[Source 1](/internal/path (a (Source 2))',
    '[Source 1](https://example.invalid (a (Source 2))',
    '[Source 1](https://example.invalid (a (Source 2)) **x**{.c}',
    'foo\r~~~\rSource 1\r~~~',
    'foo\r\r    Source 1',
    'foo\r>     Source 1',
    'hello\r\r[a]: https://example.invalid "Source 1"',
  ])('reads escaped and parenthesized link titles and destinations as one link in %j', async (source) => {
    expect(await richCitations(source)).toEqual([])
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it.each([
    '[Source 1][a\\]b]\n\n[a\\]b]: javascript:alert(1)',
    '[a\\]b]: https://example.invalid "Source 1"\n\n[Source 2][a\\]b]',
    '[a\nb]: https://example.com\n\n[Source 1][a\nb]',
    '[a\rb]: https://example.com\r\r[Source 1][a\rb]',
    '[a\r\nb]: https://example.com\r\n\r\n[Source 1][a\r\nb]',
    '[a\nb\nc]: https://example.com\n[Source 1][a b c]',
  ])('reads a reference label with an escaped bracket or a line break as defined in %j', async (source) => {
    expect(await richCitations(source)).toEqual([])
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it.each([
    ['nested quotes', '> '.repeat(30_000) + 'Deep content'],
    ['nested quotes before a list item', '> '.repeat(30_000) + '- x'],
    ['nested list items before a fence', '- '.repeat(30_000) + '```\nSource 1'],
    ['a fence in a list item followed by tab-indented lines', '1. ```\n' + '\tSource 1\n'.repeat(5_000)],
    ['reference labels spanning lines without a bracket', '[a\n'.repeat(20_000)],
    ['ordered items after paragraph text', 'hello\n' + '2. ```\n'.repeat(9_000)],
  ])('keeps the fallback linear on %s', (_name, source) => {
    const started = performance.now()
    generatedTextFallback(source, 2)
    expect(performance.now() - started).toBeLessThan(250)
  })

  it('ends a reference label at a blank line, as CommonMark does', async () => {
    const source = '[a\n\nb]: https://example.com\n\n[Source 1][a\n\nb]'
    expect(await richCitations(source)).toEqual([1])
    expect(fallbackCitations(source)).toEqual([1])
  })

  it.each([
    ['- ```\nfoo\n```\nSource 2', []],
    ['> ```\nfoo\n```\nSource 2', []],
    ['- ```\nfoo\n- Source 1\n```', [1]],
    ['> ```\nfoo\n\nSource 1', [1]],
    ['> > ```\n> > foo\n> Source 1\n```', [1]],
    ['1. ```\n   foo\n\n   Source 1\n   ```\nSource 2', [2]],
    ['`a\n```\nSource 1`', []],
    ['- ```\n\tfoo\n  Source 1\n  ```', []],
    ['1. ```\n\tfoo\n   Source 1\n   ```', []],
    ['- ```\n \tfoo\n  Source 1\n  ```', []],
    ['-\t```\n  foo\n  ```\nSource 2', []],
    ['`a\n2. ```\nSource 1`', []],
    ['`a\n1234567890. ```\nSource 1`', []],
    ['`a\n2. ~~~\nSource 1`', []],
    ['hello\n2. ```\n   foo\n   ```\nSource 2', []],
    ['hello\n2. foo\n   ```\n   Source 1', []],
    ['# T\n2. ```\n   Source 1\n   ```', []],
    ['1. foo\nbar\n2. ```\n   Source 1\n   ```', []],
    ['- a\n\n  b\n2. ```\n   Source 1\n   ```', []],
    ['`a\n\n2. ```\n   x`\n   Source 1\n   ```', []],
    ['- > ~~~\n  > Source 1\n  > ~~~', []],
    ['1. > ~~~\n   > Source 1\n   > ~~~', []],
    ['> - > ~~~\n>   > Source 1\n>   > ~~~', []],
    ['1. > ~~~\n   >\n   > Source 1\n   > ~~~', []],
    ['> - ```\n>   Source 1\n>   ```\nSource 2', [2]],
    ['- ```\n\n  Source 1\n  ```\nSource 2', [2]],
    ['-    ```\n     Source 1\n     ```\nSource 2', [2]],
  ])('ends a fence or code span where CommonMark ends it in %j', async (source, citations) => {
    expect(await richCitations(source)).toEqual(citations)
    expect(fallbackCitations(source)).toEqual(citations)
    const normalized = normalizeAssistantCitations(source)
    expect(normalizeAssistantCitations(normalized)).toBe(normalized)
    if (!citations.length) expect(normalized).toBe(source)
  })

  // An unmatched backtick run keeps the rest of its paragraph literal, as everywhere in the fallback.
  it.each([
    '```a`b\nSource 1\n```\nSource 2',
    '---\n---\n```a`b\nfoo\n```\nSource 2',
  ])('reads a backtick run with a backtick in its info string as text up to the next fence in %j', (source) => {
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it.each([
    ['[Source 1](<1\\\nSource 2>)', '[1](<1\\\n[2]>)'],
    ['[Source 1](<1\\\rSource 2>)', '[1](<1\\\r[2]>)'],
    // A line containing `<a` stays literal as possible HTML, so only the next line is cited.
    ['[Source 1](<a\\\nSource 2>)', '[Source 1](<a\\\n[2]>)'],
    ['[Source 1](<a\rSource 2>)', '[Source 1](<a\r[2]>)'],
  ])('ends an angle destination at a line break even after a backslash in %j', (source, expected) => {
    expect(normalizeAssistantCitations(source)).toBe(expected)
    expect(normalizeAssistantCitations(expected)).toBe(expected)
  })

  it.each([
    'foo\r~~~\rSource 1\r~~~',
    'foo\r\r    Source 1',
    'foo\r>     Source 1',
    'hello\r\r[a]: https://example.invalid "Source 1"',
    '[Source 1: a\rfoo]',
    '[Source 1](<a\rSource 2>)',
  ])('reads a lone carriage return in %j as the line feed it stands for', (source) => {
    const expected = normalizeAssistantCitations(source.replace(/\r/g, '\n')).replace(/\n/g, '\r')
    expect(normalizeAssistantCitations(source)).toBe(expected)
    expect(normalizeAssistantCitations(expected)).toBe(expected)
  })

  it.each([
    'hello\n    ```\n    foo\n```\nSource 2',
    '    ```\n> \n```\n> Source 2',
    '    ```\n- x\n```\nSource 2',
    '    ~~~\n    x\n~~~\nSource 2',
    '- a\n  ```\n  foo\n```\nSource 2',
    '1. a\n   ```\n   foo\n```\nSource 2',
    '> - a\n>   ```\n>   foo\n```\nSource 2',
    '-\n  ```\n  foo\n```\nSource 2',
    '- a\n  ~~~\n  foo\n~~~\nSource 2',
    '> hello\n> 2. ```\n> foo\n```\nSource 2',
    '- hello\n  2. ```\n  foo\n```\nSource 2',
    '1. \n    \n    (Source 1)',
    '>     x\n      Source 2\n2.  \tx Source 1',
  ])('reads indented fences, list items and quotes as CommonMark nests them in %j', async (source) => {
    expect(await richCitations(source)).toEqual([])
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it('never cites inside a paragraph whose code span a nested list item may close', async () => {
    const source = '> `a\n> 2. ```\n> Source 1'
    expect(await richCitations(source)).toEqual([1])
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it.each([
    '[a\nb]: https://example.com "Source 1"',
    '[a\nb]: javascript:alert(1) "Source 1"',
    '> [a\n> b]: https://example.com "Source 2"',
    '[a]: https://example.com\n"Source 2"',
    '[a]:\nhttps://example.com "Source 2"',
    '> - [a]:\n\t>     "Source 2"',
  ])('keeps a reference definition spanning lines literal in %j', async (source) => {
    expect(await richCitations(source)).toEqual([])
    expect(fallbackCitations(source)).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
  })

  it.each([
    ['[Source 1: x\n]\n    Source 2', '[1]\n    [2]'],
    ['[Source 1: x\n]\n2. ~~~\n   Source 2\n   ~~~', '[1]\n2. ~~~\n   [2]\n   ~~~'],
    ['[Source 1: a\r][a]: https://x.test\r\n\t> (Source 2)<', '[1][a]: https://x.test\r\n\t> [2]<'],
  ])('normalizes a citation spanning a line break exactly once in %j', (source, expected) => {
    expect(normalizeAssistantCitations(source)).toBe(expected)
    expect(normalizeAssistantCitations(expected)).toBe(expected)
  })

  it.each([
    ['[Source 1: x\n\n]', '[[1]: x\n\n]'],
    ['[Source 1: x\r\n\r\n]', '[[1]: x\r\n\r\n]'],
  ])('never joins a citation label across a blank line in %j', (source, expected) => {
    expect(normalizeAssistantCitations(source)).toBe(expected)
  })

  it.each([
    ['> a\n    Source 1', [1]],
    ['a | b\n--|--\nc | d\n    Source 1', []],
  ])('reads lazy paragraph lines and table rows as CommonMark does in %j', async (source, citations) => {
    expect(await richCitations(source)).toEqual(citations)
    expect(fallbackCitations(source)).toEqual(citations)
  })

  it('closes a parenthesized title at its first parenthesis, so text after it ends the link', () => {
    expect(normalizeAssistantCitations('[Source 1](https://example.invalid (a (b) Source 2))')).toBe('[1](https://example.invalid (a (b) [2]))')
  })

  it('keeps a link with an opening parenthesis in its title literal while citing what follows', () => {
    expect(normalizeAssistantCitations('[Source 1](https://example.invalid "a ( Source 2") Tail Source 3'))
      .toBe('[Source 1](https://example.invalid "a ( Source 2") Tail [3]')
  })

  it('treats a parenthesized source after a label as text, not a link destination', () => {
    expect(generatedTextFallback('[1][a](Source 2)', 2)).toEqual([
      { type: 'citation', index: 1 }, { type: 'text', value: '[a]' }, { type: 'citation', index: 2 },
    ])
    expect(generatedTextFallback('[a](x "Source 2") [b](<Source 2>)', 2)).toEqual([{ type: 'text', value: '[a](x "Source 2") [b](<Source 2>)' }])
  })

  it('keeps multiline code spans and link labels literal on parse failure', () => {
    const source = 'Fact [1]\n`<sample>\n[1]`\n[label\n[1]](https://example.invalid)\nTail [2]'
    expect(generatedTextFallback(source, 2).filter(segment => segment.type === 'citation')).toEqual([
      { type: 'citation', index: 1 }, { type: 'citation', index: 2 },
    ])
  })

  it('excludes indented and nested code, bare URLs and reference links in fallback and transport', () => {
    const literal = '    Source 1 [1]\n\t[1]\n\n> ~~~text\n> Source 1 [1]\n> ~~~\n\n[Source 1][ref]\n\n[Source 2]\n\n[ref]: https://example.invalid\n[Source 2]: https://example.invalid\n\nhttps://example.invalid/[1]'
    const source = `Fact [1]\n\n${literal}\n\nTail (Source 2)`
    expect(generatedTextFallback(source, 2).filter(segment => segment.type === 'citation')).toEqual([
      { type: 'citation', index: 1 }, { type: 'citation', index: 2 },
    ])
    expect(normalizeAssistantCitations(source)).toBe(`Fact [1]\n\n${literal}\n\nTail [2]`)
  })

  it('preserves CRLF text and citations', async () => {
    const result = await parseGeneratedMarkdown('First\r\n\r\nFact [1]', context)
    expect(JSON.stringify(result.body)).toContain('"tag":"citation"')
  })

  it.each([
    'x'.repeat(GENERATED_MARKDOWN_LIMITS.source + 1),
    Array.from({ length: 260 }, (_, i) => `Paragraph ${i}`).join('\n\n'),
    'Source 1 '.repeat(300),
  ])('returns complete escaped text when a document-wide limit is exceeded', async (source) => {
    const result = await parseGeneratedMarkdown(source, context)
    expect(result.body).toBeNull()
    expect(result.fallback.map(segment => segment.type === 'text' ? segment.value : `[${segment.index}]`).join('')).toBe(source)
  })

  const refusedBlocks = (body: MDCRoot | null) => body!.children.filter(node => node.type === 'element' && 'data-generated-refused' in (node.props ?? {}))
  const literal = (node: MDCNode) => (node as MDCElement).children.map(child => child.type === 'text' ? child.value : '').join('')

  it.each([
    '---\ntitle: canary\n---\nBody',
    '--- \ntitle: canary\n---\nBody',
    '\uFEFF---\ntitle: canary\n---\nBody',
    '---',
  ])('keeps document-wide fallback for frontmatter %j', async (source) => {
    const result = await parseGeneratedMarkdown(source, context)
    expect(result.body).toBeNull()
    expect(result.tailRefused).toBe(false)
  })

  it('degrades only the third diagram and only over-deep blocks', async () => {
    const diagram = '```mermaid\ngraph TD\nA --> B\n```'
    const diagrams = await parseGeneratedMarkdown([diagram, diagram, diagram].join('\n\n'), context)
    expect(diagrams.body!.children.filter(node => node.type === 'element' && node.tag === 'pre')).toHaveLength(2)
    expect(refusedBlocks(diagrams.body).map(literal)).toEqual([diagram])
    const deep = `${'> '.repeat(30)}Deep content`
    const nested = await parseGeneratedMarkdown(`Good\n\n${deep}\n\nTail`, context)
    expect(refusedBlocks(nested.body).map(literal)).toEqual([deep])
    expect(nested.body!.children).toHaveLength(3)
  })

  it('does not let a refused block consume budgets later blocks need', async () => {
    const diagram = '```mermaid\ngraph TD\nA --> B\n```'
    const result = await parseGeneratedMarkdown(`> ${diagram.replaceAll('\n', '\n> ')}\n> <b>refused</b>\n\n${diagram}\n\n${diagram}`, context)
    expect(refusedBlocks(result.body)).toHaveLength(1)
    expect(result.body!.children.filter(node => node.type === 'element' && node.tag === 'pre')).toHaveLength(2)
  })

  it('slices refused blocks exactly across CRLF, tabs and a byte order mark', async () => {
    for (const [source, expected] of [
      ['Good\r\n\r\n<b>one</b>\r\n\r\nTail', '<b>one</b>'],
      ['\tcode\n\n<b>one</b>\n\nTail', '<b>one</b>'],
      ['\uFEFFGood\n\n<b>one</b>', '<b>one</b>'],
      ['- \titem\n\n<b>one</b>', '<b>one</b>'],
    ] as const) {
      expect(refusedBlocks((await parseGeneratedMarkdown(source, context)).body).map(literal)).toEqual([expected])
    }
  })

  it('never reaches the compiler with refused content, so a malformed destination stays block-scoped', async () => {
    const result = await parseGeneratedMarkdown('Good\n\nSee https://example.invalid/%C3 now\n\nTail', context)
    expect(refusedBlocks(result.body).map(literal)).toEqual(['See https://example.invalid/%C3 now'])
    expect(result.tailRefused).toBe(false)
  })

  it('reports a refused open block, including one refused through a trailing definition', async () => {
    expect((await parseGeneratedMarkdown('Good\n\nok :smile', context)).tailRefused).toBe(true)
    expect((await parseGeneratedMarkdown('Good :smile\n\nTail', context)).tailRefused).toBe(false)
    expect((await parseGeneratedMarkdown('Read [a][r] now\n\n[r]: https://example.invalid/%C3', context)).tailRefused).toBe(true)
    expect((await parseGeneratedMarkdown('Good\n\n[r]: https://example.invalid', context)).tailRefused).toBe(false)
  })

  describe('braces', () => {
    it.each([
      ['Set {1, 2, 3}', 'Set {1, 2, 3}'],
      ['$x_{i}$', '$x_{i}$'],
      ['x_{i}', 'x_{i}'],
      ['a_{i} b_{j}', 'a_{i} b_{j}'],
      ['x_{i} y_{j}', 'x_{i} y_{j}'],
      ['x_{}', 'x_{}'],
      ['x_{ }', 'x_{ }'],
      ['x_{\t}', 'x_{\t}'],
      ['x_{i} y_{}', 'x_{i} y_{}'],
      ['$\\sum_{i=1}^{n} x_{i}$', '$\\sum_{i=1}^{n} x_{i}$'],
      ['x*{i}', 'x*{i}'],
      ['word{.canary}', 'word{.canary}'],
      ['{.canary}', '{.canary}'],
      ['\\{\\{ value \\}\\}', '{{ value }}'],
    ])('keeps %s as one plain text node', async (source, value) => {
      const result = await parseGeneratedMarkdown(source, { ...context, sourceCount: 0 })
      expect(result.body!.children).toEqual([{ type: 'element', tag: 'p', props: { __ignoreMap: '' }, children: [{ type: 'text', value }] }])
    })

    it.each([
      'x_{.canary}',
      'x_{#canary}',
      'x_{title="canary"}',
      'x_{:title="canary"}',
      '*{.canary}',
      'x_{i}{.canary}',
      '**x**{.canary}',
      '*x*{i}',
      '[x](https://example.invalid){@click="canary"}',
      '**x**{@click="canary"}',
      '`x`{@click="canary"}',
      '[1]{@click="canary"}',
      '[**x**{@click="canary"}](https://example.invalid)',
      '`x`{.canary}',
      '[x]{.canary}',
      '[x](https://example.invalid){.canary}',
      '{{ canary }}',
      'x_{{ canary }}',
      ':canary',
      ':canary{title="canary"}',
      '&lt;x_{i}',
      '- a\n  x_{i}\n  y_{.canary}',
      'x_{i} y_{.canary}',
      'x_{i} y_{:innerHTML="evil"}',
      'x_{i}\ny_{.canary}',
      '$x_{i}$ y_{.canary}',
      'x_{i} y_{.canary} z_{}',
      'x_{i} y_{:innerHTML="evil"} z_{}',
      'x_{.canary} y_{} **bold**',
      'x_{.canary} y_{ }',
      '**x**{}',
      '*x*{ }',
      '`x`{}',
      '[x](https://example.invalid){}',
      '[1]{}',
      'Fact [1]{ } here',
    ])('refuses the attribute, binding or component form %j to literal text', async (source) => {
      const result = await parseGeneratedMarkdown(source, context)
      expect(result.body!.children).toHaveLength(1)
      expect(refusedBlocks(result.body).map(literal)).toEqual([source])
    })
  })

  it('preserves zero starts, column alignment and double-tilde deletion only', async () => {
    const list = (await parseGeneratedMarkdown('0. a\n1. b', context)).body!.children[0] as MDCElement
    expect(list.props!.start).toBe(0)
    const table = (await parseGeneratedMarkdown('| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |', context)).body!.children[0] as MDCElement
    const row = ((table.children[1] as MDCElement).children[0] as MDCElement).children as MDCElement[]
    expect(row.map(cell => cell.props!.class)).toEqual(['text-left!', 'text-center!', 'text-right!', undefined])
    expect(JSON.stringify((await parseGeneratedMarkdown('~~a~~', context)).body)).toContain('"tag":"del"')
    expect(JSON.stringify((await parseGeneratedMarkdown('H~2~O', context)).body)).not.toContain('"tag":"del"')
  })

  it.each([
    ['nested quotes', '> '.repeat(30_000)],
    ['nested list markers', '- '.repeat(30_000)],
    ['ordered list markers', '1. '.repeat(20_000)],
    ['component fences', '::a\n'.repeat(15_000)],
    ['open brackets', '['.repeat(60_000)],
    ['open braces', '{'.repeat(60_000)],
    ['citation labels', `[Source 1: ${' '.repeat(60_000)}`],
  ])('stays fast and escaped on pathological %s', async (_name, source) => {
    const started = Date.now()
    const result = await parseGeneratedMarkdown(source, context)
    expect(generatedTextFallback(source, context.sourceCount).map(segment => segment.type === 'text' ? segment.value : '').join('')).toBe(source)
    if (result.body) expect(result.fallback).toEqual([])
    expect(normalizeAssistantCitations(source)).toBe(source)
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 40_000)

  it('keeps document-wide fallback only when pathological nesting cannot reach the parser', async () => {
    expect((await parseGeneratedMarkdown(`Good\n\n${'> '.repeat(65)}x`, context)).body).toBeNull()
    expect((await parseGeneratedMarkdown(`Good\n\n${'> '.repeat(64)}x`, context)).body).not.toBeNull()
  })

  it('bounds pathological depth while admitting ordinary nesting', async () => {
    const nested = (levels: number) => Array.from({ length: levels }, (_, level) => `${'  '.repeat(level)}- **item ${level}**`).join('\n')
    expect(refusedBlocks((await parseGeneratedMarkdown(nested(6), context)).body)).toHaveLength(0)
    expect(refusedBlocks((await parseGeneratedMarkdown(nested(12), context)).body)).toHaveLength(1)
  })

  it.each([
    ['> Quoted fact [1].', 1],
    ['For x < y, choose y [1].', 1],
    ['If a > b and c <= d, stop [1] (Source 2).', 2],
    ['Set {1, 2} holds [1].', 1],
    ['A -> B [1]', 1],
    ['3<5 [1]', 1],
    ['Inline <b>markup</b> [1]', 0],
    ['<cite>[1]</cite>', 0],
    ['[1]{.canary}', 0],
    ['Note {[1]} here', 0],
    ['{{ [1] }}', 0],
    ['Open {[1]', 0],
    ['> :canary[1]', 0],
    ['> [1]: https://example.invalid', 0],
    ['Fact [1] (see the table)', 1],
    ['[Label [1]](https://example.invalid)', 0],
    ['::canary[1]', 0],
  ])('fallback for %s keeps the same text with %i application-created citations', (source, citations) => {
    const segments = generatedTextFallback(source, 2)
    expect(segments.filter(segment => segment.type === 'citation')).toHaveLength(citations)
    if (!citations) expect(segments.map(segment => segment.type === 'text' ? segment.value : '').join('')).toBe(source)
  })

  it('normalizes an external URL once and never grants navigation props', () => {
    expect(validateGeneratedLink('HTTPS://EXAMPLE.INVALID:443/path?q=one', context.applicationOrigins)).toBe('https://example.invalid/path?q=one')
    expect(validateGeneratedLink('https://BUDDS-CI.invalid:443/path', context.applicationOrigins)).toBeNull()
    expect(validateGeneratedLink('https://example.invalid/\u0000', context.applicationOrigins)).toBeNull()
    expect(validateGeneratedLink('https://example.invalid/%0D', context.applicationOrigins)).toBeNull()
  })
})

describe('session Mermaid source grammar', () => {
  const graph = 'graph TD\naccDescr: Start leads to Finish.\nA[Start] --> B[Finish]'
  it('admits described static flowcharts and sequences', () => {
    expect(validatePassiveMermaid(graph)).toEqual({ description: 'Start leads to Finish.' })
    expect(validatePassiveMermaid('sequenceDiagram\naccDescr: Alice greets Bob.\nparticipant Alice\nparticipant Bob\nAlice->>Bob: Hello')).toEqual({ description: 'Alice greets Bob.' })
  })
  it.each([
    'graph TD\nA --> B',
    'classDiagram\naccDescr: A class.\nclass A',
    'mindmap\naccDescr: A map.\nroot((A))',
    graph + '\nclick A "https://example.invalid"',
    graph + '\nstyle A fill:red',
    graph + '\nclassDef canary fill:red',
    graph + '\nclass A canary',
    graph + '\n%%{init: {}}%%',
    '---\ntitle: canary\n---\n' + graph,
    graph.replace('Start]', '<b>Start</b>]'),
    graph + '\nA@{img: "canary"}',
    graph + '\nsubgraph canary',
    graph + 'x'.repeat(MERMAID_LIMITS.source),
    'graph TD\naccDescr: ' + 'x'.repeat(MERMAID_LIMITS.description + 1) + '\nA --> B',
    graph + '\n' + Array.from({ length: 33 }, (_, i) => `Node${i}`).join('\n'),
    graph + '\n' + Array.from({ length: 65 }, () => 'A --> B').join('\n'),
  ])('rejects unsupported statements, missing descriptions and resource limits', (source) => {
    expect(validatePassiveMermaid(source)).toBeNull()
  })
})

describe('V1 and chat Mermaid source grammar', () => {
  it.each(compatibleDiagrams)('names an undescribed %s diagram generically', (_family, source) => {
    expect(validateCompatibilityMermaid(source)).toEqual({ description: 'Diagram' })
    expect(validatePassiveMermaid(source)).toBeNull()
  })

  it.each([
    'graph TD;A-->B;B-->C;',
    'flowchart LR\nA --> B --> C',
    'graph TD\nA & B --> C & D',
    'graph TD\nStart[Begin] --> Class[Lesson] --> End[Finish]',
    'graph TD\nA{Choice} == chosen ==> B{{Prepare}}\nA -. skipped .-> C([Stop])\nA --- D[["Quoted (label)"]]',
    '%% Overview\ngraph LR\n  %% Steps\n  A --> B',
    'graph TD\r\nA --> B\r\n',
    'sequenceDiagram\nA->>B: Hello;B-->>A: Hi;',
    'classDiagram\nclass Queue~T~ {\n+push(item) void\n}\n<<interface>> Queue\nnote for Queue "First in, first out"\nStudent --> Class',
  ])('admits ordinary syntax: %s', (source) => {
    expect(validateCompatibilityMermaid(source)).toEqual({ description: 'Diagram' })
  })

  it('keeps line break tags and slanted shapes out of the session grammar', () => {
    expect(validatePassiveMermaid('graph TD\naccDescr: Start leads to Finish.\nA[One<br/>Two] --> B')).toBeNull()
    expect(validatePassiveMermaid('sequenceDiagram\naccDescr: Alice greets Bob.\nAlice->>Bob: One<br>Two')).toBeNull()
    expect(validatePassiveMermaid('graph TD\naccDescr: Start leads to Finish.\nA[\\One\\] --> B')).toBeNull()
  })

  it('uses a description when the diagram supplies one and never derives one', () => {
    expect(validateCompatibilityMermaid('graph TD\naccDescr: Start leads to Finish.\nA[Start] --> B[Finish]')).toEqual({ description: 'Start leads to Finish.' })
    expect(validateCompatibilityMermaid('graph TD\naccTitle: Overview\nA[Start] --> B[Finish]')).toEqual({ description: 'Diagram' })
  })

  it.each(refusedDiagrams)('refuses %s', (_name, source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it.each(refusedDiagrams)('refuses %s across whitespace and line-ending variants', (_name, source) => {
    const variants = [
      source.replaceAll('\n', '\r\n'),
      source.replaceAll('\n', '\n\n'),
      source.replaceAll('\n', ' \n'),
      source.replaceAll('\n', '\n\t  '),
      `\n  ${source}\n`,
      source.replaceAll(' ', '\t'),
      source.replaceAll(' ', '\u00A0'),
      source.replaceAll('\n', '\r'),
      source.replaceAll('\n', '\u2028'),
    ]
    for (const variant of variants) expect(validateCompatibilityMermaid(variant)).toBeNull()
  })

  it.each(disguisedRefusals)('refuses the disguised construct %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it.each([
    'graph TD\n' + Array.from({ length: 33 }, (_, i) => `N${i}`).join('\n'),
    'graph TD\n' + Array.from({ length: 65 }, () => 'A --> B').join('\n'),
    'mindmap\n' + Array.from({ length: 33 }, (_, i) => `  N${i}`).join('\n'),
    'graph TD\n' + 'subgraph S\n'.repeat(5) + 'A --> B\n' + 'end\n'.repeat(5),
    'graph TD\nend',
    'graph TD',
  ])('applies structural and resource bounds', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it.each([
    ['flowchart TD\nA>one] --> B>two > three]', null],
    ['flowchart TD\nA>one] --> B>two <b>three</b>]', null],
    ['flowchart TD\nA>one] --> B>two<br>three]', { description: 'Diagram' }],
    ['flowchart TD\nA>one] --> B>two] --> C>three]', { description: 'Diagram' }],
    ['flowchart TD\nA-- foo<br>bar --> B>baz]', { description: 'Diagram' }],
    ['flowchart TD\nA== foo<br>bar ==> B>baz]', { description: 'Diagram' }],
    ['flowchart TD\nA-. foo<br>bar .-> B>baz]', { description: 'Diagram' }],
    ['flowchart TD\nA-- foo<br>bar --> B>baz <b>x</b>]', null],
    ['flowchart TD\nA>x > 0 -- positive] --> B', null],
    ['flowchart TD\nA>a -> b -- step] --> B', null],
    ['flowchart TD\nA>x > 0 == positive] ==> B', null],
    ['flowchart TD\nA>x > 0 -. positive] .-> B', null],
    ['flowchart TD\nA>foo -- bar -- baz] --> B', { description: 'Diagram' }],
    ['flowchart TD\nA>one -- two] --> B>three]', { description: 'Diagram' }],
    ['flowchart TD\nA>foo<br>bar -- end] --> B', { description: 'Diagram' }],
    ['flowchart TD\nA-- one --> B-- two --> C>three]', { description: 'Diagram' }],
    ['flowchart TD\nA-- foo | bar --> B -->|baz| C', { description: 'Diagram' }],
    ['flowchart TD\nA-- foo ( bar --> B -- baz ) --> C', { description: 'Diagram' }],
    ['flowchart TD\nA-- x > 0 |a --- B ---|b| C', null],
    ['flowchart TD\nA-- x > 0 (a --- B == b) === C', null],
    ['flowchart TD\nA-- x > 0 [a --- B == b] === C', null],
    ['flowchart TD\nA-- x > 0 {a --- B == b} === C', null],
    ['flowchart TD\nA== x > 0 (a === B -- b) --- C', null],
    ['flowchart TD\nA-. x > 0 (a .- B -- b) --- C', null],
    ['flowchart TD\nA--= x > 0 --> B', null],
    ['flowchart TD\nA--. x > 0 --> B', null],
    ['flowchart TD\nA==- x > 0 ==> B', null],
    ['flowchart TD\nnode->x > 0] --> B', null],
    ['flowchart TD\nnode.>x > 0] --> B', null],
    ['flowchart TD\nn1 ---->x[/--==|-->/]', null],
    ['flowchart TD\nA(-a | b -->c-) --> B', null],
    ['flowchart TD\nA[/a;b-->/]', null],
    ['flowchart TD\nA x>y@--- B', null],
    ['flowchart TD\nA[/one | two/] --> B(-three-)', { description: 'Diagram' }],
  ])('reads every asymmetric node label in %j', (source, expected) => {
    expect(validateCompatibilityMermaid(source)).toEqual(expected)
  })

  it.each([
    'flowchart TD\naccDescr { " } A --- B; style A fill:red; classDef bad fill:blue; class A bad; click A "/internal/path"; accDescr { " }',
    'flowchart TD\nA[/a"/];click A "/admin/delete";B[/b"/]',
    'flowchart TD\nA[/a"/];style A fill:red;B[/b"/]',
    `flowchart TD\na";${Array.from({ length: 100 }, (_, i) => `n${i}`).join(';')};b"`,
    `flowchart TD\na";${Array.from({ length: 8 }, (_, i) => `subgraph s${i}`).join(';')};X;${Array(8).fill('end').join(';')};b"`,
    'flowchart TD\nA e1;click@--> B',
  ])('ends statements only where Mermaid does in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it('reads statements Mermaid separates with a semicolon outside every label', () => {
    expect(validateCompatibilityMermaid('flowchart TD\nA["a;b"] --> B[/c/];B -- d;e --> C;C(f;g)')).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid('graph TD\nA[x; click A]')).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(`flowchart TD\n${Array.from({ length: 33 }, (_, i) => `n${i}`).join(';')}`)).toBeNull()
  })

  it.each([
    'flowchart TD\nA--@"" ==> B --> C',
    'flowchart TD\nA==@"" --> B ==> C',
    'flowchart TD\nA-.@"" --> B .-> C',
    `flowchart TD\nA--@"" (a --- ${Array.from({ length: 70 }, (_, i) => `n${i}`).join(' --- ')} == b) === Z`,
  ])('reads an @ before a quote as text, not an edge identifier, in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it.each([
    'flowchart TD\nA --> B\naccDescr: a; b --> c',
    'flowchart TD\nA --> B\n""accDescr: d-->x',
    'flowchart TD\nA --> B;accTitle: <b>t</b>',
  ])('reads the rest of the line after an accessibility keyword as its text in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it('keeps a semicolon inside a description', () => {
    expect(validateCompatibilityMermaid('flowchart TD\nA --> B;accDescr: one; two')).toEqual({ description: 'one; two' })
  })

  it.each([
    'flowchart TD\naccDescr\n{ " } A --- B; style A fill:red; click A "/internal/path" " }',
    'flowchart TD\naccDescr\n%% comment\n{ " } A --- B; style A fill:red " }',
    'classDiagram\naccDescr\n{ x }\nclass A',
    'classDiagram\naccDescr\n%% comment\n{ x }\nclass A',
    'sequenceDiagram\naccDescr\n{ x }\nA->>B: hi',
    'sequenceDiagram\naccDescr\n%% comment\n{ x }\nA->>B: hi',
    'flowchart TD\nA --> B\naccDescr\n: a --> b',
    'flowchart TD\nA --> B\naccDescr:\nA --> B',
    'classDiagram\nclass A\naccTitle:\nclass B',
    'sequenceDiagram\nA->>B: hi\naccDescr: good; >',
    'classDiagram\nclass A\naccDescr: good; >',
  ])('reads an accessibility block, an empty title or description and a semicolon in one as Mermaid does in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it('keeps a semicolon inside a sequence description', () => {
    expect(validateCompatibilityMermaid('sequenceDiagram\nA->>B: hi\naccDescr: one; two')).toEqual({ description: 'one; two' })
  })

  it.each([
    'flowchart TD\nsubgraph a\nA; end; direction TD\nend',
    'flowchart TD\nA; subgraph f1; direction TD\nend',
    `flowchart TD\n${'subgraph s\n'.repeat(4)}${'A; end; direction TD\nsubgraph t\n'.repeat(4)}X\n${'end\n'.repeat(4)}`,
    'flowchart TD\nA["direction LR"] --> B',
    'flowchart TD\nsubgraph a\ndirection\nTB end\nend',
  ])('refuses a direction Mermaid would read to the line end in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toBeNull()
  })

  it.each([
    'flowchart TD\nsubgraph a\ndirection LR\nA --> B\nend',
    'classDiagram\ndirection LR\nclass A',
  ])('admits a direction on its own line in %j', (source) => {
    expect(validateCompatibilityMermaid(source)).toEqual({ description: 'Diagram' })
  })

  it.each([
    'click A href "/internal/admin"',
    'style A fill:#f00',
    'classDef c fill:#f00',
    'class C0',
    'accDescr: second',
  ])('refuses a class statement %j behind an empty label', (statement) => {
    expect(validateCompatibilityMermaid(`classDiagram\nclass A\n"" ${statement}`)).toBeNull()
  })

  it.each([
    'A"1"--"2"B',
    'A"1"-->B',
    'A~T~"1" -- B',
    'C0 ~T~ --> D0',
    'A < -- B',
    'A * -- B',
    'A o -- B',
    'A () -- B',
  ])('admits and counts the class relation %j however it is spaced', (relation) => {
    expect(validateCompatibilityMermaid(`classDiagram\n${relation}`)).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(`classDiagram\n${`${relation}\n`.repeat(70)}`)).toBeNull()
  })

  it('admits a spaced generic class member', () => {
    expect(validateCompatibilityMermaid('classDiagram\nC0 ~T~ : +x')).toEqual({ description: 'Diagram' })
  })

  it('bounds class namespaces by depth and count', () => {
    const nested = (depth: number) => `classDiagram\n${Array.from({ length: depth }, (_, i) => `namespace N${i} {\n`).join('')}class Z\n${'}\n'.repeat(depth)}`
    const sequential = (count: number) => `classDiagram\n${Array.from({ length: count }, (_, i) => `namespace N${i} {\nclass C${i}\n}`).join('\n')}`
    expect(validateCompatibilityMermaid(nested(4))).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(nested(5))).toBeNull()
    expect(validateCompatibilityMermaid(nested(10))).toBeNull()
    expect(validateCompatibilityMermaid(sequential(3))).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(sequential(35))).toBeNull()
    expect(validateCompatibilityMermaid(`classDiagram\n${Array.from({ length: 35 }, (_, i) => `namespace N${i} {\nclass A\n}`).join('\n')}`)).toBeNull()
  })

  it.each(['end ""', 'end A', 'end'])('refuses subgraphs opened behind empty labels and closed by %j', (close) => {
    const depth = 20
    expect(validateCompatibilityMermaid(`flowchart TD\n${Array.from({ length: depth }, (_, i) => `"" subgraph s${i}`).join('\n')}\nA\n${`${close}\n`.repeat(depth)}`)).toBeNull()
    expect(validateCompatibilityMermaid(`flowchart TD\nsubgraph s\nA\n${close}`)).toEqual(close === 'end' ? { description: 'Diagram' } : null)
  })

  it('counts notes, activations and central connections as sequence messages', () => {
    expect(validateCompatibilityMermaid('sequenceDiagram\nA->>+B: m\nNote over A: x\nactivate A\ndeactivate A\nB-->>-A: r')).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(`sequenceDiagram\n${'Note over A: x\n'.repeat(100)}`)).toBeNull()
    expect(validateCompatibilityMermaid(`sequenceDiagram\nA->>B: hi\n${'activate A\n'.repeat(150)}`)).toBeNull()
    expect(validateCompatibilityMermaid(`sequenceDiagram\n${'A->>+B: m\nB-->>-A: r\n'.repeat(20)}`)).toBeNull()
    expect(validateCompatibilityMermaid('sequenceDiagram\nA()->>()B: hi')).toBeNull()
    expect(validateCompatibilityMermaid(`sequenceDiagram\n${'A()->>()B: hi\n'.repeat(30)}`)).toBeNull()
  })

  it('counts half-arrow sequence messages and every edge of an endpoint group', () => {
    expect(validateCompatibilityMermaid('sequenceDiagram\nA -// B: hi\nA -|/ B: x\nB /|- A: y\nB /|-- A: z')).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(`sequenceDiagram\n${Array.from({ length: 70 }, (_, i) => `P${i} -// Q${i}: m${i}`).join('\n')}`)).toBeNull()
    expect(validateCompatibilityMermaid('sequenceDiagram\nA->>B: hi\nA -/ B')).toBeNull()
    expect(validateCompatibilityMermaid('flowchart TD\nA & B --> C & D')).toEqual({ description: 'Diagram' })
    const side = (name: string) => Array.from({ length: 16 }, (_, i) => `${name}${i}`).join(' & ')
    expect(validateCompatibilityMermaid(`flowchart TD\n${side('A')} --> ${side('B')}`)).toBeNull()
  })

  it('admits an edge identifier', () => {
    expect(validateCompatibilityMermaid('flowchart TD\nA e1@--> B')).toEqual({ description: 'Diagram' })
  })

  it.each(['--=', '--.', '==-'])('reads text after %s as one edge label, however many words it has', (opener) => {
    const words = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ')
    expect(validateCompatibilityMermaid(`flowchart TD\nA${opener} ${words} ${opener.startsWith('=') ? '==>' : '-->'} B`)).toEqual({ description: 'Diagram' })
  })

  it.each([
    ['a pipe pair', (nodes: string) => `flowchart TD\nA-- |a --- ${nodes} ---|b| Z`],
    ['a parenthesis pair', (nodes: string) => `flowchart TD\nA-- (a --- ${nodes} == b) === Z`],
  ])('counts every node and edge when %s spans an edge label', (_name, diagram) => {
    const nodes = Array.from({ length: 70 }, (_, i) => `n${i}`)
    expect(validateCompatibilityMermaid(diagram(nodes.slice(0, 20).join(' --- ')))).toEqual({ description: 'Diagram' })
    expect(validateCompatibilityMermaid(diagram(nodes.join(' --- ')))).toBeNull()
  })

  it.each(mermaidStallSources)('validates the %s stall shape in linear time', (_name, source, admitted) => {
    expect(source.length).toBeLessThanOrEqual(MERMAID_LIMITS.source)
    const started = performance.now()
    expect(validateCompatibilityMermaid(source)).toEqual(admitted ? { description: 'Diagram' } : null)
    // Each shape took about a second or more before the linear scanners.
    expect(performance.now() - started).toBeLessThan(100)
  })

  it.each([
    `classDiagram\nA${' '.repeat(980)}--${' '.repeat(980)}!`,
    `classDiagram\nA${' '.repeat(600)}<${' '.repeat(600)}--${' '.repeat(600)}!`,
    `classDiagram\nA${' '.repeat(980)}"1"${' '.repeat(980)}!`,
    `classDiagram\nclass A${' '.repeat(980)}["x"]${' '.repeat(980)}!`,
    `classDiagram\nA ~T~${' '.repeat(1_950)}!`,
  ])('reads whitespace around optional class relation parts once in %#', (source) => {
    expect(source.length).toBeLessThanOrEqual(MERMAID_LIMITS.source)
    const started = performance.now()
    expect(validateCompatibilityMermaid(source)).toBeNull()
    // The adjacent optional whitespace backtracked for 1.5 to 4.9 seconds at this length.
    expect(performance.now() - started).toBeLessThan(50)
  })

  it('validates quadratic rescan shapes at the source ceiling without rescanning', () => {
    const started = performance.now()
    for (let round = 0; round < 20; round++) for (const source of mermaidQuadraticSources) validateCompatibilityMermaid(source)
    // About 450ms with the rescanning expressions, about 10ms without.
    expect(performance.now() - started).toBeLessThan(150)
  })

  it('refuses any diagram once the deterministic work budget is spent', () => {
    const needed = (source: string) => {
      let low = 0
      let high = MERMAID_LIMITS.work
      while (low < high) {
        const middle = Math.floor((low + high) / 2)
        if (validateCompatibilityMermaid(source, middle)) high = middle
        else low = middle + 1
      }
      return low
    }
    for (const [, source] of modelStyleDiagrams) {
      const budget = needed(source)
      // Statement scanning is charged too, not only the whole-source passes.
      expect(budget).toBeGreaterThan(8 * source.length)
      expect(validateCompatibilityMermaid(source, budget)).not.toBeNull()
      expect(validateCompatibilityMermaid(source, budget - 1)).toBeNull()
    }
  })

  it('keeps ordinary diagrams at the source ceiling well inside the work budget', () => {
    const dense = [
      `graph TD\n${Array.from({ length: 64 }, (_, i) => `N${i % 30}[Step ${i}] -- next --> N${(i + 1) % 30}`).join('\n')}`.slice(0, MERMAID_LIMITS.source),
      `sequenceDiagram\n${Array.from({ length: 64 }, (_, i) => `P${i % 8}->>P${(i + 1) % 8}: Message ${i} about the topic`).join('\n')}`.slice(0, MERMAID_LIMITS.source),
      `graph TD\n${'A;'.repeat(995)}`,
    ]
    for (const source of dense) {
      const admitted = validateCompatibilityMermaid(source)
      expect(admitted).not.toBeNull()
      expect(validateCompatibilityMermaid(source, Math.floor(MERMAID_LIMITS.work * 0.6))).toEqual(admitted)
    }
  })
})
