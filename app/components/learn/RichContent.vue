<script setup lang="ts">
import {
  computed,
  createTextVNode,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type PropType,
  type VNode,
} from 'vue'
import { AlertCircle, ChevronRight } from '@lucide/vue'
import {
  LEARN_RICH_CONTENT_LIMITS,
  hasProhibitedRichTextChars,
  hasUnpairedUtf16Surrogate,
  projectLearnRichContentPlainText,
  validateLearnLink,
  validateLearnRichContent,
  type LearnMarkdownBlockNode,
  type LearnMarkdownInlineNode,
  type LearnRichContentBody,
  type ValidatedLearnRichSegment,
} from '#shared/learn-rich-content'
import {
  getLearnRichRendererMetadata,
  renderLearnMermaid,
  type LearnMermaidFailureCode,
  type LearnRichCitationClaim,
  type LearnRichCitationSelectPayload,
  type LearnRichDeliveryFailureCode,
  type LearnRichDeliveryReport,
  type LearnRichRealizedDelivery,
} from '~/utils/render-learn-mermaid'

type ResolvedCitation = {
  claimOrder: number
  displayNumber: number
  label: string
  ariaLabel: string
  kind: 'source' | 't1_attribution'
  claim: LearnRichCitationClaim
}

type SegmentDiagramState = {
  status: 'fallback' | 'rendered'
  svg: string | null
  failureCode: LearnMermaidFailureCode | null
}

type ClientValidationOutcome =
  | {
    ok: true
    segments: ValidatedLearnRichSegment[]
    plainTextSegments: Array<{ index: number, kind: 'markdown' | 'mermaid', text: string, claimOrders: number[] }>
    segmentCitations: ResolvedCitation[][]
    uniqueCitations: ResolvedCitation[]
    diagramCount: number
  }
  | {
    ok: false
    failureCode: LearnRichDeliveryFailureCode
  }

const props = withDefaults(defineProps<{
  body: LearnRichContentBody | null | undefined
  claims?: readonly LearnRichCitationClaim[]
  allowedClaimOrders?: readonly number[]
  citationLabels?: Readonly<Record<number, string>>
  surfaceId?: string | null
  contentRevision?: number | null
  teachingEpochId?: string | null
  maxCodeUnits?: number
  existingSessionDiagramCount?: number
  requireNonEmptyClaims?: boolean
  forbiddenLinkOrigins?: readonly string[]
  showSourcesRow?: boolean
  plainTextFallbackOnly?: boolean
}>(), {
  claims: () => [],
  allowedClaimOrders: undefined,
  citationLabels: undefined,
  surfaceId: null,
  contentRevision: null,
  teachingEpochId: null,
  maxCodeUnits: undefined,
  existingSessionDiagramCount: undefined,
  requireNonEmptyClaims: false,
  forbiddenLinkOrigins: () => [],
  showSourcesRow: true,
  plainTextFallbackOnly: false,
})

const emit = defineEmits<{
  'citation-select': [payload: LearnRichCitationSelectPayload]
  'delivery-change': [report: LearnRichDeliveryReport]
}>()

const RENDERER_METADATA = getLearnRichRendererMetadata()

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isSafeLabelText(value: unknown, maxCodeUnits: number): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxCodeUnits) return false
  if (hasUnpairedUtf16Surrogate(trimmed) || hasProhibitedRichTextChars(trimmed)) return false
  return true
}

function resolveDefaultAppOrigins(): string[] {
  const origins: string[] = []
  try {
    const requestUrl = useRequestURL()
    if (requestUrl?.origin) origins.push(requestUrl.origin)
  }
  catch {
    // Component may be mounted in a minimal test harness without a Nuxt request context.
  }
  try {
    const config = useRuntimeConfig()
    const siteUrl = config?.public?.siteUrl
    if (typeof siteUrl === 'string' && siteUrl.trim()) origins.push(siteUrl.trim())
  }
  catch {
    // Ignore when runtime config is unavailable.
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    origins.push(window.location.origin)
  }
  return origins
}

