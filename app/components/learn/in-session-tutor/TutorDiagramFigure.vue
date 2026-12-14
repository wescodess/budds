<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { validateM2TutorMermaidDiagram, type M2ProvenanceTier, type M2T2TeachingUse } from '#shared/learn-m2-tutor'
import { renderLearnMermaid, type RenderLearnMermaidInput, type RenderLearnMermaidResult } from '~/utils/render-learn-mermaid'
import {
  MC_CITE_PILL,
  MC_FOCUS_RING,
  type M2TutorPinnedSourceDto,
} from '~/utils/learn-in-session-tutor'

const props = withDefaults(defineProps<{
  source: string
  description: string
  provenanceTier: M2ProvenanceTier
  provenanceLabel?: string
  t2TeachingUse?: M2T2TeachingUse | null
  caption?: string
  pinnedSources?: readonly M2TutorPinnedSourceDto[]
  citedSourceSnapshotIds?: readonly string[]
  sourcesOpen?: boolean
  plainTextFallbackOnly?: boolean
  renderMermaid?: (input: RenderLearnMermaidInput) => Promise<RenderLearnMermaidResult>
}>(), {
  provenanceLabel: '',
  t2TeachingUse: null,
  caption: 'Grounded concept flow diagram',
  pinnedSources: () => [],
  citedSourceSnapshotIds: () => [],
  sourcesOpen: false,
  plainTextFallbackOnly: false,
  renderMermaid: undefined,
})

const emit = defineEmits<{
  'select-source': [payload: { sourceSnapshotId: string, displayNumber: number }]
}>()

const svgHostRef = ref<HTMLDivElement | null>(null)
const renderStatus = ref<'idle' | 'rendered' | 'fallback'>('idle')
const mounted = ref(false)
let renderGeneration = 0

const validation = computed(() =>
  validateM2TutorMermaidDiagram({
    source: props.source,
    description: props.description,
    provenanceTier: props.provenanceTier,
    t2TeachingUse: props.t2TeachingUse ?? undefined,
  }),
)

const resolvedCitations = computed(() => {
  const list: Array<{ displayNumber: number, sourceSnapshotId: string, sourceTitle: string }> = []
  props.pinnedSources.forEach((src, index) => {
    if (props.citedSourceSnapshotIds.includes(src.sourceSnapshotId)) {
      list.push({
        displayNumber: index + 1,
        sourceSnapshotId: src.sourceSnapshotId,
        sourceTitle: src.title,
      })
    }
  })
  return list
})

const safeDescription = computed(() => {
  if (validation.value.ok) return validation.value.description
  const trimmed = props.description.trim()
  return trimmed.length > 0
    ? trimmed
    : 'Visual diagram unavailable. Use the explanation and pinned T0 sources to review the step.'
})

// `sanitizeLearnMermaidSvg` enforces a strict 160-code-unit accessible `<title>` ceiling;
// clamp long objective captions cleanly so worst-case titles never fail diagram rendering.
const accessibleMermaidTitle = computed(() => {
  const clean = props.caption.replace(/\s+/g, ' ').trim()
  if (!clean) return 'Grounded concept flow diagram'
  return clean.length <= 120 ? clean : `${clean.slice(0, 117).trimEnd()}...`
})

function clearSvgHost() {
  const host = svgHostRef.value
  if (!host) return
  while (host.firstChild) {
    host.removeChild(host.firstChild)
  }
}

function mountVerifiedSvg(svgString: string): boolean {
  const host = svgHostRef.value
  if (!host || typeof DOMParser === 'undefined') return false
  clearSvgHost()
  try {
    const parser = new DOMParser()
    const doc = parser.parseFromString(svgString, 'image/svg+xml')
    if (doc.querySelector('parsererror')) return false
    const root = doc.documentElement
    if (!root || root.localName !== 'svg') return false
    // Ensure responsive minimum width matching approved.html for narrow viewports.
    const existingClass = root.getAttribute('class') ?? ''
    if (!existingClass.includes('min-w-[320px]')) {
      root.setAttribute('class', `${existingClass} min-w-[320px] w-full h-auto block`.trim())
    }
    const imported = document.importNode(root, true)
    host.appendChild(imported)
    return true
  }
  catch {
    clearSvgHost()
    return false
  }
}

