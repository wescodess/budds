import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { createSSRApp, defineComponent, h, Suspense } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { useNuxtApp, useRuntimeConfig } from '#app'
import {
  LEARN_RICH_CONTENT_LIMITS,
  LEARN_RICH_CONTENT_VERSION,
  LEARN_RICH_RENDERING_CONTRACT,
  type LearnRichContentBody,
} from '#shared/learn-rich-content'
import { projectLearnTeachingForPlayer } from '#shared/learn-v2-teaching-api'
import RichContent from '~/components/learn/RichContent.vue'
import {
  LEARN_MERMAID_LIBRARY_VERSION,
  LEARN_MERMAID_MAX_SVG_BYTES,
  LEARN_MERMAID_RENDER_POLICY_VERSION,
  LEARN_RICH_RENDERER_VERSION,
  getLearnRichLibraryVersions,
  renderLearnMermaid,
  sanitizeLearnMermaidSvg,
  type LearnRichCitationClaim,
  type LearnRichCitationSelectPayload,
  type LearnRichDeliveryReport,
  type MermaidModule,
} from '~/utils/render-learn-mermaid'
import {
  FIXTURE_IDS,
  FIXTURE_OBJECTIVE_METADATA,
  FIXTURE_SCHEDULE_METADATA,
  FIXTURE_STAGE_STATES,
  createRichT0TeachingCandidateV2,
  createTeachingOnlyLowerTierCandidateV2,
} from '../../fixtures/learn-v2-teaching-contracts'

const { mermaidInitialize, mermaidRender, mermaidGetConfig, mermaidBindFunctions } = vi.hoisted(() => ({
  mermaidInitialize: vi.fn(),
  mermaidRender: vi.fn(),
  mermaidGetConfig: vi.fn(),
  mermaidBindFunctions: vi.fn(),
}))

vi.mock('mermaid', () => ({
  default: {
    initialize: mermaidInitialize,
    render: mermaidRender,
    mermaidAPI: {
      defaultConfig: {
        secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges'],
      },
      getConfig: mermaidGetConfig,
    },
  },
}))

const SIMPLE_MERMAID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" id="m-root" viewBox="0 0 260 120" style="max-width: 260px;"><style>.node { fill: red; }</style><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z"/></marker></defs><g class="node"><rect x="10" y="10" width="90" height="40" rx="8"/><text x="55" y="34">Initial</text></g><path d="M100 30 L160 30" class="edge-pattern-dotted" marker-end="url(#arrow)"/><g class="node"><rect x="160" y="10" width="90" height="40" rx="8"/><text x="205" y="34">Final</text></g></svg>'

function makeT0Claim(order: number, claim: string, label?: string): LearnRichCitationClaim {
  return {
    order,
    claim,
    provenanceTier: 'T0_accepted_evidence',
    sourceCount: 1,
    t1Attribution: null,
    ...(label ? { label } : {}),
  }
}