const defaultAppOrigins = resolveDefaultAppOrigins()

const effectiveForbiddenOrigins = computed(() => {
  const merged = new Set<string>(defaultAppOrigins)
  for (const origin of props.forbiddenLinkOrigins ?? []) {
    if (typeof origin === 'string' && origin.trim()) {
      merged.add(origin.trim())
    }
  }
  return [...merged]
})

function validateClaimsProjection(
  rawClaims: unknown,
  forbiddenOrigins: readonly string[],
): { ok: true, map: Map<number, LearnRichCitationClaim> } | { ok: false } {
  if (!Array.isArray(rawClaims) || rawClaims.length > 32) {
    return { ok: false }
  }
  const map = new Map<number, LearnRichCitationClaim>()
  for (const entry of rawClaims) {
    if (!isPlainRecord(entry)) return { ok: false }
    const order = entry.order
    if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 0 || order > LEARN_RICH_CONTENT_LIMITS.maxClaimOrderValue) {
      return { ok: false }
    }
    if (map.has(order)) return { ok: false }
    if (!isSafeLabelText(entry.claim, 1_000)) return { ok: false }
    const tier = entry.provenanceTier
    if (tier !== 'T0_accepted_evidence' && tier !== 'T1_fetched_attributed' && tier !== 'T2_illustrative_synthesis') {
      return { ok: false }
    }
    const sourceCount = entry.sourceCount
    if (typeof sourceCount !== 'number' || !Number.isSafeInteger(sourceCount) || sourceCount < 0 || sourceCount > 8) {
      return { ok: false }
    }
    let t1Attribution: LearnRichCitationClaim['t1Attribution'] = null
    if (tier === 'T0_accepted_evidence') {
      if (sourceCount < 1 || entry.t1Attribution !== null) return { ok: false }
    }
    else if (tier === 'T1_fetched_attributed') {
      if (sourceCount !== 0 || !isPlainRecord(entry.t1Attribution)) return { ok: false }
      const locator = entry.t1Attribution.canonicalLocator
      const attrLabel = entry.t1Attribution.attributionLabel
      if (typeof locator !== 'string') return { ok: false }
      const linkCheck = validateLearnLink(locator, { forbiddenOrigins })
      if (!linkCheck.ok) return { ok: false }
      if (!isSafeLabelText(attrLabel, 200)) return { ok: false }
      t1Attribution = { canonicalLocator: linkCheck.url, attributionLabel: attrLabel.trim() }
    }
    else {
      if (sourceCount !== 0 || entry.t1Attribution !== null) return { ok: false }
    }
    let normalizedLabel: string | undefined
    if (entry.label !== undefined) {
      if (!isSafeLabelText(entry.label, 200)) return { ok: false }
      normalizedLabel = entry.label.trim()
    }
    map.set(order, {
      order,
      claim: entry.claim.trim(),
      provenanceTier: tier,
      sourceCount,
      t1Attribution,
      ...(normalizedLabel ? { label: normalizedLabel } : {}),
    })
  }
  return { ok: true, map }
}

