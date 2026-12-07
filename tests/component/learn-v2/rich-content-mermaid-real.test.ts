// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { LEARN_RICH_CONTENT_VERSION, type LearnRichContentBody } from '../../../shared/learn-rich-content'
import type { LearnRichBrowserHarnessApi } from './fixtures/rich-content-browser-harness'

declare global {
  interface Window {
    __learnRichTest: LearnRichBrowserHarnessApi
    mermaid: typeof import('mermaid')['default']
    __mermaidRealModule: typeof import('mermaid')['default']
  }
}

let browser: Browser
let context: BrowserContext
let page: Page
const networkRequests: string[] = []

describe('Real Mermaid 12.3.0 + DOMPurify 3.5.0 browser boundary for RichContent (D13)', () => {
  beforeAll(async () => {
    // Build outside Vitest's module transforms; bundle stays strictly in memory.
    const code = execFileSync(
      process.execPath,
      ['tests/component/learn-v2/fixtures/build-rich-content-browser-harness.mjs'],
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
    )
    const executablePath = [
      chromium.executablePath(),
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    ].find(candidate => existsSync(candidate))
    if (!executablePath) {
      throw new Error('Chromium or Chrome is required for real Mermaid SVG verification')
    }

    browser = await chromium.launch({ headless: true, executablePath })
    context = await browser.newContext()
    page = await context.newPage()
    await page.route('**/*', (route) => {
      networkRequests.push(route.request().url())
      return route.abort()
    })

    const pageErrors: string[] = []
    page.on('pageerror', err => pageErrors.push(err.message))

    await page.setContent(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>RichContent browser verification</title>
  <style>
    :root {
      --background: #f7f4ef;
      --foreground: #221f1b;
      --muted: #ede9e3;
      --muted-foreground: #6c645f;
      --border: #ddd9d2;
      --primary: #d7a533;
      --primary-foreground: #221f1b;
      --learn-focus-ring: #b45309;
    }
    .dark {
      --background: #221f1b;
      --foreground: #fbfbf8;
      --muted: #2d2924;
      --muted-foreground: #aca294;
      --border: rgba(255, 255, 255, 0.12);
      --primary: #d7a533;
      --primary-foreground: #221f1b;
      --learn-focus-ring: #d7a533;
    }
    body { margin: 0; padding: 16px; background: var(--background); color: var(--foreground); font-family: "DM Sans", -apple-system, BlinkMacSystemFont, sans-serif; }
    svg { display: block; max-width: 100%; height: auto; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border-width: 0; }
    .overflow-x-auto { overflow-x: auto; }
    .py-1 { padding-top: 4px; padding-bottom: 4px; }
    .min-h-11 { min-height: 44px; }
    .h-6 { height: 24px; }
    .min-w-6 { min-width: 24px; }
    .px-1\\.5 { padding-left: 6px; padding-right: 6px; }
    .p-4 { padding: 16px; }
    .px-3 { padding-left: 12px; padding-right: 12px; }
    .py-2 { padding-top: 8px; padding-bottom: 8px; }
    .inline-flex { display: inline-flex; align-items: center; }
    .flex { display: flex; }
    .flex-wrap { flex-wrap: wrap; }
    .gap-2 { gap: 8px; }
    .bg-primary { background-color: var(--primary); }
    .text-primary-foreground { color: var(--primary-foreground); }
    .bg-muted { background-color: var(--muted); }
    .text-foreground { color: var(--foreground); }
    .text-muted-foreground { color: var(--muted-foreground); }
    .border-border { border-color: var(--border); }
    .text-\\[15px\\] { font-size: 15px; }
    .leading-7 { line-height: 28px; }
    .text-sm { font-size: 14px; }
    .text-xs { font-size: 12px; }
    .font-mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .text-\\[13px\\] { font-size: 13px; }
    .leading-6 { line-height: 24px; }
    .fill-background { fill: var(--background); }
    .fill-muted { fill: var(--muted); }
    .fill-foreground { fill: var(--foreground); }
    .fill-muted-foreground { fill: var(--muted-foreground); }
    .stroke-border { stroke: var(--border); }
    .stroke-primary { stroke: var(--primary); }
    .stroke-muted-foreground { stroke: var(--muted-foreground); }
    button { border: 0; background: transparent; color: inherit; cursor: pointer; font: inherit; }
    a { color: inherit; }
    pre { margin: 0; white-space: pre; }
    table { border-collapse: collapse; width: 100%; }
  </style>
</head>
<body><main id="landmark"></main></body>
</html>`)
    await page.addScriptTag({ path: resolve('node_modules/mermaid/dist/mermaid.min.js') })
    await page.evaluate(() => {
      window.__mermaidRealModule = { ...window.mermaid }
    })
    await page.addScriptTag({ content: code })

    if (pageErrors.length > 0) {
      throw new Error(`Browser harness page errors: ${pageErrors.join('\n')}`)
    }
    const ready = await page.evaluate(() => Boolean(window.__learnRichTest))
    if (!ready) throw new Error('Browser harness failed to initialize')
  }, 120_000)

  afterAll(async () => {
    await context?.close()
    await browser?.close()
  })

  it('uses resolved mermaid@12.3.0 and dompurify@3.5.0 inside Chromium with zero network requests', async () => {
    const mermaidPkg = JSON.parse(readFileSync(resolve('node_modules/mermaid/package.json'), 'utf8')) as { version: string }
    const dompurifyPkg = JSON.parse(readFileSync(resolve('node_modules/dompurify/package.json'), 'utf8')) as { version: string }
    const versions = await page.evaluate(() => window.__learnRichTest.getLearnRichLibraryVersions())
    expect(versions).toEqual({ mermaid: mermaidPkg.version, dompurify: dompurifyPkg.version })
    expect(versions).toEqual({ mermaid: '12.3.0', dompurify: '3.5.0' })
    expect(networkRequests).toEqual([])
  })

  it.each([
    [
      'flowchart LR (momentum conservation)',
      'flowchart LR\n  Initial[Initial Momentum p1 + p2] --> Collision[Isolated Collision]\n  Collision --> Final[Final Momentum total_m * v_f]',
      'Initial momentum p1 plus p2 enters an isolated collision and equals final combined momentum.',
      ['Initial Momentum', 'Isolated Collision', 'Final Momentum'],
    ],
    [
      'flowchart TD with subgraph and dotted edge (approved.html 4-step market flow)',
      'flowchart TD\n  subgraph Analysis [Market steps]\n    Event[The event] --> Side[Supply or demand]\n    Side -.-> Shift[Which way does it shift]\n  end\n  Shift --> Balance[New price and quantity]',
      'Four steps from top to bottom: event, supply or demand, shift direction, and new price and quantity.',
      ['The event', 'Supply or demand', 'Which way does it shift', 'New price and quantity'],
    ],
    [
      'sequenceDiagram with actors, notes, and alt/else block',
      'sequenceDiagram\n  actor Buyer\n  actor Seller\n  participant Market\n  Buyer ->> Market: Higher demand\n  Note over Market: Price adjusts\n  alt Supply fixed\n    Market -->> Seller: Higher price\n  else Supply rises\n    Market -->> Seller: Stable price\n  end',
      'Buyer sends higher demand to Market, price adjusts, and Seller sees higher or stable price depending on supply.',
      ['Buyer', 'Seller', 'Market', 'Higher demand', 'Price adjusts'],
    ],
  ])('renders real %s via mermaid@12.3.0 + dompurify@3.5.0 with passive SVG output and accessible links', async (_label, source, description, expectedLabels) => {
    const res = await page.evaluate(
      ({ source, description }) => window.__learnRichTest.renderLearnMermaid({ source, description }),
      { source, description },
    )
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true })
    if (!res.ok) return

    expect(res.svg).toContain('role="img"')
    expect(res.svg).toContain(`aria-labelledby="${res.titleId}"`)
    expect(res.svg).toContain(`aria-describedby="${res.descId}"`)
    expect(res.svg).toContain(description)
    expect(res.svg).not.toMatch(/<foreignObject|<style| style=|<script|<a\b|<image|<use\b|<animate|<set\b/i)

    const inspection = await page.evaluate((svg) => {
      const box = document.createElement('div')
      box.style.width = '640px'
      box.innerHTML = svg
      document.body.append(box)
      const root = box.querySelector('svg')!
      const bounds = root.getBoundingClientRect()
      const namespaces = [...new Set([...root.querySelectorAll('*')].map(el => el.namespaceURI))]
      const ids = [...root.querySelectorAll('[id]')].map(el => el.id)
      const text = root.textContent ?? ''
      box.remove()
      return {
        width: bounds.width,
        height: bounds.height,
        namespaces,
        uniqueIds: new Set(ids).size === ids.length,
        text,
      }
    }, res.svg)

    expect(inspection.width).toBeGreaterThan(40)
    expect(inspection.height).toBeGreaterThan(40)
    expect(inspection.namespaces).toEqual(['http://www.w3.org/2000/svg'])
    expect(inspection.uniqueIds).toBe(true)
    for (const label of expectedLabels) {
      expect(inspection.text).toContain(label)
    }
    expect(await page.locator('[data-learn-mermaid-staging]').count()).toBe(0)
    expect(networkRequests).toEqual([])
  }, 45_000)

  it('serializes concurrent renders with unique ID namespaces and mounts RichContent in card and 320px drawer widths', async () => {
    const concurrent = await page.evaluate(async () => {
      const [first, second] = await Promise.all([
        window.__learnRichTest.renderLearnMermaid({
          source: 'flowchart TD\n  A[Event] --> B[Shift]',
          description: 'First diagram description.',
        }),
        window.__learnRichTest.renderLearnMermaid({
          source: 'flowchart LR\n  C[Input] --> D[Output]',
          description: 'Second diagram description.',
        }),
      ])
      return { first, second }
    })
    expect(concurrent.first.ok).toBe(true)
    expect(concurrent.second.ok).toBe(true)
    if (concurrent.first.ok && concurrent.second.ok) {
      expect(concurrent.first.titleId).not.toBe(concurrent.second.titleId)
      expect(concurrent.first.descId).not.toBe(concurrent.second.descId)
    }

    // Mount full RichContent worked example matching approved.html State 1 & State 10 (drawer)
    const workedExampleBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'markdown',
          source: 'A late frost destroys a third of this year’s orange harvest. What happens to the price of oranges, and to how many are sold?',
          claimOrders: [],
        },
        {
          kind: 'markdown',
          source: [
            '1. **Find the side.** The frost hits growers, so it changes *supply*, not demand.',
            '2. **Find the direction.** Growers can sell fewer oranges at every price, so supply shifts left.',
            '3. **Read the new balance.** Buyers now compete for fewer oranges, so the price rises and fewer oranges are sold.',
          ].join('\n'),
          claimOrders: [0, 1],
        },
        {
          kind: 'mermaid',
          source: 'flowchart TD\n  Event[The event] --> Side[Supply or demand]\n  Side --> Shift[Which way does it shift]\n  Shift --> Balance[New price and quantity]',
          description: 'Four steps from top to bottom. Start with the event. Ask whether it changes supply or demand. Ask which way that side shifts. The shift gives the new price and quantity.',
          claimOrders: [0],
        },
      ],
    }

    const claims = [
      {
        order: 0,
        claim: 'Frost reduces orange supply, shifting supply left.',
        provenanceTier: 'T0_accepted_evidence',
        sourceCount: 1,
        t1Attribution: null,
        label: 'Intro economics notes, p. 42',
      },
      {
        order: 1,
        claim: 'Lower supply raises equilibrium price and reduces quantity sold.',
        provenanceTier: 'T0_accepted_evidence',
        sourceCount: 1,
        t1Attribution: null,
        label: 'Lecture 5 slides, slide 9',
      },
      {
        order: 2,
        claim: 'WITHHELD_GUIDE_CANARY',
        provenanceTier: 'T0_accepted_evidence',
        sourceCount: 1,
        t1Attribution: null,
        label: 'Withheld guide source',
      },
    ]

    for (const widthPx of [720, 384, 320]) {
      await page.evaluate(({ body, claims, widthPx }) => {
        window.__learnRichTest.mount(
          {
            body,
            claims,
            allowedClaimOrders: [0, 1],
            surfaceId: 'surf_worked_example_body',
            contentRevision: 1,
          },
          { widthPx },
        )
      }, { body: workedExampleBody, claims, widthPx })

      await expect.poll(() => page.locator('#host [data-testid="learn-rich-mermaid-svg"] svg[role="img"]').count(), { timeout: 20_000 }).toBe(1)

      const metrics = await page.evaluate(() => {
        const host = document.querySelector('#host')!
        const svg = host.querySelector('[data-testid="learn-rich-mermaid-svg"] svg')!
        const hostRect = host.getBoundingClientRect()
        const svgRect = svg.getBoundingClientRect()
        return {
          hostWidth: hostRect.width,
          svgWidth: svgRect.width,
          svgHeight: svgRect.height,
          hasWithheldCanary: host.innerHTML.includes('WITHHELD_GUIDE_CANARY'),
          hasForbiddenSvg: host.querySelectorAll('foreignObject, style, script, a, image, use').length,
        }
      })

      expect(metrics.svgWidth).toBeGreaterThan(0)
      expect(metrics.svgWidth).toBeLessThanOrEqual(metrics.hostWidth + 1)
      expect(metrics.svgHeight).toBeGreaterThan(40)
      expect(metrics.hasWithheldCanary).toBe(false)
      expect(metrics.hasForbiddenSvg).toBe(0)

      // Toggle "Text version of this diagram" disclosure and verify equivalent description is revealed
      const details = page.locator('#host [data-testid="learn-rich-mermaid-text-toggle"]')
      await details.locator('summary').click()
      await expect.poll(() => details.evaluate(el => el.hasAttribute('open'))).toBe(true)
      expect(await details.locator('p').textContent()).toContain('Four steps from top to bottom.')

      // Click citation pill and source row button
      await page.locator('#host [data-testid="learn-rich-citation-pill-1-0"]').click()
      await page.locator('#host [data-testid="learn-rich-source-1"]').click()
      const selected = await page.evaluate(() => window.__learnRichTest.getSelectedCitations())
      expect(selected).toEqual([
        { surfaceId: 'surf_worked_example_body', segmentIndex: 1, claimOrder: 0, displayNumber: 1, isButton: true },
        { surfaceId: 'surf_worked_example_body', segmentIndex: null, claimOrder: 1, displayNumber: 2, isButton: true },
      ])

      const reports = await page.evaluate(() => window.__learnRichTest.getDeliveryReports())
      expect(reports.at(-1)).toMatchObject({
        realizedDelivery: 'rich',
        diagramCount: 1,
        renderedDiagramCount: 1,
        fallbackDiagramCount: 0,
        failureCodes: [],
        libraryVersions: { mermaid: '12.3.0', dompurify: '3.5.0' },
      })

      await page.evaluate(() => window.__learnRichTest.unmount())
    }

    expect(networkRequests).toEqual([])
  }, 60_000)

  it('rejects malicious, external-ref, duplicate-ID, invalid-viewBox, and oversize SVGs through real DOMPurify 3.5.0', async () => {
    const unsafeStructures = [
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>XSS</div></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://evil.example"><text>Click</text></a></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><use href="#target"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="x" from="0" to="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="x" to="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><filter id="f"><feImage href="https://evil.example/a.png"/><script>alert(1)</script></filter></defs><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><script>alert(1)</script></linearGradient></defs><rect width="10" height="10"/></svg>',
    ]
    for (const rawSvg of unsafeStructures) {
      const res = await page.evaluate(
        svg => window.__learnRichTest.sanitizeLearnMermaidSvg(svg, { prefix: 'learn-test', description: 'Safe description.' }),
        rawSvg,
      )
      expect(res, rawSvg).toEqual({ ok: false, code: 'svg_unsafe_structure' })
    }

    const unsafeAttrs = [
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" onclick="alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" style="background:url(https://evil.example)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="url(https://evil.example/x)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" href="https://evil.example"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url(https://evil.example/leak.css);</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.node{background:url(https://evil.example/bg.png)}</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.node{width:expression(alert(1))}</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.node{background:url(/app/secret)}</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>.node{background:\\75rl(//evil.example)}</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@\\69mport "//evil.example/x.css";</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" style="background:\\75rl(//evil.example)"/></svg>',
    ]
    for (const rawSvg of unsafeAttrs) {
      const res = await page.evaluate(
        svg => window.__learnRichTest.sanitizeLearnMermaidSvg(svg, { prefix: 'learn-test', description: 'Safe description.' }),
        rawSvg,
      )
      expect(res, rawSvg).toEqual({ ok: false, code: 'svg_unsafe_attribute' })
    }

    const badRefs = [
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" marker-end="url(https://evil.example/#a)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10" marker-end="url(#missing)"/></svg>',
    ]
    for (const rawSvg of badRefs) {
      const res = await page.evaluate(
        svg => window.__learnRichTest.sanitizeLearnMermaidSvg(svg, { prefix: 'learn-test', description: 'Safe description.' }),
        rawSvg,
      )
      expect(res, rawSvg).toEqual({ ok: false, code: 'svg_invalid_reference' })
    }

    const duplicateIds = await page.evaluate(() =>
      window.__learnRichTest.sanitizeLearnMermaidSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><g id="same"/><g id="same"/></svg>',
        { prefix: 'learn-test', description: 'Safe description.' },
      ),
    )
    expect(duplicateIds).toEqual({ ok: false, code: 'svg_invalid_id' })

    const badViewBox = await page.evaluate(() =>
      window.__learnRichTest.sanitizeLearnMermaidSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 -5 10"><rect width="10" height="10"/></svg>',
        { prefix: 'learn-test', description: 'Safe description.' },
      ),
    )
    expect(badViewBox).toEqual({ ok: false, code: 'svg_invalid_viewbox' })

    const oversizeBytes = await page.evaluate(() =>
      window.__learnRichTest.sanitizeLearnMermaidSvg(
        `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(256 * 1024)}</svg>`,
        { prefix: 'learn-test', description: 'Safe description.' },
      ),
    )
    expect(oversizeBytes).toEqual({ ok: false, code: 'svg_oversize' })

    const oversizeElements = await page.evaluate(() =>
      window.__learnRichTest.sanitizeLearnMermaidSvg(
        `<svg xmlns="http://www.w3.org/2000/svg">${'<rect x="0" y="0" width="1" height="1"/>'.repeat(4_100)}</svg>`,
        { prefix: 'learn-test', description: 'Safe description.' },
      ),
    )
    expect(oversizeElements).toEqual({ ok: false, code: 'svg_oversize' })

    const rewritten = await page.evaluate(() =>
      window.__learnRichTest.sanitizeLearnMermaidSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" id="m-root" viewBox="0 0 260 120" style="max-width:260px"><style>.node{fill:red}.edge{marker-end:url(#arrow)}</style><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L10 5 L0 10 z"/></marker></defs><g class="node"><rect x="10" y="10" width="90" height="40" rx="8"/><text x="55" y="34">Initial</text></g><path d="M100 30 L160 30" class="edge-pattern-dotted" marker-end="url(#arrow)"/></svg>',
        { prefix: 'learn-owned', description: 'Initial state leads forward.', title: 'State flow' },
      ),
    )
    expect(rewritten.ok).toBe(true)
    if (rewritten.ok) {
      expect(rewritten.svg).toContain('marker-end="url(#learn-owned-1)"')
      expect(rewritten.svg).toContain('id="learn-owned-title"')
      expect(rewritten.svg).toContain('id="learn-owned-desc"')
      expect(rewritten.svg).toContain('aria-labelledby="learn-owned-title"')
      expect(rewritten.svg).toContain('aria-describedby="learn-owned-desc"')
      expect(rewritten.svg).toContain('fill-background stroke-border')
      expect(rewritten.svg).toContain('stroke-dasharray="4 4"')
      expect(rewritten.svg).not.toMatch(/<style| style=|m-root|url\(#arrow\)/)
    }
    expect(networkRequests).toEqual([])
  })

  it('discards stale async Mermaid completions after revision change and unmount, skips bindFunctions, and falls back on unsafe SVG', async () => {
    await page.evaluate(() => {
      const ctx = window as unknown as {
        __savedRender: typeof window.__mermaidRealModule.render
        __resolveSlow?: (value: { svg: string, bindFunctions?: () => void }) => void
        __bindCalls: number
        __renderStep: number
      }
      ctx.__savedRender = window.__mermaidRealModule.render
      ctx.__bindCalls = 0
      ctx.__renderStep = 0
      window.__mermaidRealModule.render = (async (id: string, source: string, container?: Element) => {
        ctx.__renderStep++
        if (ctx.__renderStep === 1) {
          return await new Promise((resolve) => {
            ctx.__resolveSlow = resolve
          })
        }
        if (ctx.__renderStep === 2) {
          return {
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><text x="60" y="30">FRESH_V2_SVG</text></svg>',
            bindFunctions: () => { ctx.__bindCalls++ },
          }
        }
        if (ctx.__renderStep === 3) {
          return {
            svg: '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>UNSAFE_CANARY</div></foreignObject></svg>',
          }
        }
        return ctx.__savedRender(id, source, container)
      }) as typeof window.__mermaidRealModule.render
    })

    try {
      const bodyV1: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  A[Old] --> B[Stale]', description: 'Old diagram v1.', claimOrders: [] }],
      }
      const bodyV2: LearnRichContentBody = {
        version: LEARN_RICH_CONTENT_VERSION,
        segments: [{ kind: 'mermaid', source: 'flowchart LR\n  C[New] --> D[Fresh]', description: 'Fresh diagram v2.', claimOrders: [] }],
      }

      await page.evaluate((body) => {
        window.__learnRichTest.mount({ body, contentRevision: 1, teachingEpochId: 'epoch-d-browser' })
      }, bodyV1)

      await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { __resolveSlow?: unknown }).__resolveSlow))).toBe(true)

      // Update to revision 2 while revision 1 is still pending
      await page.evaluate((body) => {
        window.__learnRichTest.update({ body, contentRevision: 2 })
      }, bodyV2)

      // Resolve slow revision 1 render — must be discarded and revision 2 must win
      await page.evaluate(() => {
        const ctx = window as unknown as { __resolveSlow?: (value: { svg: string, bindFunctions?: () => void }) => void, __bindCalls: number }
        ctx.__resolveSlow?.({
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><text x="60" y="30">STALE_V1_SVG</text></svg>',
          bindFunctions: () => { ctx.__bindCalls++ },
        })
      })

      await expect.poll(() => page.locator('#host [data-testid="learn-rich-mermaid-svg"]').textContent()).toContain('FRESH_V2_SVG')
      expect(await page.locator('#host').innerHTML()).not.toContain('STALE_V1_SVG')
      expect(await page.evaluate(() => (window as unknown as { __bindCalls: number }).__bindCalls)).toBe(0)

      // Revision 3 returns unsafe foreignObject SVG -> must fall back to authorized description and report svg_unsafe_structure
      await page.evaluate(() => {
        window.__learnRichTest.update({ contentRevision: 3 })
      })
      await expect.poll(() => page.evaluate(() => window.__learnRichTest.getDeliveryReports().at(-1)?.failureCodes ?? [])).toEqual(['svg_unsafe_structure'])
      expect(await page.locator('#host [data-testid="learn-rich-mermaid-svg"]').count()).toBe(0)
      expect(await page.locator('#host [data-testid="learn-rich-mermaid-fallback"]').textContent()).toContain('Fresh diagram v2.')
      expect(await page.locator('#host').innerHTML()).not.toContain('UNSAFE_CANARY')
      expect(await page.locator('#host').innerHTML()).not.toContain('epoch-d-browser')
    }
    finally {
      await page.evaluate(() => {
        const ctx = window as unknown as { __savedRender?: typeof window.__mermaidRealModule.render }
        if (ctx.__savedRender) window.__mermaidRealModule.render = ctx.__savedRender
        window.__learnRichTest.unmount()
      })
    }
    expect(await page.locator('[data-learn-mermaid-staging]').count()).toBe(0)
    expect(networkRequests).toEqual([])
  }, 45_000)

  it('passes axe WCAG 2.1/2.2 AA (zero violations) across dark and light themes at 384px and 320px with T0/T1 citations, links, <pre>, and wide <table>', async () => {
    const richBody: LearnRichContentBody = {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        {
          kind: 'markdown',
          source: [
            'Review [Open Physics Notes](https://example.org/physics/momentum) before solving the collision step.',
            '',
            '```ts',
            'const momentumConservationEquation = "p_initial_total_system_vector === p_final_total_system_vector_closed_boundary"',
            '```',
            '',
            '| System State | Object A Velocity (m/s) | Object B Velocity (m/s) | Combined Momentum (kg m/s) | Conservation Check |',
            '| :--- | :---: | :---: | :---: | ---: |',
            '| Before impact | +4.00 | 0.00 | +8.00 | Conserved |',
            '| After impact | +2.00 | +2.00 | +8.00 | Conserved |',
          ].join('\n'),
          claimOrders: [0, 1],
        },
        {
          kind: 'mermaid',
          source: 'flowchart TD\n  Before[Before impact] --> After[After impact]',
          description: 'Momentum before impact equals momentum after impact.',
          claimOrders: [0],
        },
      ],
    }

    const claims = [
      {
        order: 0,
        claim: 'Total momentum is conserved in an isolated collision.',
        provenanceTier: 'T0_accepted_evidence',
        sourceCount: 1,
        t1Attribution: null,
        label: 'Mechanics notes, ch. 4',
      },
      {
        order: 1,
        claim: 'External reference summarizes elastic vs inelastic collision formulas.',
        provenanceTier: 'T1_fetched_attributed',
        sourceCount: 0,
        t1Attribution: {
          canonicalLocator: 'https://example.org/physics/momentum',
          attributionLabel: 'Open Physics Notes',
        },
      },
    ]

    try {
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((mode) => {
          document.documentElement.classList.toggle('dark', mode === 'dark')
        }, theme)

        for (const widthPx of [384, 320] as const) {
          await page.evaluate(({ body, claims, widthPx }) => {
            window.__learnRichTest.mount(
              { body, claims, surfaceId: 'surf_a11y_audit', contentRevision: 1 },
              { widthPx },
            )
            const host = document.querySelector('#host')
            const landmark = document.querySelector('#landmark')
            if (host && landmark && host.parentElement !== landmark) {
              landmark.append(host)
            }
          }, { body: richBody, claims, widthPx })

          await expect.poll(() => page.locator('#host [data-testid="learn-rich-mermaid-svg"] svg[role="img"]').count(), { timeout: 20_000 }).toBe(1)

          const { linkHeight, lineHeight } = await page.locator('#host a').evaluate(el => ({
            linkHeight: el.getBoundingClientRect().height,
            lineHeight: getComputedStyle(el.closest('p')!).lineHeight,
          }))
          expect(linkHeight, `${theme} ${widthPx}px link target height`).toBeGreaterThanOrEqual(24)
          expect(lineHeight, `${theme} ${widthPx}px paragraph line-height`).toBe('28px')

          const axeResults = await new AxeBuilder({ page })
            .include('#host')
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
            .analyze()

          expect(
            axeResults.violations.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.map(n => n.html) })),
            `${theme} ${widthPx}px axe violations`,
          ).toEqual([])

          await page.evaluate(() => window.__learnRichTest.unmount())
        }
      }
    }
    finally {
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        window.__learnRichTest.unmount()
      })
    }

    expect(networkRequests).toEqual([])
  }, 60_000)
})