describe('Learn RichContent player and static Mermaid boundary (D13)', () => {
  const wrappers: Array<{ unmount: () => void }> = []

  beforeEach(() => {
    vi.clearAllMocks()
    mermaidGetConfig.mockImplementation(() => mermaidInitialize.mock.calls.at(-1)?.[0] ?? {})
    mermaidRender.mockResolvedValue({
      svg: SIMPLE_MERMAID_SVG,
      bindFunctions: mermaidBindFunctions,
    })
  })

  afterEach(() => {
    for (const wrapper of wrappers.splice(0)) {
      wrapper.unmount()
    }
    for (const staging of document.querySelectorAll('[data-learn-mermaid-staging]')) {
      staging.remove()
    }
  })

  it('pins and reports the actual resolved mermaid@12.3.0 and dompurify@3.5.0 library versions', () => {
    const mermaidPkg = JSON.parse(readFileSync(resolve('node_modules/mermaid/package.json'), 'utf8')) as { version: string }
    const dompurifyPkg = JSON.parse(readFileSync(resolve('node_modules/dompurify/package.json'), 'utf8')) as { version: string }
    expect(mermaidPkg.version).toBe('12.3.0')
    expect(dompurifyPkg.version).toBe('3.5.0')
    expect(LEARN_MERMAID_LIBRARY_VERSION).toBe(mermaidPkg.version)
    expect(getLearnRichLibraryVersions()).toEqual({
      mermaid: '12.3.0',
      dompurify: '3.5.0',
    })
  })

  it('renders D3 frozen Today and Canvas teaching surfaces with exact Markdown, Mermaid, and per-segment citations', async () => {
    const candidate = createRichT0TeachingCandidateV2()
    const todayProjection = projectLearnTeachingForPlayer(candidate, {
      player: 'today',
      studySessionId: FIXTURE_IDS.studySessionId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 4,
      objectiveMetadata: FIXTURE_OBJECTIVE_METADATA,
      scheduleMetadata: FIXTURE_SCHEDULE_METADATA,
      stageState: FIXTURE_STAGE_STATES.afterPredictionAccepted,
    })
    expect(todayProjection.status).toBe('available')
    if (todayProjection.status !== 'available') return

    const explanation = todayProjection.surfaces.find(s => s.role === 'explanation_body')!
    const wrapper = await mountSuspended(RichContent, {
      props: {
        body: explanation.body,
        claims: todayProjection.claims,
        allowedClaimOrders: explanation.claimOrders,
        citationLabels: {
          0: 'Physics notes, ch. 4',
          1: 'Collision lab guide, p. 12',
        },
        surfaceId: explanation.surfaceId,
        contentRevision: todayProjection.contentRevision,
        teachingEpochId: 'epoch-phase-d-001',
      },
    })
    wrappers.push(wrapper)

    await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(1))

    // Heading depth 3 + inline code + Mermaid rendered with isolated staging & bindFunctions skipped
    expect(wrapper.find('h3').text()).toBe('Momentum Conservation')
    expect(wrapper.find('p code').text()).toBe('v_f = (m1*v1 + m2*v2) / (m1 + m2)')
    expect(mermaidBindFunctions).not.toHaveBeenCalled()
    expect(document.querySelector('[data-learn-mermaid-staging]')).toBeNull()
    expect(wrapper.find('[data-learn-rich-segment="1"]').text()).toContain('initial total momentum p1 plus p2')

    // Sources row contains ONLY claims referenced by explanation_body (orders 0 & 1), NOT retrieval claim 3
    const sourceButtons = wrapper.findAll('[data-testid^="learn-rich-source-"]')
    expect(sourceButtons.map(b => b.attributes('data-claim-order'))).toEqual(['0', '1'])
    expect(wrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Sources')
    expect(wrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Physics notes, ch. 4')
    expect(wrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Collision lab guide, p. 12')
    expect(wrapper.text()).not.toContain('Impulse equals net force')

    // Epoch attribution stays in delivery report and never leaks to learner DOM
    expect(wrapper.html()).not.toContain('epoch-phase-d-001')
    const reports = wrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>
    const latest = reports.at(-1)![0]
    expect(latest).toMatchObject({
      surfaceId: explanation.surfaceId,
      contentRevision: 4,
      richContentVersion: LEARN_RICH_CONTENT_VERSION,
      renderingContract: LEARN_RICH_RENDERING_CONTRACT,
      rendererVersion: LEARN_RICH_RENDERER_VERSION,
      mermaidPolicyVersion: LEARN_MERMAID_RENDER_POLICY_VERSION,
      libraryVersions: { mermaid: '12.3.0', dompurify: '3.5.0' },
      teachingEpochId: 'epoch-phase-d-001',
      diagramCount: 1,
    })

    // Canvas projection works through the exact same player
    const canvasProjection = projectLearnTeachingForPlayer(candidate, {
      player: 'canvas',
      threadId: FIXTURE_IDS.threadId,
      activityId: FIXTURE_IDS.activityId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 4,
      objectiveMetadata: FIXTURE_OBJECTIVE_METADATA,
      scheduleMetadata: FIXTURE_SCHEDULE_METADATA,
      stageState: FIXTURE_STAGE_STATES.canvasPracticeActivity,
    })
    expect(canvasProjection.status).toBe('available')
    if (canvasProjection.status !== 'available') return
    const worked = canvasProjection.surfaces.find(s => s.role === 'worked_example_body')!
    const canvasWrapper = await mountSuspended(RichContent, {
      props: {
        body: worked.body,
        claims: canvasProjection.claims,
        allowedClaimOrders: worked.claimOrders,
        surfaceId: worked.surfaceId,
      },
    })
    wrappers.push(canvasWrapper)
    expect(canvasWrapper.findAll('ol > li')).toHaveLength(2)
    expect(canvasWrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Source')
    expect(canvasWrapper.findAll('[data-testid^="learn-rich-source-"]')).toHaveLength(1)
  })

  it('renders every approved Markdown AST node natively and keeps mermaid fences inert without calling Mermaid or global MDC maps', async () => {
    const config = useRuntimeConfig()
    const originalMdc = config.public.mdc
    let globalCanaryMounts = 0
    const canaryComponent = defineComponent({
      setup() {
        globalCanaryMounts++
        return () => h('aside', 'GLOBAL_MDC_CANARY')
      },
    })
    Object.assign(config.public, {
      mdc: {
        components: {
          prose: true,
          map: { p: 'GlobalMdcCanary', pre: 'GlobalMdcCanary', a: 'GlobalMdcCanary', citation: 'GlobalMdcCanary' },
        },
      },
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('rendering must never fetch'))

    try {
      const body: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [
          {
            kind: 'markdown',
            source: [
              '### Heading Three',
              '',
              '#### Heading Four',
              '',
              'Intro with **strong**, *emphasis*, `inline()`, literal [1] text, and [external link](https://example.org/notes?a=1).',
              'Line one  \nLine two',
              '',
              '> Quoted idea',
              '',
              '---',
              '',
              '3. Third step',
              '4. Fourth step',
              '',
              '- Bullet alpha',
              '- Bullet beta',
              '',
              '| Left | Center | Right |',
              '| :--- | :---: | ---: |',
              '| A | B | C |',
              '',
              '```ts',
              'const x = 1 < 2',
              '```',
              '',
              '```mermaid',
              'flowchart TD',
              '  A --> B',
              '```',
              '',
              '```unknown-lang',
              'raw text',
              '```',
            ].join('\n'),
            claimOrders: [],
          },
        ],
      }

      const wrapper = await mountSuspended(RichContent, {
        props: { body },
        global: { components: { GlobalMdcCanary: canaryComponent } },
      })
      wrappers.push(wrapper)
      await flushPromises()

      expect(globalCanaryMounts).toBe(0)
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(mermaidRender).not.toHaveBeenCalled()

      expect(wrapper.find('h3').text()).toBe('Heading Three')
      expect(wrapper.find('h4').text()).toBe('Heading Four')
      expect(wrapper.find('strong').text()).toBe('strong')
      expect(wrapper.find('em').text()).toBe('emphasis')
      expect(wrapper.find('p code').text()).toBe('inline()')
      expect(wrapper.find('br').exists()).toBe(true)
      expect(wrapper.find('blockquote').text()).toContain('Quoted idea')
      expect(wrapper.find('hr').exists()).toBe(true)
      expect(wrapper.find('ol').attributes('start')).toBe('3')
      expect(wrapper.findAll('ol > li')).toHaveLength(2)
      expect(wrapper.findAll('ul > li')).toHaveLength(2)

      // Literal [1] stays plain text — no expand-citations chat substitution
      expect(wrapper.text()).toContain('literal [1] text')
      expect(wrapper.findAll('button')).toHaveLength(0)

      // External link has strict noopener noreferrer and target=_blank
      const link = wrapper.find('a')
      expect(link.attributes('href')).toBe('https://example.org/notes?a=1')
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')

      // Semantic table with aligned columns
      const headers = wrapper.findAll('thead th[scope="col"]')
      expect(headers.map(th => th.text())).toEqual(['Left', 'Center', 'Right'])
      expect(headers[0]!.classes()).toContain('text-left')
      expect(headers[1]!.classes()).toContain('text-center')
      expect(headers[2]!.classes()).toContain('text-right')

      // Fenced code blocks remain inert text nodes; mermaid and unknown languages normalize to plaintext
      const codeBlocks = wrapper.findAll('pre > code')
      expect(codeBlocks).toHaveLength(3)
      expect(codeBlocks[0]!.attributes('data-language')).toBe('ts')
      expect(codeBlocks[0]!.text()).toBe('const x = 1 < 2')
      expect(codeBlocks[1]!.attributes('data-language')).toBe('plaintext')
      expect(codeBlocks[1]!.text()).toContain('flowchart TD')
      expect(codeBlocks[2]!.attributes('data-language')).toBe('plaintext')
      expect(codeBlocks[2]!.text()).toBe('raw text')
    }
    finally {
      fetchSpy.mockRestore()
      Object.assign(config.public, { mdc: originalMdc })
    }
  })

  it.each<readonly [string, string | (() => string)]>([
    ['raw script tag', '<script>alert("CANARY_XSS")</script>'],
    ['raw img onerror', '<img src="x" onerror="alert(1)"> CANARY_IMG'],
    ['raw svg', '<svg onload="alert(1)"><text>CANARY_SVG</text></svg>'],
    ['raw iframe', '<iframe src="https://evil.example">CANARY_IFRAME</iframe>'],
    ['raw html style', '<style>body{display:none}</style> CANARY_STYLE'],
    ['markdown image', '![CANARY_PIC](https://example.org/pic.png)'],
    ['mdc block directive', '::alert\nCANARY_MDC\n::'],
    ['mdc inline component', ':citation[CANARY_COMP]'],
    ['mdc named slot', '#header\nCANARY_SLOT'],
    ['mdc attribute extension', '**CANARY_ATTR**{.evil #canary}'],
    ['vue interpolation', 'Value {{ CANARY_INTERP }}'],
    ['vue event binding', 'Text @click="CANARY_EVENT"'],
    ['vue v-html binding', 'Text v-html="CANARY_VHTML"'],
    ['yaml frontmatter', '---\ntitle: CANARY_FM\n---\nBody'],
    ['level-1 heading', '# CANARY_H1'],
    ['level-2 heading', '## CANARY_H2'],
    ['javascript url', '[CANARY_JS](javascript:alert(1))'],
    ['vbscript url', '[CANARY_VBS](vbscript:msgbox(1))'],
    ['data url', '[CANARY_DATA](data:text/html,<script>alert(1)</script>)'],
    ['file url', '[CANARY_FILE](file:///etc/passwd)'],
    ['blob url', '[CANARY_BLOB](blob:https://example.org/canary)'],
    ['relative app url', '[CANARY_REL](/app/private)'],
    ['dot-relative url', '[CANARY_DOT](./secret)'],
    ['protocol-relative url', '[CANARY_PROTO](//example.org/path)'],
    ['fragment url', '[CANARY_HASH](#section)'],
    ['current app origin url', () => `[CANARY_ORIGIN](${new URL('/app/learn', window.location.origin).href})`],
    ['configured siteUrl origin', () => `[CANARY_SITEURL](${new URL('/app', String(useRuntimeConfig().public.siteUrl)).href})`],
    ['credentialed url', '[CANARY_CRED](https://user:pass@example.org/x)'],
    ['control-encoded url', '[CANARY_CTRL](https://example.org/%0a)'],
    ['malformed percent url', '[CANARY_PCT](https://example.org/%zz)'],
    ['reference-style link def', '[ref]: https://example.org\nCANARY_REF'],
  ])('rejects malicious Markdown/URL case (%s) with approved unavailable state and zero canary leak', async (_label, sourceOrFactory) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not fetch'))
    try {
      const source = typeof sourceOrFactory === 'function' ? sourceOrFactory() : sourceOrFactory
      const body = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source, claimOrders: [] }],
      } as unknown as LearnRichContentBody

      const wrapper = await mountSuspended(RichContent, { props: { body } })
      wrappers.push(wrapper)
      await flushPromises()

      expect(wrapper.find('[data-testid="learn-rich-unavailable"]').exists()).toBe(true)
      expect(wrapper.text()).toContain('This content isn’t available right now.')
      expect(wrapper.html()).not.toContain('CANARY_')
      expect(wrapper.find('a, img, iframe, script, style, svg[role="img"]').exists()).toBe(false)
      expect(fetchSpy).not.toHaveBeenCalled()
    }
    finally {
      fetchSpy.mockRestore()
    }
  })

  it('rejects invalid body shapes, versions, bounds, missing descriptions, and Mermaid syntax attacks with zero raw leak', async () => {
    const overSegments: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: Array.from({ length: LEARN_RICH_CONTENT_LIMITS.maxSegments + 1 }, (_, i) => ({
        kind: 'markdown',
        source: `CANARY_SEG_${i}`,
        claimOrders: [],
      })),
    }

    const threeDiagrams: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: Array.from({ length: 3 }, (_, i) => ({
        kind: 'mermaid',
        source: `flowchart TD\n  A${i}[Start] --> B${i}[End]`,
        description: `CANARY_DIAG_${i}`,
        claimOrders: [],
      })),
    }

    const invalidCases: Array<[string, unknown, Record<string, unknown>?]> = [
      ['null body', null],
      ['wrong version', { version: 'learn.rich-content.v99', segments: [{ kind: 'markdown', source: 'CANARY_VER', claimOrders: [] }] }],
      ['empty segments', { version: LEARN_RICH_CONTENT_VERSION, segments: [] }],
      ['extra top-level key', { version: LEARN_RICH_CONTENT_VERSION, segments: [{ kind: 'markdown', source: 'CANARY_EXTRA', claimOrders: [] }], meta: 'bad' }],
      ['too many segments', overSegments],
      ['too many diagrams per body', threeDiagrams],
      ['session diagram ceiling exceeded', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A --> B', description: 'CANARY_SESS_DIAG', claimOrders: [] }],
      }, { existingSessionDiagramCount: LEARN_RICH_CONTENT_LIMITS.maxDiagramsPerSession }],
      ['tighter maxCodeUnits exceeded', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'markdown', source: `CANARY_LIMIT ${'x'.repeat(120)}`, claimOrders: [] }],
      }, { maxCodeUnits: 50 }],
      ['missing mermaid description', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A --> B', description: '   ', claimOrders: [] }],
      }],
      ['html in mermaid description', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A --> B', description: '<b>CANARY_DESC_HTML</b>', claimOrders: [] }],
      }],
      ['mermaid init directive', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: '%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n  A --> B', description: 'CANARY_INIT', claimOrders: [] }],
      }],
      ['mermaid click handler', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A --> B\n  click A "https://example.org"', description: 'CANARY_CLICK', claimOrders: [] }],
      }],
      ['mermaid style statement', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A --> B\n  style A fill:#f00', description: 'CANARY_STYLE', claimOrders: [] }],
      }],
      ['unsupported mermaid diagram family', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'pie\n  "A" : 50', description: 'CANARY_PIE', claimOrders: [] }],
      }],
      ['mermaid >32 entities', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'mermaid',
          source: ['flowchart TD', ...Array.from({ length: 33 }, (_, i) => `  N${i}[Node ${i}]`)].join('\n'),
          description: 'CANARY_ENTITIES',
          claimOrders: [],
        }],
      }],
      ['mermaid >64 edges', {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{
          kind: 'mermaid',
          source: ['flowchart TD', ...Array.from({ length: 65 }, (_, i) => `  A${i % 8} --> B${i % 8}`)].join('\n'),
          description: 'CANARY_EDGES',
          claimOrders: [],
        }],
      }],
    ]

    for (const [label, body, extraProps] of invalidCases) {
      const wrapper = await mountSuspended(RichContent, {
        props: {
          body: body as LearnRichContentBody,
          ...extraProps,
        },
      })
      wrappers.push(wrapper)
      await flushPromises()

      expect(wrapper.find('[data-testid="learn-rich-unavailable"]').exists(), label).toBe(true)
      expect(wrapper.html(), label).not.toContain('CANARY_')
      expect(mermaidRender, label).not.toHaveBeenCalled()
    }
  })

  it('locks strict Mermaid config, isolates staging, skips bindFunctions, and cleans up error nodes', async () => {
    await renderLearnMermaid({
      source: 'flowchart LR\n  A[Event] --> B[Outcome]',
      description: 'Event leads to outcome.',
    })

    expect(mermaidInitialize).toHaveBeenCalledTimes(1)
    const config = mermaidInitialize.mock.calls[0]![0]
    expect(config).toEqual(expect.objectContaining({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      arrowMarkerAbsolute: false,
      suppressErrorRendering: true,
      maxTextSize: LEARN_RICH_CONTENT_LIMITS.maxMermaidSourceCodeUnits,
      maxEdges: LEARN_RICH_CONTENT_LIMITS.maxMermaidEdges,
      flowchart: expect.objectContaining({ htmlLabels: false }),
    }))
    expect(config.secure).toEqual(expect.arrayContaining([
      'secure',
      'securityLevel',
      'startOnLoad',
      'maxTextSize',
      'suppressErrorRendering',
      'maxEdges',
      'htmlLabels',
      'arrowMarkerAbsolute',
      'flowchart',
      'sequence',
    ]))
    expect(mermaidRender).toHaveBeenCalledWith(
      expect.stringMatching(/^learn-mermaid-\d+$/),
      'flowchart LR\n  A[Event] --> B[Outcome]',
      expect.any(HTMLElement),
    )
    expect(mermaidBindFunctions).not.toHaveBeenCalled()
    expect(document.querySelector('[data-learn-mermaid-staging]')).toBeNull()
  })

  it('rejects oversize, bad-prefix, and invalid-description SVGs before DOM insertion', () => {
    expect(sanitizeLearnMermaidSvg(
      `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(LEARN_MERMAID_MAX_SVG_BYTES)}</svg>`,
      { prefix: 'learn-test', description: 'Safe description.' },
    )).toEqual({ ok: false, code: 'svg_oversize' })

    expect(sanitizeLearnMermaidSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      { prefix: 'bad prefix!', description: 'Safe description.' },
    )).toEqual({ ok: false, code: 'svg_invalid_id' })

    expect(sanitizeLearnMermaidSvg(
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      { prefix: 'learn-test', description: '<b>Unsafe</b>' },
    )).toEqual({ ok: false, code: 'invalid_mermaid_description' })
  })

  it('falls back to authorized equivalent description on Mermaid import, render, or sanitizer failure while preserving citations', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A[Cause] --> B[Effect]',
          description: 'Cause leads directly to effect in the isolated system.',
          claimOrders: [0],
        },
      ],
    }
    const claims = [makeT0Claim(0, 'Cause leads to effect.', 'Notes p. 7')]

    // Case 1: render throws
    mermaidRender.mockRejectedValueOnce(new Error('RAW_EXCEPTION_HTML <b>boom</b>'))
    const wrapper = await mountSuspended(RichContent, {
      props: { body, claims, surfaceId: 'surf_diag', contentRevision: 2, teachingEpochId: 'epoch-d' },
    })
    wrappers.push(wrapper)

    await vi.waitFor(() => {
      const reports = wrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>
      expect(reports.at(-1)?.[0].failureCodes).toEqual(['mermaid_render_failed'])
    })

    expect(wrapper.find('[data-testid="learn-rich-mermaid-fallback"]').text()).toContain('Cause leads directly to effect')
    expect(wrapper.text()).not.toContain('RAW_EXCEPTION_HTML')
    expect(wrapper.text()).not.toContain('flowchart LR')
    expect(wrapper.find('[data-testid="learn-rich-citation-pill-0-0"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-rich-source-0"]').text()).toContain('Notes p. 7')

    const renderFailureReport = (wrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>).at(-1)![0]
    expect(renderFailureReport.realizedDelivery).toBe('rich_with_diagram_text_fallback')
    expect(renderFailureReport.fallbackDiagramCount).toBe(1)
    expect(renderFailureReport.teachingEpochId).toBe('epoch-d')

    // Case 2: sanitizer rejects unsafe SVG returned by Mermaid
    mermaidRender.mockResolvedValueOnce({
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>UNSAFE_SVG_CANARY</div></foreignObject></svg>',
    })
    await wrapper.setProps({ contentRevision: 3 })
    await vi.waitFor(() => {
      const reports = wrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>
      expect(reports.at(-1)?.[0].failureCodes).toEqual(['svg_unsafe_structure'])
    })
    expect(wrapper.find('[data-testid="learn-rich-mermaid-svg"]').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('UNSAFE_SVG_CANARY')
    expect(wrapper.find('[data-testid="learn-rich-mermaid-fallback"]').text()).toContain('Cause leads directly to effect')

    // Case 3: direct import failure via renderLearnMermaid
    const importFail = await renderLearnMermaid({
      source: 'flowchart LR\n  A --> B',
      description: 'A connects to B.',
      load: () => Promise.reject(new Error('chunk load failed') as unknown as MermaidModule),
    })
    expect(importFail).toEqual({ ok: false, code: 'mermaid_import_failed' })

    // Case 4: mermaid.initialize throws on first diagram -> fails closed without stalling second diagram
    const twoDiagramBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A[First] --> B[Step]',
          description: 'First diagram fallback text.',
          claimOrders: [0],
        },
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  C[Second] --> D[Step]',
          description: 'Second diagram fallback text.',
          claimOrders: [0],
        },
      ],
    }

    mermaidInitialize.mockImplementationOnce(() => {
      throw new Error('INIT_EXPLODED <b>raw</b>')
    })
    const initFailDirect = await renderLearnMermaid({
      source: 'flowchart LR\n  A --> B',
      description: 'A connects to B.',
    })
    expect(initFailDirect).toEqual({ ok: false, code: 'mermaid_render_failed' })
    expect(document.querySelector('[data-learn-mermaid-staging]')).toBeNull()

    mermaidInitialize.mockImplementationOnce(() => {
      throw new Error('INIT_FIRST_FAILED')
    })
    mermaidRender.mockClear()
    const twoWrapper = await mountSuspended(RichContent, {
      props: { body: twoDiagramBody, claims, surfaceId: 'surf_two_diag' },
    })
    wrappers.push(twoWrapper)

    await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(1))
    expect(mermaidRender).toHaveBeenCalledWith(
      expect.stringMatching(/^learn-mermaid-\d+$/),
      'flowchart LR\n  C[Second] --> D[Step]',
      expect.any(HTMLElement),
    )
    const twoReports = twoWrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>
    expect(twoReports.at(-1)![0].failureCodes).toContain('mermaid_render_failed')
    expect(twoWrapper.find('[data-learn-rich-segment="0"] [data-testid="learn-rich-mermaid-fallback"]').text()).toContain('First diagram fallback text.')
    expect(twoWrapper.text()).not.toContain('INIT_FIRST_FAILED')
    expect(document.querySelector('[data-learn-mermaid-staging]')).toBeNull()
  })

  it('discards stale async Mermaid completions after revision change and after unmount', async () => {
    let resolveSlow!: (value: { svg: string }) => void
    mermaidRender
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve }))
      .mockResolvedValueOnce({
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><text x="60" y="30">FRESH_V2_SVG</text></svg>',
      })

    const bodyV1: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A[Old] --> B[Stale]', description: 'Old diagram v1.', claimOrders: [] }],
    }
    const bodyV2: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [{ kind: 'mermaid', source: 'flowchart LR\n  C[New] --> D[Fresh]', description: 'Fresh diagram v2.', claimOrders: [] }],
    }

    const wrapper = await mountSuspended(RichContent, {
      props: { body: bodyV1, contentRevision: 1 },
    })
    wrappers.push(wrapper)

    await vi.waitFor(() => expect(resolveSlow).toBeTypeOf('function'))

    // Switch to revision 2 while revision 1 render is still pending
    await wrapper.setProps({ body: bodyV2, contentRevision: 2 })

    // Complete slow revision 1 render now — it must be discarded and revision 2 must execute next
    resolveSlow({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><text x="60" y="30">STALE_V1_SVG</text></svg>',
    })

    await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(2))
    expect(wrapper.text()).toContain('Fresh diagram v2.')
    expect(wrapper.html()).not.toContain('STALE_V1_SVG')
    expect(wrapper.text()).not.toContain('Old diagram v1.')

    // Now trigger a pending render and unmount before it resolves
    let resolveAfterUnmount!: (value: { svg: string }) => void
    mermaidRender.mockImplementationOnce(() => new Promise((resolve) => { resolveAfterUnmount = resolve }))
    await wrapper.setProps({ body: bodyV1, contentRevision: 3 })
    await vi.waitFor(() => expect(resolveAfterUnmount).toBeTypeOf('function'))

    wrapper.unmount()
    resolveAfterUnmount({
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><text x="60" y="30">POST_UNMOUNT_SVG</text></svg>',
    })
    await flushPromises()
    expect(document.querySelector('[data-learn-mermaid-staging]')).toBeNull()
  })

  it('enforces exact per-segment citation projection, rejects dangling references, hides unreferenced guide claims, and handles T1/T2 tiers', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: 'First claim paragraph.', claimOrders: [0] },
        { kind: 'markdown', source: '1. Second claim step.', claimOrders: [2] },
      ],
    }
    const claims: LearnRichCitationClaim[] = [
      makeT0Claim(0, 'Primary claim zero.', 'Intro economics notes, p. 42'),
      makeT0Claim(1, 'HIDDEN_GUIDE_CANARY_CLAIM', 'Hidden guide source'),
      makeT0Claim(2, 'Primary claim two.', 'Lecture 5 slides, slide 9'),
    ]

    const wrapper = await mountSuspended(RichContent, {
      props: {
        body,
        claims,
        allowedClaimOrders: [0, 2],
        surfaceId: 'surf_worked_example',
      },
    })
    wrappers.push(wrapper)

    // Segment 0 has ONLY claim 0 (display #1); Segment 1 has ONLY claim 2 (display #2)
    const seg0 = wrapper.find('[data-learn-rich-segment="0"]')
    const seg1 = wrapper.find('[data-learn-rich-segment="1"]')
    expect(seg0.findAll('button[data-claim-order]').map(b => [b.attributes('data-claim-order'), b.text()])).toEqual([['0', '1']])
    expect(seg1.findAll('button[data-claim-order]').map(b => [b.attributes('data-claim-order'), b.text()])).toEqual([['2', '2']])

    // Unreferenced hidden-guide claim 1 MUST NOT appear anywhere in DOM
    expect(wrapper.html()).not.toContain('HIDDEN_GUIDE_CANARY_CLAIM')
    expect(wrapper.html()).not.toContain('Hidden guide source')

    // Clicking segment pill emits exact surfaceId, segmentIndex, claimOrder, displayNumber, trigger
    await seg1.find('button[data-claim-order="2"]').trigger('click')
    const emitted = wrapper.emitted('citation-select') as Array<[LearnRichCitationSelectPayload]>
    expect(emitted).toHaveLength(1)
    expect(emitted[0]![0]).toMatchObject({
      surfaceId: 'surf_worked_example',
      segmentIndex: 1,
      claimOrder: 2,
      displayNumber: 2,
    })
    expect(emitted[0]![0].trigger).toBeInstanceOf(HTMLButtonElement)

    // Clicking Sources row button emits segmentIndex: null with exact claimOrder
    await wrapper.find('[data-testid="learn-rich-source-0"]').trigger('click')
    expect((wrapper.emitted('citation-select') as Array<[LearnRichCitationSelectPayload]>)[1]![0]).toMatchObject({
      surfaceId: 'surf_worked_example',
      segmentIndex: null,
      claimOrder: 0,
      displayNumber: 1,
    })

    // Dangling claim reference (e.g. evidence revoked/purged) -> fail closed to unavailable state
    await wrapper.setProps({ claims: [claims[0]!] })
    expect(wrapper.find('[data-testid="learn-rich-unavailable"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="learn-rich-unavailable"]').attributes('data-failure-code')).toBe('unresolved_claim_reference')
    expect(wrapper.text()).not.toContain('First claim paragraph.')

    // Lower-tier T1 & T2 surfaces: T1 renders Reference attribution; T2 renders NO fake Source row
    const lowerTier = createTeachingOnlyLowerTierCandidateV2()
    const lowerProjection = projectLearnTeachingForPlayer(lowerTier, {
      player: 'today',
      studySessionId: FIXTURE_IDS.studySessionId,
      sessionContentId: FIXTURE_IDS.sessionContentId,
      contentRevision: 1,
      objectiveMetadata: FIXTURE_OBJECTIVE_METADATA,
      scheduleMetadata: FIXTURE_SCHEDULE_METADATA,
      stageState: FIXTURE_STAGE_STATES.teachingOnlyReady,
    })
    expect(lowerProjection.status).toBe('available')
    if (lowerProjection.status !== 'available') return

    const t1Surface = lowerProjection.surfaces.find(s => s.provenanceTier === 'T1_fetched_attributed')!
    const t1Wrapper = await mountSuspended(RichContent, {
      props: {
        body: t1Surface.body,
        claims: lowerProjection.claims,
        allowedClaimOrders: t1Surface.claimOrders,
        surfaceId: t1Surface.surfaceId,
      },
    })
    wrappers.push(t1Wrapper)
    expect(t1Wrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Reference')
    expect(t1Wrapper.find('[data-testid="learn-rich-sources"]').text()).toContain('Open Physics Notes')
    const t1SourceButton = t1Wrapper.find('[data-testid="learn-rich-source-0"]')
    expect(t1SourceButton.attributes('aria-label')).toBeUndefined()
    expect(t1SourceButton.text().replace(/\s+/g, ' ').trim()).toContain('Reference 1: Open Physics Notes')
    expect(t1SourceButton.text().replace(/\s+/g, ' ').trim()).toContain('(fetched, not source-checked)')
    expect(t1Wrapper.find('[data-testid="learn-rich-citation-pill-0-0"]').attributes('aria-label')).toContain('fetched, not source-checked')

    const t2Surface = lowerProjection.surfaces.find(s => s.provenanceTier === 'T2_illustrative_synthesis')!
    const t2Wrapper = await mountSuspended(RichContent, {
      props: {
        body: t2Surface.body,
        claims: lowerProjection.claims,
        allowedClaimOrders: t2Surface.claimOrders,
        surfaceId: t2Surface.surfaceId,
      },
    })
    wrappers.push(t2Wrapper)
    expect(t2Wrapper.text()).toContain('billiard balls')
    expect(t2Wrapper.find('[data-testid="learn-rich-sources"]').exists()).toBe(false)
    expect(t2Wrapper.findAll('button[data-claim-order]')).toHaveLength(0)
  })

  it('allows angle brackets in claims/labels as inert text, rejects malformed citationLabels, and canonicalizes t1Attribution locators', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: 'Generic arrays and inequalities are valid domain claims.', claimOrders: [0, 1] },
      ],
    }
    const claims: LearnRichCitationClaim[] = [
      makeT0Claim(0, 'Array<T> enforces element type safety.'),
      {
        order: 1,
        claim: 'When x<y, supply exceeds demand.',
        provenanceTier: 'T1_fetched_attributed',
        sourceCount: 0,
        t1Attribution: {
          canonicalLocator: 'HTTPS://Example.ORG:443/notes/lesson?a=1',
          attributionLabel: 'Econ notes (x<y)',
        },
      },
    ]

    const wrapper = await mountSuspended(RichContent, {
      props: { body, claims, surfaceId: 'surf_angle_brackets' },
    })
    wrappers.push(wrapper)

    expect(wrapper.find('[data-testid="learn-rich-unavailable"]').exists()).toBe(false)
    const source0 = wrapper.find('[data-testid="learn-rich-source-0"]')
    const source1 = wrapper.find('[data-testid="learn-rich-source-1"]')
    expect(source0.attributes('aria-label')).toBeUndefined()
    expect(source0.text().replace(/\s+/g, ' ').trim()).toBe('Source 1: Array<T> enforces element type safety.')
    expect(wrapper.find('[data-testid="learn-rich-citation-pill-0-0"]').attributes('aria-label')).toBe('Source 1: Array<T> enforces element type safety.')
    expect(source1.attributes('aria-label')).toBeUndefined()
    expect(source1.text().replace(/\s+/g, ' ').trim()).toBe('Reference 2: Econ notes (x<y) (fetched, not source-checked)')
    expect(wrapper.find('[data-testid="learn-rich-citation-pill-0-1"]').attributes('aria-label')).toBe('Reference 2 (fetched, not source-checked): Econ notes (x<y)')
    expect(wrapper.find('t').exists()).toBe(false)

    // Clicking T1 source emits canonicalized URL rather than raw uppercase/default-port input
    await wrapper.find('[data-testid="learn-rich-source-1"]').trigger('click')
    const selected = (wrapper.emitted('citation-select') as Array<[LearnRichCitationSelectPayload]>)[0]![0]
    expect(selected.claim.t1Attribution).toEqual({
      canonicalLocator: 'https://example.org/notes/lesson?a=1',
      attributionLabel: 'Econ notes (x<y)',
    })

    // Non-record citationLabels must fail closed without leaking content
    for (const badLabels of ['abc', ['label'], 42]) {
      const badWrapper = await mountSuspended(RichContent, {
        props: {
          body,
          claims,
          citationLabels: badLabels as unknown as Record<number, string>,
        },
      })
      wrappers.push(badWrapper)
      expect(badWrapper.find('[data-testid="learn-rich-unavailable"]').exists()).toBe(true)
      expect(badWrapper.find('[data-testid="learn-rich-unavailable"]').attributes('data-failure-code')).toBe('invalid_claim_projection')
      expect(badWrapper.text()).not.toContain('Generic arrays')
    }
  })

  it('does not re-invoke Mermaid render when unrelated prop references (claims/citationLabels) update with identical content', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A[Start] --> B[Finish]',
          description: 'Start flows to finish.',
          claimOrders: [0],
        },
      ],
    }
    const claims: LearnRichCitationClaim[] = [makeT0Claim(0, 'Start leads to finish.', 'Lecture 1')]

    const wrapper = await mountSuspended(RichContent, {
      props: {
        body,
        claims,
        citationLabels: { 0: 'Lecture 1' },
        surfaceId: 'surf_stable_mermaid',
        contentRevision: 1,
      },
    })
    wrappers.push(wrapper)

    await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(1))

    // Pass fresh cloned references for claims and citationLabels without changing Mermaid inputs
    await wrapper.setProps({
      claims: claims.map(entry => ({ ...entry })),
      citationLabels: { 0: 'Lecture 1' },
    })
    await flushPromises()

    expect(mermaidRender).toHaveBeenCalledTimes(1)
  })

  it('makes scrollable <pre> and <table> wrappers keyboard-focusable and pads inline links for 24px target parity', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'markdown',
          source: [
            'Read [external notes](https://example.org/notes) carefully.',
            '',
            '```ts',
            'const veryLongIdentifier = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"',
            '```',
            '',
            '| Column A | Column B | Column C |',
            '| :--- | :---: | ---: |',
            '| Value 1 | Value 2 | Value 3 |',
          ].join('\n'),
          claimOrders: [],
        },
      ],
    }
    const wrapper = await mountSuspended(RichContent, { props: { body } })
    wrappers.push(wrapper)

    const pre = wrapper.find('pre')
    expect(pre.attributes('tabindex')).toBe('0')
    expect(pre.classes()).toContain('focus-visible:ring-[var(--learn-focus-ring)]')

    const tableRegion = wrapper.find('[role="region"][aria-label="Scrollable table"]')
    expect(tableRegion.exists()).toBe(true)
    expect(tableRegion.attributes('tabindex')).toBe('0')
    expect(tableRegion.classes()).toContain('focus-visible:ring-[var(--learn-focus-ring)]')
    expect(tableRegion.find('table').exists()).toBe(true)

    const link = wrapper.find('a')
    expect(link.classes()).toContain('py-1')
  })

  it('supports deterministic plain-text fallback mode while preserving exact segment citations and epoch attribution', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: '1. Step **one** with `code`.', claimOrders: [0] },
        { kind: 'mermaid', source: 'flowchart LR\n  A --> B', description: 'Step A flows to step B.', claimOrders: [1] },
      ],
    }
    const claims = [
      makeT0Claim(0, 'Claim zero', 'Notes p. 1'),
      makeT0Claim(1, 'Claim one', 'Notes p. 2'),
    ]
    const wrapper = await mountSuspended(RichContent, {
      props: {
        body,
        claims,
        plainTextFallbackOnly: true,
        teachingEpochId: 'epoch-d-text',
      },
    })
    wrappers.push(wrapper)
    await flushPromises()

    expect(mermaidRender).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="learn-rich-plain-fallback"]').exists()).toBe(true)
    expect(wrapper.find('[data-learn-rich-segment="0"]').text()).toContain('1. Step one with code.')
    expect(wrapper.find('[data-learn-rich-segment="0"] button[data-claim-order="0"]').exists()).toBe(true)
    expect(wrapper.find('[data-learn-rich-segment="1"]').text()).toContain('Step A flows to step B.')
    expect(wrapper.find('[data-learn-rich-segment="1"] button[data-claim-order="1"]').exists()).toBe(true)
    expect(wrapper.findAll('[data-testid^="learn-rich-source-"]')).toHaveLength(2)

    const report = (wrapper.emitted('delivery-change') as Array<[LearnRichDeliveryReport]>).at(-1)![0]
    expect(report.realizedDelivery).toBe('text_fallback')
    expect(report.teachingEpochId).toBe('epoch-d-text')
  })

  it('renders authorized equivalent diagram text on SSR without calling Mermaid and hydrates without mismatch', async () => {
    const body: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: 'A late frost changes *supply*, not demand.', claimOrders: [0] },
        {
          kind: 'mermaid',
          source: 'flowchart TD\n  Event[The event] --> Shift[Supply shifts left]',
          description: 'The event shifts supply left to raise price.',
          claimOrders: [0],
        },
      ],
    }
    const claims = [makeT0Claim(0, 'Frost reduces orange supply.', 'Intro economics notes, p. 42')]
    const nuxt = useNuxtApp()

    const createApp = () => {
      const app = createSSRApp({
        render: () => h(Suspense, null, {
          default: () => h(RichContent, { body, claims, surfaceId: 'surf_ssr' }),
        }),
      })
      Object.assign(app, { $nuxt: nuxt })
      return app
    }

    const ssrHtml = await renderToString(createApp())
    expect(mermaidRender).not.toHaveBeenCalled()
    expect(ssrHtml).toContain('<em>supply</em>')
    expect(ssrHtml).toContain('The event shifts supply left to raise price.')
    expect(ssrHtml).toContain('Intro economics notes, p. 42')
    expect(ssrHtml).not.toContain('flowchart TD')
    expect(ssrHtml).not.toMatch(/<svg[^>]*role="img"/)

    // Hydrate into real DOM and verify zero Vue hydration warnings + async SVG upgrade
    const host = document.createElement('main')
    host.innerHTML = ssrHtml
    document.body.append(host)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const clientApp = createApp()
    try {
      clientApp.mount(host)
      await vi.waitFor(() => expect(mermaidRender).toHaveBeenCalledTimes(1))
      expect(host.textContent).toContain('The event shifts supply left to raise price.')
      expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('Hydration')
    }
    finally {
      clientApp.unmount()
      host.remove()
      warnSpy.mockRestore()
    }
  })
})