const validation = computed<ClientValidationOutcome>(() => {
  const forbiddenOrigins = effectiveForbiddenOrigins.value
  const claimsChecked = validateClaimsProjection(props.claims, forbiddenOrigins)
  if (!claimsChecked.ok) {
    return { ok: false, failureCode: 'invalid_claim_projection' }
  }

  if (props.allowedClaimOrders !== undefined) {
    if (
      !Array.isArray(props.allowedClaimOrders)
      || props.allowedClaimOrders.some(
        order => typeof order !== 'number' || !Number.isSafeInteger(order) || order < 0 || order > LEARN_RICH_CONTENT_LIMITS.maxClaimOrderValue,
      )
    ) {
      return { ok: false, failureCode: 'invalid_claim_orders' }
    }
  }

  if (props.citationLabels !== undefined && !isPlainRecord(props.citationLabels)) {
    return { ok: false, failureCode: 'invalid_claim_projection' }
  }

  const richResult = validateLearnRichContent(props.body, {
    maxCodeUnits: props.maxCodeUnits,
    allowedClaimOrders: props.allowedClaimOrders,
    requireNonEmptyClaims: props.requireNonEmptyClaims,
    forbiddenOrigins,
    existingSessionDiagramCount: props.existingSessionDiagramCount,
  })
  if (!richResult.ok) {
    return { ok: false, failureCode: richResult.code }
  }

  const plainProjected = projectLearnRichContentPlainText(richResult.value, {
    maxCodeUnits: props.maxCodeUnits,
    allowedClaimOrders: props.allowedClaimOrders,
    requireNonEmptyClaims: props.requireNonEmptyClaims,
    forbiddenOrigins,
    existingSessionDiagramCount: props.existingSessionDiagramCount,
  })
  if (!plainProjected.ok) {
    return { ok: false, failureCode: plainProjected.code }
  }

  // Resolve ONLY claims actually referenced by this surface's validated segments.
  // Unreferenced claims (e.g. from withheld guides) are never projected.
  // Unknown references fail closed instead of silently dropping or inventing evidence.
  const citationByOrder = new Map<number, ResolvedCitation>()
  const uniqueCitations: ResolvedCitation[] = []
  let nextDisplayNumber = 1

  for (const segment of richResult.validatedSegments) {
    for (const claimOrder of segment.claimOrders) {
      const claim = claimsChecked.map.get(claimOrder)
      if (!claim) {
        return { ok: false, failureCode: 'unresolved_claim_reference' }
      }
      if (citationByOrder.has(claimOrder)) continue
      // T2 illustrative synthesis carries no accepted source or fetched attribution row.
      if (claim.provenanceTier === 'T2_illustrative_synthesis') continue

      const overrideLabel = isPlainRecord(props.citationLabels) && Object.hasOwn(props.citationLabels, claimOrder)
        ? props.citationLabels[claimOrder]
        : undefined
      if (overrideLabel !== undefined && !isSafeLabelText(overrideLabel, 200)) {
        return { ok: false, failureCode: 'invalid_claim_projection' }
      }

      const displayNumber = nextDisplayNumber++
      const label = overrideLabel?.trim()
        ?? claim.label
        ?? (claim.provenanceTier === 'T1_fetched_attributed' ? claim.t1Attribution!.attributionLabel : claim.claim)
      const kind = claim.provenanceTier === 'T1_fetched_attributed' ? 't1_attribution' : 'source'
      const ariaLabel = kind === 't1_attribution'
        ? `Reference ${displayNumber} (fetched, not source-checked): ${label}`
        : `Source ${displayNumber}: ${label}`

      const resolved: ResolvedCitation = {
        claimOrder,
        displayNumber,
        label,
        ariaLabel,
        kind,
        claim,
      }
      citationByOrder.set(claimOrder, resolved)
      uniqueCitations.push(resolved)
    }
  }

  const segmentCitations = richResult.validatedSegments.map(segment =>
    segment.claimOrders
      .map(order => citationByOrder.get(order))
      .filter((entry): entry is ResolvedCitation => Boolean(entry)),
  )

  return {
    ok: true,
    segments: richResult.validatedSegments,
    plainTextSegments: plainProjected.value.segments,
    segmentCitations,
    uniqueCitations,
    diagramCount: richResult.stats.diagramCount,
  }
})

const diagramStates = shallowRef<Record<number, SegmentDiagramState>>({})
const mounted = ref(false)
let renderGeneration = 0

function resetDiagramStates(segments: readonly ValidatedLearnRichSegment[]) {
  const next: Record<number, SegmentDiagramState> = {}
  segments.forEach((segment, index) => {
    if (segment.kind === 'mermaid') {
      next[index] = { status: 'fallback', svg: null, failureCode: null }
    }
  })
  diagramStates.value = next
}

