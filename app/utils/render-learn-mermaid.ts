import createDOMPurify from 'dompurify'
import {
  LEARN_RICH_CONTENT_LIMITS,
  LEARN_RICH_CONTENT_VERSION,
  LEARN_RICH_RENDERING_CONTRACT,
  hasProhibitedRichTextChars,
  hasUnpairedUtf16Surrogate,
  validateLearnMermaid,
  type LearnRichContentFailureCode,
} from '#shared/learn-rich-content'
import type { LearnPublicClaim } from '#shared/learn-v2-teaching-api'

export const LEARN_RICH_RENDERER_VERSION = 'learn.rich-content.player.v1' as const
export const LEARN_MERMAID_RENDER_POLICY_VERSION = 'learn.mermaid-render-policy.v1' as const
export const LEARN_MERMAID_LIBRARY_VERSION = '12.3.0' as const
export const LEARN_MERMAID_MAX_SVG_BYTES = 256 * 1024
export const LEARN_MERMAID_MAX_SVG_ELEMENTS = 4_096

export const LEARN_MERMAID_FAILURE_CODES = [
  'ssr_unavailable',
  'invalid_mermaid_source',
  'invalid_mermaid_description',
  'mermaid_import_failed',
  'mermaid_render_failed',
  'svg_oversize',
  'svg_unsafe_structure',
  'svg_unsafe_attribute',
  'svg_invalid_id',
  'svg_invalid_reference',
  'svg_invalid_viewbox',
  'svg_sanitize_failed',
  'stale_render',
] as const

export type LearnMermaidFailureCode = typeof LEARN_MERMAID_FAILURE_CODES[number]

export type LearnRichCitationClaim = Pick<
  LearnPublicClaim,
  'order' | 'claim' | 'provenanceTier' | 'sourceCount' | 't1Attribution'
> & {
  label?: string
}

export type LearnRichCitationSelectPayload = {
  surfaceId: string | null
  segmentIndex: number | null
  claimOrder: number
  displayNumber: number
  claim: LearnRichCitationClaim
  trigger: HTMLButtonElement | null
}

export type LearnRichRealizedDelivery =
  | 'rich'
  | 'rich_with_diagram_text_fallback'
  | 'text_fallback'
  | 'unavailable'

export type LearnRichDeliveryFailureCode =
  | LearnRichContentFailureCode
  | LearnMermaidFailureCode
  | 'unresolved_claim_reference'
  | 'invalid_claim_projection'

export type LearnRichDeliveryReport = {
  surfaceId: string | null
  contentRevision: number | null
  richContentVersion: typeof LEARN_RICH_CONTENT_VERSION
  renderingContract: typeof LEARN_RICH_RENDERING_CONTRACT
  rendererVersion: typeof LEARN_RICH_RENDERER_VERSION
  mermaidPolicyVersion: typeof LEARN_MERMAID_RENDER_POLICY_VERSION
  libraryVersions: {
    mermaid: string
    dompurify: string
  }
  teachingEpochId: string | null
  realizedDelivery: LearnRichRealizedDelivery
  diagramCount: number
  renderedDiagramCount: number
  fallbackDiagramCount: number
  failureCodes: LearnRichDeliveryFailureCode[]
}

export type MermaidModule = typeof import('mermaid')

export type SanitizeLearnMermaidSvgOptions = {
  prefix: string
  description: string
  title?: string
}

export type SanitizeLearnMermaidSvgResult =
  | {
    ok: true
    svg: string
    titleId: string
    descId: string
  }
  | {
    ok: false
    code: LearnMermaidFailureCode
  }

export type RenderLearnMermaidInput = {
  source: string
  description: string
  title?: string
  isCurrent?: () => boolean
  load?: () => Promise<MermaidModule>
}

