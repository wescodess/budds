import { describe, expect, test } from 'vitest'
import { normalizeAssistantCitations } from '../../app/utils/normalize-assistant-citations'

describe('normalizeAssistantCitations', () => {
  test('converts parenthesized source labels into numeric citations', () => {
    expect(normalizeAssistantCitations('Photosynthesis happens in chloroplasts (Source 2).'))
      .toBe('Photosynthesis happens in chloroplasts [2].')
  })

  test('converts labeled source brackets with filenames into numeric citations', () => {
    expect(normalizeAssistantCitations('See [Source 1: biology.pdf] for details.'))
      .toBe('See [1] for details.')
  })

  test('leaves existing numeric citations untouched', () => {
    expect(normalizeAssistantCitations('The answer is [3].'))
      .toBe('The answer is [3].')
  })

  test('converts bare source labels into numeric citations', () => {
    expect(normalizeAssistantCitations('See Source 2 for details.'))
      .toBe('See [2] for details.')
  })

  test('converts multiple bare source labels with punctuation', () => {
    expect(normalizeAssistantCitations('Source 2, then SOURCE 4.'))
      .toBe('[2], then [4].')
  })

  test('normalizes multiple citation forms in one string', () => {
    expect(normalizeAssistantCitations('Compare (source 2) with [Source 4: notes.md].'))
      .toBe('Compare [2] with [4].')
  })

  test.each([
    ['a label across a line end', '[Source 1: notes\n]', '[1]'],
    ['a label split by text after a line end', '[Source 1: notes\nmore] x', '[[1]: notes\nmore] x'],
    ['a marker inside a rejected numeral', '[Source 0: Source 1]', '[Source 0: Source 1]'],
    ['an escaped opener before its citation', '\\[ [1] ] (Source 2)', '\\[ [1] ] [2]'],
  ])('keeps accepted forms for %s', (_name, source, expected) => {
    expect(normalizeAssistantCitations(source)).toBe(expected)
  })

  test.each([
    ['Source 1[a](Source 2)', '[1][a][2]'],
    ['Source 1[a](Source 2)[b](Source 3)', '[1][a][2][b][3]'],
    ['(Source 1)[1](Source 1)[1](Source 1)', '[1][1][1][1][1]'],
    ['Source 1 [text](Source 2)\n\n[text]: https://example.com', '[1] [text][2]\n\n[text]: https://example.com'],
    ['[a](x "Source 2") Source 1', '[a](x "Source 2") [1]'],
    ['[t][r] Source 1\n\n[r]: https://example.com', '[t][r] [1]\n\n[r]: https://example.com'],
    ['Source 1(x "`y") Source 2`', '[1](x "`y") Source 2`'],
    ['Source 1(<`y>) Source 2`', '[1](<`y>) Source 2`'],
  ])('normalizes %j once, and the result is a fixed point', (source, expected) => {
    expect(normalizeAssistantCitations(source)).toBe(expected)
    expect(normalizeAssistantCitations(expected)).toBe(expected)
  })

  test('is idempotent, so server transport, provenance signing and client persistence agree', () => {
    const atoms = [
      'Source 1', 'source 2', '(Source 1)', '(Sources 2)', '[Source 1]', '[Source 2: a]', '[Source 1: x\n]', '[Source 0]',
      '[1]', '[2]', '[a]', '[text]', '[', ']', '(', ')', '[]', '(x)', '(x "t")', "(x 't')", '(x (t))', '(<u>)', '(<Source 2>)',
      '(x "`y")', '(<`y>)', '\\"', "\\'", '\\)', '\\>', '(x "a ) b")', '(x "a ( b")', '(<a)b>)', '(<a\\>b>)', '(x "\\"")', '\\\n', '\\\r', '\r', '(<1\\\nb>)', '(<1\rb>)', '(x (a (b))', '(x (a (b) c))', '\r~~~\r', '\r\r    ', '\r> ', '\r[a]: https://e.invalid\r', '\r\n',
      '```a`b\n', '\n- ```\n', '\n> ```\n', '\n1. ```\n', '   ', '\n> > ', '[a\\]b]', '\n[a\\]b]: https://e.invalid\n',
      '\t', '\n2. ```\n', '\n1234567890. ```\n', '\n- > ~~~\n', '  > ', '[a\nb]', '\n[a\nb]: https://e.invalid\n',
      '"', "'", '`', '``', '\\', '\\[', ' ', '\n', '\n\n', '    ', '> ', '- ', '```\n', 'x', '{', '}', '{.c}', ':', '<b>', '<',
      'https://e.invalid/', '\n[a]: https://e.invalid\n', '\n[text]: https://e.invalid\n', '\n[1]: https://e.invalid\n', '---\n', '_', '*',
      '[Source 2: a', '\n]', '\n]\n', '\n    ```', '\n    ~~~', '\n2. ~~~\n', '\n- a\n  ', '\n1. a\n   ', '\n|---|', '| a |', '"Source 2"',
      '\n"', ']:', '[a]:\n', ' https://e.invalid\n', '===', '-', '\n> - ', '(Source 2)<', '\t> ',
    ]
    let seed = 497
    const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648
    for (let index = 0; index < 10_000; index++) {
      const source = Array.from({ length: 1 + Math.floor(random() * 24) }, () => atoms[Math.floor(random() * atoms.length)]).join('')
      const once = normalizeAssistantCitations(source)
      expect(normalizeAssistantCitations(once), JSON.stringify(source)).toBe(once)
    }
  })

  const whitespace = ' '.repeat(29_000)
  test.each([
    ['escaped openers sharing whitespace', `${'\\['.repeat(15_000)}]${whitespace}x (Source 2)`, `${'\\['.repeat(15_000)}]${whitespace}x [2]`],
    ['a whitespace-filled closed label', `[Source 1: y${whitespace}\nx] (Source 2)`, `[[1]: y${whitespace}\nx] [2]`],
    ['open labels sharing one line end', `${'[Source 1: a '.repeat(3_000)}\n\nx] (Source 2)`, `${'[Source 1: a '.repeat(3_000)}\n\nx] (Source 2)`],
    ...[
      ['escaped title quotes', `${'[a](x "\\" '.repeat(6_398)})`],
      ['escaped angle closes', `${'[a](<\\>'.repeat(9_141)}>)`],
      ['parentheses in titles', `${'[a](x "( '.repeat(7_108)}")`],
      ['unclosed titles', `${'[a](x "'.repeat(9_141)})`],
      ['parentheses in angle destinations', `${'[a](<('.repeat(10_664)}>)`],
    ].map(([name, links]) => [`link ${name}`, `${links} Source 2`, `${links} [2]`]),
  ])('stays bounded on %s', (_name, source, expected) => {
    const started = performance.now()
    expect(normalizeAssistantCitations(source)).toBe(expected)
    // Supplementary only: these took seconds to effectively unbounded time before the linear scanner.
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