async function renderDiagramsForGeneration(
  generation: number,
  segments: readonly ValidatedLearnRichSegment[],
) {
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!
    if (segment.kind !== 'mermaid') continue
    if (generation !== renderGeneration) return

    let result: Awaited<ReturnType<typeof renderLearnMermaid>>
    try {
      result = await renderLearnMermaid({
        source: segment.source,
        description: segment.description,
        isCurrent: () => generation === renderGeneration,
      })
    }
    catch {
      result = { ok: false, code: 'mermaid_render_failed' }
    }

    if (generation !== renderGeneration) return

    if (result.ok) {
      diagramStates.value = {
        ...diagramStates.value,
        [index]: {
          status: 'rendered',
          svg: result.svg,
          failureCode: null,
        },
      }
    }
    else if (result.code !== 'stale_render') {
      diagramStates.value = {
        ...diagramStates.value,
        [index]: {
          status: 'fallback',
          svg: null,
          failureCode: result.code,
        },
      }
    }
  }
}

function scheduleDiagramRender() {
  const current = ++renderGeneration
  const outcome = validation.value
  if (!outcome.ok) {
    diagramStates.value = {}
    return
  }
  resetDiagramStates(outcome.segments)
  if (!mounted.value || props.plainTextFallbackOnly || outcome.diagramCount === 0) {
    return
  }
  void renderDiagramsForGeneration(current, outcome.segments)
}

const diagramRenderKey = computed(() => {
  const outcome = validation.value
  const mermaidSegments = outcome.ok
    ? outcome.segments.flatMap((segment, index) =>
        segment.kind === 'mermaid' ? [[index, segment.source, segment.description]] : [],
      )
    : null
  return JSON.stringify([
    outcome.ok,
    mermaidSegments,
    props.surfaceId ?? null,
    props.contentRevision ?? null,
    props.plainTextFallbackOnly,
  ])
})

watch(
  diagramRenderKey,
  () => { scheduleDiagramRender() },
  { immediate: true, flush: 'sync' },
)

onMounted(() => {
  mounted.value = true
  scheduleDiagramRender()
})

onBeforeUnmount(() => {
  renderGeneration++
})

const deliveryReport = computed<LearnRichDeliveryReport>(() => {
  const outcome = validation.value
  const base = {
    surfaceId: props.surfaceId ?? null,
    contentRevision: props.contentRevision ?? null,
    richContentVersion: RENDERER_METADATA.richContentVersion,
    renderingContract: RENDERER_METADATA.renderingContract,
    rendererVersion: RENDERER_METADATA.rendererVersion,
    mermaidPolicyVersion: RENDERER_METADATA.mermaidPolicyVersion,
    libraryVersions: RENDERER_METADATA.libraryVersions,
    teachingEpochId: props.teachingEpochId ?? null,
  }

  if (!outcome.ok) {
    return {
      ...base,
      realizedDelivery: 'unavailable',
      diagramCount: 0,
      renderedDiagramCount: 0,
      fallbackDiagramCount: 0,
      failureCodes: [outcome.failureCode],
    }
  }

  if (props.plainTextFallbackOnly) {
    return {
      ...base,
      realizedDelivery: 'text_fallback',
      diagramCount: outcome.diagramCount,
      renderedDiagramCount: 0,
      fallbackDiagramCount: outcome.diagramCount,
      failureCodes: [],
    }
  }

  let renderedDiagramCount = 0
  let fallbackDiagramCount = 0
  const failureCodes: LearnRichDeliveryFailureCode[] = []

  outcome.segments.forEach((segment, index) => {
    if (segment.kind !== 'mermaid') return
    const state = diagramStates.value[index]
    if (state?.status === 'rendered' && state.svg) {
      renderedDiagramCount++
    }
    else {
      fallbackDiagramCount++
      if (state?.failureCode) {
        failureCodes.push(state.failureCode)
      }
    }
  })

  const realizedDelivery: LearnRichRealizedDelivery = outcome.diagramCount === 0
    ? 'rich'
    : fallbackDiagramCount === 0
      ? 'rich'
      : 'rich_with_diagram_text_fallback'

  return {
    ...base,
    realizedDelivery,
    diagramCount: outcome.diagramCount,
    renderedDiagramCount,
    fallbackDiagramCount,
    failureCodes,
  }
})