async function renderDiagram() {
  const gen = ++renderGeneration
  clearSvgHost()

  const checked = validation.value
  if (!checked.ok || props.plainTextFallbackOnly || !mounted.value) {
    renderStatus.value = 'fallback'
    return
  }

  renderStatus.value = 'idle'
  const renderer = props.renderMermaid ?? renderLearnMermaid
  let result: RenderLearnMermaidResult
  try {
    result = await renderer({
      source: checked.source,
      description: checked.description,
      title: accessibleMermaidTitle.value,
      isCurrent: () => gen === renderGeneration,
    })
  }
  catch {
    result = { ok: false, code: 'mermaid_render_failed' }
  }

  if (gen !== renderGeneration) return

  if (!result.ok) {
    renderStatus.value = 'fallback'
    return
  }

  renderStatus.value = 'rendered'
  await nextTick()
  if (gen !== renderGeneration) return

  const ok = mountVerifiedSvg(result.svg)
  if (!ok) {
    renderStatus.value = 'fallback'
  }
}

watch(
  () => [props.source, props.description, props.provenanceTier, props.plainTextFallbackOnly] as const,
  () => {
    void renderDiagram()
  },
  { flush: 'post' },
)

onMounted(() => {
  mounted.value = true
  void renderDiagram()
})

onBeforeUnmount(() => {
  renderGeneration += 1
  clearSvgHost()
})
</script>

<template>
  <figure
    data-testid="tutor-diagram-figure"
    :data-diagram-status="renderStatus"
    class="flex min-w-0 flex-col gap-2 rounded-[10px] border border-border bg-background p-3"
  >
    <figcaption class="font-inter text-xs font-medium leading-[1.55] text-foreground [overflow-wrap:anywhere]">
      <span>{{ caption }}</span><span v-if="resolvedCitations.length > 0" class="whitespace-nowrap"><button
        v-for="citation in resolvedCitations"
        :key="citation.sourceSnapshotId"
        type="button"
        :class="MC_CITE_PILL"
        :aria-expanded="sourcesOpen"
        :aria-label="`Inspect source ${citation.displayNumber} ${citation.sourceTitle}`"
        :data-testid="`tutor-diagram-cite-${citation.displayNumber}`"
        @click="emit('select-source', { sourceSnapshotId: citation.sourceSnapshotId, displayNumber: citation.displayNumber })"
      >[{{ citation.displayNumber }}]</button></span>
    </figcaption>

    <template v-if="renderStatus === 'rendered'">
      <span class="block font-inter text-xs font-medium text-muted-foreground sm:hidden">
        Scroll sideways to read full diagram
      </span>
      <div
        tabindex="0"
        role="region"
        :aria-label="caption"
        data-testid="tutor-diagram-scroll"
        :class="`w-full overflow-x-auto rounded-lg ${MC_FOCUS_RING}`"
      >
        <div
          ref="svgHostRef"
          data-testid="tutor-diagram-svg-host"
          class="min-w-0"
        />
      </div>
    </template>

    <div
      v-else
      data-testid="tutor-diagram-fallback"
      class="rounded-lg border border-border bg-card px-3 py-2.5"
    >
      <p class="font-inter text-xs font-medium text-muted-foreground">
        {{ validation.ok ? 'Accessible text diagram' : 'Diagram held back by safety check' }}
      </p>
      <p class="mt-1 text-sm leading-[1.6] text-foreground [overflow-wrap:anywhere]">
        {{ safeDescription }}
      </p>
    </div>

    <details
      class="group"
      data-testid="tutor-diagram-details"
    >
      <summary
        :class="`inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-lg font-inter text-xs font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden ${MC_FOCUS_RING}`"
      >
        <ChevronRight class="size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        <span>Text summary of diagram</span>
      </summary>
      <p
        data-testid="tutor-diagram-summary-text"
        class="mt-1 font-inter text-xs font-medium leading-[1.5] text-muted-foreground [overflow-wrap:anywhere]"
      >
        {{ safeDescription }}
      </p>
    </details>
  </figure>
</template>