export type RenderLearnMermaidResult =
  | {
    ok: true
    svg: string
    titleId: string
    descId: string
    diagramType: 'flowchart' | 'sequenceDiagram'
    entityCount: number
    edgeCount: number
  }
  | {
    ok: false
    code: LearnMermaidFailureCode
  }

export function getLearnRichLibraryVersions(): { mermaid: string, dompurify: string } {
  const dompurifyVersion = typeof createDOMPurify.version === 'string' && createDOMPurify.version.length > 0
    ? createDOMPurify.version
    : '3.5.0'
  return {
    mermaid: LEARN_MERMAID_LIBRARY_VERSION,
    dompurify: dompurifyVersion,
  }
}

export function getLearnRichRendererMetadata() {
  return {
    richContentVersion: LEARN_RICH_CONTENT_VERSION,
    renderingContract: LEARN_RICH_RENDERING_CONTRACT,
    rendererVersion: LEARN_RICH_RENDERER_VERSION,
    mermaidPolicyVersion: LEARN_MERMAID_RENDER_POLICY_VERSION,
    libraryVersions: getLearnRichLibraryVersions(),
  } as const
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml'
const RAW_HTML_TAG_RE = /<[a-zA-Z!/?]/
const PREFIX_RE = /^[a-z][a-z0-9_-]{0,63}$/i
const ACTOR_FIGURE_ID_RE = /^actor-man-(?:torso|arms)\d+$/
const SAFE_ATTR_VALUE_RE = /^[\d\s.,()+eEa-zA-Z%-]*$/
const UNSAFE_ATTR_VALUE_RE = /\burl\s*\(|https?:|data:|javascript:|vbscript:|file:|blob:|@import|expression\s*\(/i
const UNSAFE_STYLE_VALUE_RE = /\\|\burl\s*\(|https?:|data:|javascript:|vbscript:|file:|blob:|@import|expression\s*\(/i
const UNSAFE_STYLE_TEXT_RE = /\\|@import|expression\s*\(|https?:|data:|javascript:|vbscript:|file:|blob:/i
const CSS_URL_CALL_RE = /\burl\s*\(/gi
const SAFE_CSS_FRAGMENT_URL_RE = /^\s*(?:"#[A-Za-z0-9_.:-]+"|'#[A-Za-z0-9_.:-]+'|#[A-Za-z0-9_.:-]+)\s*\)/

const ALLOWED_SVG_TAGS = [
  'svg',
  'g',
  'defs',
  'symbol',
  'marker',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
  'clipPath',
] as const

const ALLOWED_SVG_TAG_SET = new Set<string>(ALLOWED_SVG_TAGS)

const ALLOWED_SVG_ATTRS = [
  'xmlns',
  'id',
  'class',
  'viewBox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'text-anchor',
  'dominant-baseline',
  'font-size',
  'font-family',
  'dy',
  'dx',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
  'orient',
  'clip-path',
  'preserveAspectRatio',
  'role',
  'aria-labelledby',
  'aria-describedby',
] as const

const FORBIDDEN_SVG_TAGS = [
  'foreignObject',
  'a',
  'image',
  'use',
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'audio',
  'video',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'animate',
  'animateMotion',
  'animateTransform',
  'set',
  'mpath',
  'filter',
  'feImage',
  'feDropShadow',
  'feGaussianBlur',
  'linearGradient',
  'radialGradient',
  'pattern',
  'mask',
  'switch',
  'metadata',
] as const

const FORBIDDEN_SVG_ATTRS = [
  'style',
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
] as const

// Mermaid emits internal styling/filter wrapper elements that we replace with application-owned CSS.
// Removing any other element (e.g., foreignObject, script, a, image, use, animate) is a hard rejection.
const PERMITTED_STRIPPED_ELEMENTS = new Set([
  'body',
  'style',
  'filter',
  'feDropShadow',
  'linearGradient',
  'radialGradient',
  'stop',
])

const STRIPPED_CONTAINER_ELEMENTS = new Set([
  'filter',
  'linearGradient',
  'radialGradient',
])

const FORBIDDEN_STRIPPED_DESCENDANT_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'image',
  'feimage',
  'use',
  'a',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
])

const FORBIDDEN_STRIPPED_ATTR_NAMES = new Set([
  'href',
  'xlink:href',
  'src',
  'action',
  'formaction',
  'filter',
])

const FRAGMENT_REFERENCE_ATTRS = new Set([
  'marker-start',
  'marker-mid',
  'marker-end',
  'clip-path',
])

// Application-owned Tailwind SVG utility classes (scanned by Tailwind v4 for both light & dark themes).
const APP_SVG_CLASS_ALLOWLIST = new Set([
  'mx-auto',
  'block',
  'h-auto',
  'max-w-full',
  'fill-background',
  'fill-muted',
  'fill-foreground',
  'fill-muted-foreground',
  'stroke-border',
  'stroke-primary',
  'stroke-muted-foreground',
])

const LOCKED_SECURE_KEYS = [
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
  'themeCSS',
  'fontFamily',
  'theme',
  'themeVariables',
  'look',
  'layout',
] as const

function hasUnsafeStyleText(cssText: string): boolean {
  if (UNSAFE_STYLE_TEXT_RE.test(cssText)) return true
  CSS_URL_CALL_RE.lastIndex = 0
  for (let match = CSS_URL_CALL_RE.exec(cssText); match; match = CSS_URL_CALL_RE.exec(cssText)) {
    const rest = cssText.slice(match.index + match[0].length)
    if (!SAFE_CSS_FRAGMENT_URL_RE.test(rest)) {
      return true
    }
  }
  return false
}

let cachedMermaidPromise: Promise<MermaidModule> | null = null
let renderQueue: Promise<unknown> = Promise.resolve()
let renderSequence = 0

function isSafeAccessibleText(value: unknown, maxCodeUnits: number): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxCodeUnits) return false
  if (hasUnpairedUtf16Surrogate(trimmed) || hasProhibitedRichTextChars(trimmed)) return false
  if (RAW_HTML_TAG_RE.test(trimmed)) return false
  return true
}

function isSyntheticPurifierBodyWrapper(
  item: ReturnType<typeof createDOMPurify>['removed'][number],
): boolean {
  return (
    'element' in item
    && item.element instanceof Element
    && item.element.localName === 'body'
    && item.element.namespaceURI === HTML_NAMESPACE
    && item.element.parentElement === null
  )
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length
}

function dropRepeatedUnreferencedActorFigureIds(root: Element, elements: Element[]): void {
  const seen = new Set<string>()
  for (const line of root.querySelectorAll('g.actor-man > line[id]')) {
    const id = line.getAttribute('id')
    if (!id || !ACTOR_FIGURE_ID_RE.test(id)) continue
    const referenced = elements.some(el =>
      Array.from(el.attributes).some(
        attr => attr.name !== 'id' && attr.value.split(/[\s#()]+/).includes(id),
      ),
    )
    if (seen.has(id) && !referenced) {
      line.removeAttribute('id')
    }
    seen.add(id)
  }
}

export function loadLearnMermaid(): Promise<MermaidModule> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('ssr_unavailable'))
  }
  if (!cachedMermaidPromise) {
    cachedMermaidPromise = import('mermaid').catch((error) => {
      cachedMermaidPromise = null
      throw error
    })
  }
  return cachedMermaidPromise
}

export function sanitizeLearnMermaidSvg(
  rawSvg: string,
  options: SanitizeLearnMermaidSvgOptions,
): SanitizeLearnMermaidSvgResult {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { ok: false, code: 'ssr_unavailable' }
  }
  if (!PREFIX_RE.test(options.prefix)) {
    return { ok: false, code: 'svg_invalid_id' }
  }
  if (!isSafeAccessibleText(options.description, LEARN_RICH_CONTENT_LIMITS.maxMermaidDescriptionCodeUnits)) {
    return { ok: false, code: 'invalid_mermaid_description' }
  }
  const accessibleTitle = options.title === undefined ? 'Diagram' : options.title.trim()
  if (!isSafeAccessibleText(accessibleTitle, 160)) {
    return { ok: false, code: 'invalid_mermaid_description' }
  }
  if (typeof rawSvg !== 'string' || !rawSvg.trim()) {
    return { ok: false, code: 'svg_sanitize_failed' }
  }
  if (utf8ByteLength(rawSvg) > LEARN_MERMAID_MAX_SVG_BYTES) {
    return { ok: false, code: 'svg_oversize' }
  }

  let purifier: ReturnType<typeof createDOMPurify>
  try {
    purifier = createDOMPurify(window)
  }
  catch {
    return { ok: false, code: 'svg_sanitize_failed' }
  }

  const baseConfig = {
    ALLOWED_TAGS: [...ALLOWED_SVG_TAGS],
    ALLOWED_ATTR: [...ALLOWED_SVG_ATTRS],
    FORBID_TAGS: [...FORBIDDEN_SVG_TAGS],
    FORBID_ATTR: [...FORBIDDEN_SVG_ATTRS],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  }

  let cleanedDom: Element
  try {
    const result = purifier.sanitize(rawSvg, { ...baseConfig, RETURN_DOM: true })
    if (!(result instanceof Element)) {
      return { ok: false, code: 'svg_unsafe_structure' }
    }
    cleanedDom = result
  }
  catch {
    return { ok: false, code: 'svg_sanitize_failed' }
  }

  for (const removedItem of purifier.removed) {
    if ('element' in removedItem && removedItem.element instanceof Element) {
      const tagName = removedItem.element.localName
      if (!PERMITTED_STRIPPED_ELEMENTS.has(tagName)) {
        return { ok: false, code: 'svg_unsafe_structure' }
      }
      if (tagName === 'style' && hasUnsafeStyleText(removedItem.element.textContent ?? '')) {
        return { ok: false, code: 'svg_unsafe_attribute' }
      }
      if (
        STRIPPED_CONTAINER_ELEMENTS.has(tagName)
        && Array.from(removedItem.element.querySelectorAll('*')).some(
          desc => FORBIDDEN_STRIPPED_DESCENDANT_TAGS.has(desc.localName.toLowerCase()),
        )
      ) {
        return { ok: false, code: 'svg_unsafe_structure' }
      }
    }
    if ('attribute' in removedItem && removedItem.attribute) {
      const attrName = removedItem.attribute.name.toLowerCase()
      const attrValue = removedItem.attribute.value ?? ''
      if (attrName.startsWith('on') || FORBIDDEN_STRIPPED_ATTR_NAMES.has(attrName)) {
        return { ok: false, code: 'svg_unsafe_attribute' }
      }
      if (attrName === 'style' && UNSAFE_STYLE_VALUE_RE.test(attrValue)) {
        return { ok: false, code: 'svg_unsafe_attribute' }
      }
    }
  }

  if (cleanedDom.children.length !== 1) {
    return { ok: false, code: 'svg_unsafe_structure' }
  }
  const root = cleanedDom.firstElementChild
  if (!root || root.localName !== 'svg' || root.namespaceURI !== SVG_NAMESPACE) {
    return { ok: false, code: 'svg_unsafe_structure' }
  }

  // Strip any Mermaid-authored title/desc so the application owns accessible naming/description.
  for (const existing of Array.from(root.querySelectorAll('title, desc'))) {
    existing.remove()
  }

  const elements = [root, ...Array.from(root.querySelectorAll('*'))]
  if (elements.length > LEARN_MERMAID_MAX_SVG_ELEMENTS) {
    return { ok: false, code: 'svg_oversize' }
  }
  if (elements.some(el => el.namespaceURI !== SVG_NAMESPACE || !ALLOWED_SVG_TAG_SET.has(el.localName))) {
    return { ok: false, code: 'svg_unsafe_structure' }
  }

  dropRepeatedUnreferencedActorFigureIds(root, elements)

  const idMap = new Map<string, string>()
  for (const el of elements) {
    const originalId = el.getAttribute('id')
    if (originalId !== null) {
      if (!originalId || idMap.has(originalId)) {
        return { ok: false, code: 'svg_invalid_id' }
      }
      idMap.set(originalId, `${options.prefix}-${idMap.size}`)
    }
  }

  const startAnchored = new Set(
    root.querySelectorAll('.cluster-label *, .annotation-group *, .label-group *, .noteText, .noteLabel *, .loopText, .labelText'),
  )

  for (const el of elements) {
    const isClusterRect = el.localName === 'rect' && Boolean(el.closest('.cluster'))
    const isActorShape = el.classList.contains('actor')
    const isActorLine = el.classList.contains('actor-line')
    const isNoteBox = el.classList.contains('note')
    const isDashed = ['edge-pattern-dotted', 'edge-pattern-dashed', 'messageLine1', 'loopLine']
      .some(token => el.classList.contains(token))
    const isMarkerChild = Boolean(el.closest('marker'))
    const existingTextAnchor = el.getAttribute('text-anchor')

    for (const attr of Array.from(el.attributes)) {
      const name = attr.name
      if (FRAGMENT_REFERENCE_ATTRS.has(name)) {
        const match = /^url\(#([^\s()]+)\)$/.exec(attr.value)
        const targetId = match?.[1]
        if (!targetId || !idMap.has(targetId)) {
          return { ok: false, code: 'svg_invalid_reference' }
        }
        el.setAttribute(name, `url(#${idMap.get(targetId)!})`)
      }
      else if (name === 'id') {
        el.setAttribute('id', idMap.get(attr.value)!)
      }
      else if (
        name === 'class'
        || name === 'role'
        || name.startsWith('aria-')
        || name === 'fill'
        || name === 'stroke'
        || name === 'font-family'
        || name === 'font-size'
      ) {
        if ((name === 'fill' || name === 'stroke' || name === 'font-family') && UNSAFE_ATTR_VALUE_RE.test(attr.value)) {
          // Allow Mermaid's internal fragment paint references (e.g. url(#gradient)) to be replaced,
          // while rejecting external URLs or unsafe schemes in paint/font attributes.
          if (!/^url\(#[^\s()]+\)$/i.test(attr.value.trim())) {
            return { ok: false, code: 'svg_unsafe_attribute' }
          }
        }
        el.removeAttribute(name)
      }
      else if (name === 'xmlns') {
        if (attr.value !== SVG_NAMESPACE) {
          return { ok: false, code: 'svg_unsafe_structure' }
        }
      }
      else if (!SAFE_ATTR_VALUE_RE.test(attr.value) || UNSAFE_ATTR_VALUE_RE.test(attr.value)) {
        return { ok: false, code: 'svg_unsafe_attribute' }
      }
    }

    // Apply fixed Warm Focus semantic styling so light and dark themes remain native.
    if (el.localName === 'rect' || el.localName === 'circle' || el.localName === 'ellipse' || el.localName === 'polygon') {
      if (isClusterRect || isNoteBox) {
        el.setAttribute('class', 'fill-muted stroke-border')
      }
      else if (isActorShape) {
        el.setAttribute('class', 'fill-background stroke-primary')
      }
      else {
        el.setAttribute('class', 'fill-background stroke-border')
      }
      el.setAttribute('stroke-width', '1.5')
    }
    else if (el.localName === 'path' || el.localName === 'line' || el.localName === 'polyline') {
      if (isMarkerChild) {
        el.setAttribute('class', 'fill-muted-foreground stroke-muted-foreground')
      }
      else if (isActorLine) {
        el.setAttribute('fill', 'none')
        el.setAttribute('class', 'stroke-border')
        el.setAttribute('stroke-width', '1.5')
      }
      else {
        el.setAttribute('fill', 'none')
        el.setAttribute('class', 'stroke-muted-foreground')
        el.setAttribute('stroke-width', '1.5')
        if (isDashed) {
          el.setAttribute('stroke-dasharray', '4 4')
        }
      }
    }
    else if (el.localName === 'text' || el.localName === 'tspan') {
      const safeAnchor = existingTextAnchor === 'start' || existingTextAnchor === 'middle' || existingTextAnchor === 'end'
        ? existingTextAnchor
        : (startAnchored.has(el) ? 'start' : 'middle')
      el.setAttribute('text-anchor', safeAnchor)
      el.setAttribute('class', 'fill-foreground')
      el.setAttribute('font-family', 'DM Sans, sans-serif')
      el.setAttribute('font-size', '13')
    }
  }

  const viewBox = root.getAttribute('viewBox')
  if (viewBox !== null) {
    const bounds = viewBox.trim().split(/[\s,]+/).map(Number)
    if (
      bounds.length !== 4
      || bounds.some(value => !Number.isFinite(value))
      || bounds[2]! <= 0
      || bounds[3]! <= 0
    ) {
      return { ok: false, code: 'svg_invalid_viewbox' }
    }
    root.setAttribute('width', String(bounds[2]))
    root.removeAttribute('height')
  }

  const titleId = `${options.prefix}-title`
  const descId = `${options.prefix}-desc`
  const titleEl = document.createElementNS(SVG_NAMESPACE, 'title')
  titleEl.setAttribute('id', titleId)
  titleEl.textContent = accessibleTitle
  const descEl = document.createElementNS(SVG_NAMESPACE, 'desc')
  descEl.setAttribute('id', descId)
  descEl.textContent = options.description.trim()
  root.prepend(titleEl, descEl)

  root.setAttribute('class', 'mx-auto block h-auto max-w-full')
  root.setAttribute('role', 'img')
  root.setAttribute('aria-labelledby', titleId)
  root.setAttribute('aria-describedby', descId)

  // Verify every surviving class token belongs strictly to our application-owned allowlist.
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const classAttr = el.getAttribute('class')
    if (classAttr) {
      const tokens = classAttr.trim().split(/\s+/).filter(Boolean)
      if (tokens.some(token => !APP_SVG_CLASS_ALLOWLIST.has(token))) {
        return { ok: false, code: 'svg_unsafe_attribute' }
      }
    }
  }

  // Final DOMPurify pass after ID rewriting and application styling; no raw-string mutation follows.
  let finalSvg: string
  try {
    finalSvg = purifier.sanitize(root.outerHTML, { ...baseConfig, RETURN_DOM: false })
  }
  catch {
    return { ok: false, code: 'svg_sanitize_failed' }
  }

  const hasUnexpectedFinalRemoval = purifier.removed.length > 1
    || (purifier.removed.length === 1 && !isSyntheticPurifierBodyWrapper(purifier.removed[0]!))
  if (hasUnexpectedFinalRemoval || !finalSvg || !finalSvg.trim()) {
    return { ok: false, code: 'svg_sanitize_failed' }
  }
  if (utf8ByteLength(finalSvg) > LEARN_MERMAID_MAX_SVG_BYTES) {
    return { ok: false, code: 'svg_oversize' }
  }

  return {
    ok: true,
    svg: finalSvg,
    titleId,
    descId,
  }
}

export function renderLearnMermaid(input: RenderLearnMermaidInput): Promise<RenderLearnMermaidResult> {
  const isCurrent = input.isCurrent ?? (() => true)

  // Client trust-boundary validation runs before importing Mermaid or creating any staging DOM.
  const validated = validateLearnMermaid(input.source, input.description)
  if (!validated.ok) {
    const code: LearnMermaidFailureCode = (
      validated.code === 'missing_mermaid_description'
      || validated.code === 'mermaid_description_too_large'
      || (validated.code === 'raw_html_rejected' && typeof input.description === 'string' && RAW_HTML_TAG_RE.test(input.description))
    )
      ? 'invalid_mermaid_description'
      : 'invalid_mermaid_source'
    return Promise.resolve({ ok: false, code })
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve({ ok: false, code: 'ssr_unavailable' })
  }
  if (!isCurrent()) {
    return Promise.resolve({ ok: false, code: 'stale_render' })
  }

  const load = input.load ?? loadLearnMermaid

  const run = renderQueue.catch(() => {}).then(async (): Promise<RenderLearnMermaidResult> => {
    if (!isCurrent()) {
      return { ok: false, code: 'stale_render' }
    }

    let module: MermaidModule
    try {
      module = await load()
    }
    catch {
      return { ok: false, code: 'mermaid_import_failed' }
    }

    if (!isCurrent()) {
      return { ok: false, code: 'stale_render' }
    }

    const prefix = `learn-mermaid-${++renderSequence}`
    let staging: HTMLDivElement | null = null
    let rawSvg: string
    try {
      const mermaid = module?.default
      if (!mermaid || typeof mermaid.initialize !== 'function' || typeof mermaid.render !== 'function') {
        return { ok: false, code: 'mermaid_render_failed' }
      }
      const existingSecure = [
        ...(mermaid.mermaidAPI?.defaultConfig?.secure ?? []),
        ...(mermaid.mermaidAPI?.getConfig?.()?.secure ?? []),
      ]
      const secure = [...new Set([...existingSecure, ...LOCKED_SECURE_KEYS])]

      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        htmlLabels: false,
        arrowMarkerAbsolute: false,
        suppressErrorRendering: true,
        maxTextSize: LEARN_RICH_CONTENT_LIMITS.maxMermaidSourceCodeUnits,
        maxEdges: LEARN_RICH_CONTENT_LIMITS.maxMermaidEdges,
        layout: 'dagre',
        look: 'classic',
        theme: 'base',
        flowchart: {
          htmlLabels: false,
          useMaxWidth: false,
          wrappingWidth: 200,
        },
        sequence: {
          useMaxWidth: false,
          diagramMarginX: 16,
          diagramMarginY: 16,
        },
        secure,
      })

      staging = document.createElement('div')
      staging.setAttribute('aria-hidden', 'true')
      staging.dataset.learnMermaidStaging = prefix
      Object.assign(staging.style, {
        position: 'fixed',
        left: '-100000px',
        top: '0',
        visibility: 'hidden',
        pointerEvents: 'none',
      })
      document.body.append(staging)

      const rendered = await mermaid.render(prefix, validated.value.source, staging)
      // Explicitly never call rendered.bindFunctions so diagrams remain strictly passive.
      if (typeof rendered?.svg !== 'string') {
        return { ok: false, code: 'mermaid_render_failed' }
      }
      rawSvg = rendered.svg
    }
    catch {
      return { ok: false, code: 'mermaid_render_failed' }
    }
    finally {
      staging?.remove()
      // Remove any stray error containers Mermaid may attach directly to document.body.
      document.getElementById(prefix)?.remove()
      document.getElementById(`d${prefix}`)?.remove()
    }

    if (!isCurrent()) {
      return { ok: false, code: 'stale_render' }
    }

    const sanitized = sanitizeLearnMermaidSvg(rawSvg, {
      prefix,
      description: validated.value.description!,
      title: input.title,
    })
    if (!sanitized.ok) {
      return sanitized
    }

    return {
      ok: true,
      svg: sanitized.svg,
      titleId: sanitized.titleId,
      descId: sanitized.descId,
      diagramType: validated.value.diagramType,
      entityCount: validated.value.entityCount,
      edgeCount: validated.value.edgeCount,
    }
  })

  renderQueue = run.catch(() => {})
  return run
}