let lastEmittedReportKey = ''
watch(
  deliveryReport,
  (report) => {
    const key = JSON.stringify(report)
    if (key === lastEmittedReportKey) return
    lastEmittedReportKey = key
    emit('delivery-change', report)
  },
  { immediate: true },
)

function selectCitation(event: MouseEvent, citation: ResolvedCitation, segmentIndex: number | null) {
  emit('citation-select', {
    surfaceId: props.surfaceId ?? null,
    segmentIndex,
    claimOrder: citation.claimOrder,
    displayNumber: citation.displayNumber,
    claim: citation.claim,
    trigger: event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null,
  })
}

function createCitationPillVNode(citation: ResolvedCitation, segmentIndex: number): VNode {
  return h(
    'button',
    {
      'key': `cite-${segmentIndex}-${citation.claimOrder}`,
      'type': 'button',
      'aria-label': citation.ariaLabel,
      'data-claim-order': String(citation.claimOrder),
      'data-testid': `learn-rich-citation-pill-${segmentIndex}-${citation.claimOrder}`,
      'class': 'mx-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1.5 align-middle font-inter text-xs font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
      'onClick': (event: MouseEvent) => selectCitation(event, citation, segmentIndex),
    },
    [createTextVNode(String(citation.displayNumber))],
  )
}

function alignClass(alignment: 'left' | 'center' | 'right' | null | undefined): string {
  if (alignment === 'center') return 'text-center'
  if (alignment === 'right') return 'text-right'
  return 'text-left'
}

const HEADING_CLASSES: Record<3 | 4 | 5 | 6, string> = {
  3: 'font-dm-sans text-lg font-semibold text-foreground',
  4: 'font-dm-sans text-base font-semibold text-foreground',
  5: 'font-dm-sans text-sm font-semibold text-foreground',
  6: 'font-inter text-xs font-medium text-foreground',
}

// Fixed, closed AST renderer: maps ONLY validated LearnMarkdownBlockNode / LearnMarkdownInlineNode
// fields to native elements and Vue text nodes. Never invokes @nuxtjs/mdc or raw HTML sinks.
const LearnMarkdownAstView = defineComponent({
  name: 'LearnMarkdownAstView',
  props: {
    blocks: {
      type: Array as PropType<readonly LearnMarkdownBlockNode[]>,
      required: true,
    },
    citations: {
      type: Array as PropType<readonly ResolvedCitation[]>,
      required: true,
    },
    segmentIndex: {
      type: Number,
      required: true,
    },
    forbiddenOrigins: {
      type: Array as PropType<readonly string[]>,
      required: true,
    },
  },
  setup(astProps) {
    const renderInline = (nodes: readonly LearnMarkdownInlineNode[]): VNode[] => {
      const out: VNode[] = []
      for (const node of nodes) {
        switch (node.type) {
          case 'text':
            out.push(createTextVNode(node.value))
            break
          case 'break':
            out.push(h('br'))
            break
          case 'emphasis':
            out.push(h('em', {}, renderInline(node.children)))
            break
          case 'strong':
            out.push(h('strong', { class: 'font-semibold' }, renderInline(node.children)))
            break
          case 'inlineCode':
            out.push(
              h(
                'code',
                { class: 'rounded bg-muted px-1.5 py-0.5 font-mono text-[13px] text-foreground' },
                [createTextVNode(node.value)],
              ),
            )
            break
          case 'link': {
            const safeLink = validateLearnLink(node.url, { forbiddenOrigins: astProps.forbiddenOrigins })
            if (!safeLink.ok) {
              out.push(...renderInline(node.children))
            }
            else {
              out.push(
                h(
                  'a',
                  {
                    href: safeLink.url,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    class: 'py-1 underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                  },
                  renderInline(node.children),
                ),
              )
            }
            break
          }
          default: {
            const unreachable: never = node
            throw new Error(`Unsupported inline node: ${String(unreachable)}`)
          }
        }
      }
      return out
    }

    const renderBlocks = (blocks: readonly LearnMarkdownBlockNode[], attachInlinePillsToFinalParagraph: boolean): VNode[] => {
      return blocks.map((block, blockIndex) => {
        const isLastBlock = blockIndex === blocks.length - 1
        switch (block.type) {
          case 'paragraph': {
            const inlineChildren = renderInline(block.children)
            if (attachInlinePillsToFinalParagraph && isLastBlock && astProps.citations.length > 0) {
              inlineChildren.push(
                h(
                  'span',
                  { class: 'ml-0.5 inline-flex flex-wrap items-center gap-0.5 whitespace-nowrap align-middle' },
                  astProps.citations.map(citation => createCitationPillVNode(citation, astProps.segmentIndex)),
                ),
              )
            }
            return h('p', { key: `p-${blockIndex}`, class: 'text-[15px] leading-7 text-foreground' }, inlineChildren)
          }
          case 'heading':
            return h(
              `h${block.depth}`,
              { key: `h-${blockIndex}`, class: HEADING_CLASSES[block.depth] },
              renderInline(block.children),
            )
          case 'code':
            return h(
              'pre',
              {
                key: `code-${blockIndex}`,
                tabindex: 0,
                class: 'overflow-x-auto rounded-lg border border-border bg-muted p-4 font-mono text-[13px] leading-6 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              },
              [h('code', { 'data-language': block.language }, [createTextVNode(block.value)])],
            )
          case 'thematicBreak':
            return h('hr', { key: `hr-${blockIndex}`, class: 'border-border' })
          case 'blockquote':
            return h(
              'blockquote',
              {
                key: `bq-${blockIndex}`,
                class: 'space-y-2 border-l-2 border-border pl-4 text-[15px] leading-7 text-foreground',
              },
              renderBlocks(block.children, false),
            )
          case 'list': {
            const listTag = block.ordered ? 'ol' : 'ul'
            const listClass = block.ordered
              ? 'list-decimal space-y-3 pl-5 text-[15px] leading-7 text-foreground marker:font-medium marker:text-muted-foreground'
              : 'list-disc space-y-1.5 pl-5 text-[15px] leading-7 text-foreground marker:text-muted-foreground'
            const listAttrs: Record<string, unknown> = {
              key: `list-${blockIndex}`,
              class: listClass,
            }
            if (block.ordered && block.start !== undefined && block.start !== 1) {
              listAttrs.start = block.start
            }
            return h(
              listTag,
              listAttrs,
              block.children.map((item, itemIndex) => {
                // Tight single-paragraph items render inline directly inside <li> to match approved.html.
                if (item.children.length === 1 && item.children[0]?.type === 'paragraph') {
                  return h('li', { key: `li-${itemIndex}` }, renderInline(item.children[0].children))
                }
                return h('li', { key: `li-${itemIndex}`, class: 'space-y-2' }, renderBlocks(item.children, false))
              }),
            )
          }
          case 'table':
            return h(
              'div',
              {
                key: `table-${blockIndex}`,
                tabindex: 0,
                role: 'region',
                'aria-label': 'Scrollable table',
                class: 'overflow-x-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              },
              [
                h('table', { class: 'w-full border-collapse text-left text-sm leading-6 text-foreground' }, [
                  h('thead', {}, [
                    h(
                      'tr',
                      { class: 'border-b border-border' },
                      block.headers.map((cell, colIndex) =>
                        h(
                          'th',
                          {
                            key: `th-${colIndex}`,
                            scope: 'col',
                            class: `px-3 py-2 font-medium text-foreground ${alignClass(block.align[colIndex])}`,
                          },
                          renderInline(cell.children),
                        ),
                      ),
                    ),
                  ]),
                  h(
                    'tbody',
                    {},
                    block.rows.map((row, rowIndex) =>
                      h(
                        'tr',
                        { key: `tr-${rowIndex}`, class: 'border-b border-border last:border-b-0' },
                        row.map((cell, colIndex) =>
                          h(
                            'td',
                            {
                              key: `td-${rowIndex}-${colIndex}`,
                              class: `px-3 py-2 text-foreground ${alignClass(block.align[colIndex])}`,
                            },
                            renderInline(cell.children),
                          ),
                        ),
                      ),
                    ),
                  ),
                ]),
              ],
            )
          default: {
            const unreachable: never = block
            throw new Error(`Unsupported block node: ${String(unreachable)}`)
          }
        }
      })
    }

    return () => {
      const lastBlock = astProps.blocks.at(-1)
      const attachInline = lastBlock?.type === 'paragraph'
      const children = renderBlocks(astProps.blocks, attachInline)
      if (!attachInline && astProps.citations.length > 0) {
        children.push(
          h(
            'div',
            {
              'key': 'segment-citations',
              'class': 'mt-2 flex flex-wrap items-center gap-1',
              'data-testid': `learn-rich-segment-citations-${astProps.segmentIndex}`,
            },
            astProps.citations.map(citation => createCitationPillVNode(citation, astProps.segmentIndex)),
          ),
        )
      }
      return h('div', { class: 'space-y-3' }, children)
    }
  },
})

const sourcesRowHeading = computed(() => {
  if (!validation.value.ok) return 'Sources'
  const citations = validation.value.uniqueCitations
  const allT1 = citations.length > 0 && citations.every(entry => entry.kind === 't1_attribution')
  if (allT1) return citations.length === 1 ? 'Reference' : 'References'
  return citations.length === 1 ? 'Source' : 'Sources'
})

defineExpose({
  deliveryReport,
})
</script>

<template>
  <div
    class="min-w-0 break-words"
    data-testid="learn-rich-content"
    :data-surface-id="surfaceId ?? undefined"
    :data-rich-delivery="deliveryReport.realizedDelivery"
  >
    <div
      v-if="!validation.ok"
      role="status"
      data-testid="learn-rich-unavailable"
      :data-failure-code="validation.failureCode"
      class="py-1"
    >
      <p class="flex items-start gap-2 text-sm font-medium leading-6 text-foreground">
        <AlertCircle class="mt-1 h-4 w-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
        <span>This content isn’t available right now.</span>
      </p>
      <p class="mt-1 pl-6 text-sm leading-6 text-muted-foreground">
        Nothing was lost. Try reloading this section, or check back later.
      </p>
    </div>

    <template v-else-if="plainTextFallbackOnly">
      <div class="space-y-3" data-testid="learn-rich-plain-fallback">
        <div
          v-for="segment in validation.plainTextSegments"
          :key="segment.index"
          :data-learn-rich-segment="segment.index"
          :data-segment-kind="segment.kind"
          data-delivery-mode="text_fallback"
        >
          <p class="whitespace-pre-wrap text-[15px] leading-7 text-foreground">
            {{ segment.text }}
            <span
              v-if="validation.segmentCitations[segment.index]?.length"
              class="ml-0.5 inline-flex flex-wrap items-center gap-0.5 whitespace-nowrap align-middle"
            >
              <button
                v-for="citation in validation.segmentCitations[segment.index]"
                :key="citation.claimOrder"
                type="button"
                :aria-label="citation.ariaLabel"
                :data-claim-order="citation.claimOrder"
                :data-testid="`learn-rich-citation-pill-${segment.index}-${citation.claimOrder}`"
                class="mx-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1.5 align-middle font-inter text-xs font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                @click="selectCitation($event, citation, segment.index)"
              >{{ citation.displayNumber }}</button>
            </span>
          </p>
        </div>
      </div>
    </template>

    <template v-else>
      <div class="space-y-4">
        <template v-for="(segment, index) in validation.segments" :key="index">
          <div
            v-if="segment.kind === 'markdown'"
            :data-learn-rich-segment="index"
            data-segment-kind="markdown"
            data-delivery-mode="rich"
          >
            <LearnMarkdownAstView
              :blocks="segment.ast.children"
              :citations="validation.segmentCitations[index] ?? []"
              :segment-index="index"
              :forbidden-origins="effectiveForbiddenOrigins"
            />
          </div>

          <figure
            v-else
            :data-learn-rich-segment="index"
            data-segment-kind="mermaid"
            :data-delivery-mode="diagramStates[index]?.status === 'rendered' && diagramStates[index]?.svg ? 'rich_svg' : 'text_fallback'"
            class="my-5"
          >
            <template v-if="diagramStates[index]?.status === 'rendered' && diagramStates[index]?.svg">
              <div class="overflow-x-auto border-y border-border py-5">
                <!-- eslint-disable vue/no-v-html -- Populated exclusively by sanitizeLearnMermaidSvg through DOMPurify 3.5.0 strict SVG allowlist. -->
                <div
                  data-testid="learn-rich-mermaid-svg"
                  class="flex justify-center [&_svg]:h-auto [&_svg]:max-w-full"
                  v-html="diagramStates[index]!.svg"
                />
                <!-- eslint-enable vue/no-v-html -->
              </div>
              <details class="group mt-2" data-testid="learn-rich-mermaid-text-toggle">
                <summary class="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-lg text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background [&::-webkit-details-marker]:hidden">
                  <ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground group-open:rotate-90" aria-hidden="true" />
                  <span>Text version of this diagram</span>
                </summary>
                <p class="mt-1 text-sm leading-6 text-muted-foreground">{{ segment.description }}</p>
              </details>
            </template>

            <div
              v-else
              data-testid="learn-rich-mermaid-fallback"
              class="border-y border-border py-4"
            >
              <p class="font-inter text-xs font-medium text-muted-foreground">Text version of this diagram</p>
              <p class="mt-1.5 text-[15px] leading-7 text-foreground">{{ segment.description }}</p>
            </div>

            <div
              v-if="validation.segmentCitations[index]?.length"
              :data-testid="`learn-rich-segment-citations-${index}`"
              class="mt-2 flex flex-wrap items-center gap-1"
            >
              <button
                v-for="citation in validation.segmentCitations[index]"
                :key="citation.claimOrder"
                type="button"
                :aria-label="citation.ariaLabel"
                :data-claim-order="citation.claimOrder"
                :data-testid="`learn-rich-citation-pill-${index}-${citation.claimOrder}`"
                class="mx-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-sm bg-primary px-1.5 align-middle font-inter text-xs font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                @click="selectCitation($event, citation, index)"
              >{{ citation.displayNumber }}</button>
            </div>
          </figure>
        </template>
      </div>
    </template>

    <div
      v-if="validation.ok && showSourcesRow && validation.uniqueCitations.length > 0"
      data-testid="learn-rich-sources"
      class="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3"
    >
      <p class="font-inter text-xs font-medium text-muted-foreground">
        {{ sourcesRowHeading }}
      </p>
      <button
        v-for="citation in validation.uniqueCitations"
        :key="citation.claimOrder"
        type="button"
        :data-claim-order="citation.claimOrder"
        :data-testid="`learn-rich-source-${citation.claimOrder}`"
        class="inline-flex min-h-11 items-center gap-2 rounded-lg text-left text-sm text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        @click="selectCitation($event, citation, null)"
      >
        <span class="sr-only">{{ citation.kind === 't1_attribution' ? 'Reference ' : 'Source ' }}</span>
        <span class="inline-flex h-6 min-w-6 shrink-0 items-center justify-center rounded-sm bg-primary px-1.5 font-inter text-xs font-medium text-primary-foreground">
          {{ citation.displayNumber }}
        </span>
        <span class="sr-only">: </span>
        <span class="min-w-0 break-words">{{ citation.label }}</span>
        <span v-if="citation.kind === 't1_attribution'" class="sr-only"> (fetched, not source-checked)</span>
      </button>
    </div>
  </div>
</template>
