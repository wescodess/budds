<script setup lang="ts">
import { computed, ref } from 'vue'
import { ChevronDown, ChevronUp } from '@lucide/vue'
import type { Id } from '~~/convex/_generated/dataModel'
import type {
  ConceptProofDetailV1,
  FreshConceptCheckResultV1,
  HowYoureLearningIndexItemV1,
} from '~~/shared/learn-v2-proof-of-learning'
import type {
  HowYoureLearningActionKind,
  HowYoureLearningActionState,
  HowYoureLearningSelectedTarget,
  OpenConceptDisputeInput,
} from '~/composables/useHowYoureLearning'
import {
  HOW_YOURE_LEARNING_BUTTON_OUTLINE,
  type HowYoureLearningSection,
} from '~/utils/learn-how-youre-learning'
import ConceptDetailPane from './ConceptDetailPane.vue'
import ConceptIndexList from './ConceptIndexList.vue'

const props = defineProps<{
  items: readonly HowYoureLearningIndexItemV1[]
  selectedTargetKey: string | null
  activeSection: HowYoureLearningSection
  indexLoading?: boolean
  detailLoading?: boolean
  modelEnabled?: boolean
  hasMore?: boolean
  detail: ConceptProofDetailV1 | null
  freshCheckState: HowYoureLearningActionState<FreshConceptCheckResultV1>
  disputeState: HowYoureLearningActionState<{ disputeEventId: Id<'learnLearnerModelEvents'> }>
  withdrawDisputeState: HowYoureLearningActionState<{ withdrawnDisputeEventId: Id<'learnLearnerModelEvents'> }>
  flagMappingState: HowYoureLearningActionState<{ mappingId: Id<'learnConceptMappings'> }>
}>()

const emit = defineEmits<{
  'select-concept': [target: HowYoureLearningSelectedTarget]
  'select-section': [section: HowYoureLearningSection]
  'request-fresh-check': []
  'open-dispute': [input: OpenConceptDisputeInput]
  'withdraw-dispute': [disputeEventId: Id<'learnLearnerModelEvents'>]
  'flag-mapping': []
  'clear-action-state': [kind: HowYoureLearningActionKind]
}>()

const mobileIndexExpanded = ref(false)

const activeMobileHeading = computed(() => {
  if (props.activeSection === 'support') return 'Support Budds noticed'
  if (props.activeSection === 'preferences') return 'Preferences & Model controls'
  const selected = props.items.find(item => item.targetKey === props.selectedTargetKey)
  return selected?.title ?? props.detail?.concept.title ?? 'Concept knowledge'
})

function handleSelectConcept(target: HowYoureLearningSelectedTarget) {
  mobileIndexExpanded.value = false
  emit('select-concept', target)
}

function handleSelectSection(section: HowYoureLearningSection) {
  mobileIndexExpanded.value = false
  emit('select-section', section)
}
</script>

<template>
  <div
    data-testid="split-notebook-shell"
    class="grid min-h-full w-full min-w-0 flex-1 grid-cols-1 overflow-x-clip bg-background text-foreground min-[860px]:grid-cols-[310px_minmax(0,1fr)]"
  >
    <div
      data-testid="split-notebook-index-column"
      class="flex min-w-0 flex-col border-b border-border bg-background min-[860px]:border-r min-[860px]:border-b-0"
    >
      <div
        data-testid="split-notebook-header"
        class="flex min-w-0 items-center justify-between gap-2 bg-background px-4 py-3 min-[860px]:block min-[860px]:px-5 min-[860px]:pt-5 min-[860px]:pb-2"
      >
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1
            data-testid="split-notebook-heading"
            class="font-dm-sans text-xl font-bold leading-[1.33] tracking-[-0.015em] text-foreground"
          >
            How you're learning
          </h1>
          <p class="truncate font-inter text-xs font-medium text-muted-foreground min-[860px]:hidden">
            {{ activeMobileHeading }}
          </p>
          <p class="hidden font-inter text-xs font-medium leading-normal text-muted-foreground min-[860px]:block">
            Select a concept to inspect proof, or open Support &amp; Preferences.
          </p>
        </div>

        <button
          type="button"
          data-testid="split-notebook-mobile-index-toggle"
          :aria-expanded="mobileIndexExpanded ? 'true' : 'false'"
          aria-controls="split-notebook-index-region"
          :class="['shrink-0 min-[860px]:hidden', HOW_YOURE_LEARNING_BUTTON_OUTLINE]"
          @click="mobileIndexExpanded = !mobileIndexExpanded"
        >
          <span>{{ mobileIndexExpanded ? 'Hide index' : 'Browse index' }}</span>
          <ChevronUp v-if="mobileIndexExpanded" class="size-4 shrink-0" aria-hidden="true" />
          <ChevronDown v-else class="size-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      <aside
        id="split-notebook-index-region"
        aria-label="Notebook index"
        :class="[
          'min-w-0 border-t border-border bg-background min-[860px]:block min-[860px]:border-t-0',
          mobileIndexExpanded ? 'block' : 'hidden min-[860px]:block',
        ]"
      >
        <ConceptIndexList
          :items="items"
          :selected-target-key="selectedTargetKey"
          :active-section="activeSection"
          :loading="indexLoading"
          :model-enabled="modelEnabled"
          :has-more="hasMore"
          @select-concept="handleSelectConcept"
          @select-section="handleSelectSection"
        />
      </aside>
    </div>

    <section
      aria-label="Concept reading desk"
      data-testid="split-notebook-desk"
      class="flex w-full min-w-0 max-w-[820px] flex-col gap-5 px-4 py-5 sm:px-8 sm:pt-7 sm:pb-14"
    >
      <template v-if="activeSection === 'knowledge'">
        <slot name="knowledge">
          <div
            v-if="detailLoading || indexLoading"
            data-testid="concept-detail-loading"
            aria-live="polite"
            class="rounded-xl border border-border bg-card p-5"
          >
            <p class="text-sm font-medium text-foreground">
              Loading concept evidence…
            </p>
          </div>

          <ConceptDetailPane
            v-else-if="detail"
            :detail="detail"
            :fresh-check-state="freshCheckState"
            :dispute-state="disputeState"
            :withdraw-dispute-state="withdrawDisputeState"
            :flag-mapping-state="flagMappingState"
            @request-fresh-check="emit('request-fresh-check')"
            @open-dispute="emit('open-dispute', $event)"
            @withdraw-dispute="emit('withdraw-dispute', $event)"
            @flag-mapping="emit('flag-mapping')"
            @clear-action-state="emit('clear-action-state', $event)"
          />

          <div
            v-else
            data-testid="concept-detail-empty"
            class="flex flex-col gap-2 rounded-xl border border-border bg-card p-5"
          >
            <h2 class="font-dm-sans text-lg font-semibold leading-[1.44] text-foreground">
              Demonstrated knowledge
            </h2>
            <p class="text-sm leading-[1.6] text-muted-foreground">
              {{ items.length === 0
                ? 'Your mastery ladder and sealed Proof of learning will appear here once you complete verified checks backed by accepted T0 sources.'
                : 'Select a concept from the index to inspect its mastery ladder, Knowledge estimate, and Proof of learning.' }}
            </p>
          </div>
        </slot>
      </template>

      <template v-else-if="activeSection === 'support'">
        <slot name="support">
          <article
            data-testid="support-observations-placeholder"
            class="flex min-w-0 flex-col gap-4"
          >
            <header class="flex flex-col gap-1 border-b border-border pb-4">
              <span class="font-inter text-xs font-medium text-muted-foreground">
                Layer 2 · Optional scaffolding only
              </span>
              <h2 class="font-dm-sans text-[22px] font-bold leading-[1.33] tracking-[-0.015em] text-foreground">
                What support Budds noticed
              </h2>
            </header>
            <p class="text-sm leading-[1.6] text-muted-foreground">
              Factual observations from recent instructional steps (up to 8 per concept in 30 days) cover pre-seal help use, recurring error patterns across verified checks, and diagnostic-only confidence calibration. Budds never infers a learning style and never uses Support observations to alter mastery.
            </p>
            <div class="rounded-xl border border-border bg-card p-4">
              <p class="text-sm font-medium text-foreground">
                Support observations panel
              </p>
              <p class="mt-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
                Detailed Support observations and reset controls stay separated from Layer 1 Demonstrated knowledge.
              </p>
            </div>
          </article>
        </slot>
      </template>

      <template v-else-if="activeSection === 'preferences'">
        <slot name="preferences">
          <article
            data-testid="preferences-controls-placeholder"
            class="flex min-w-0 flex-col gap-4"
          >
            <header class="flex flex-col gap-1 border-b border-border pb-4">
              <span class="font-inter text-xs font-medium text-muted-foreground">
                Layer 3 · Learner-controlled choices
              </span>
              <h2 class="font-dm-sans text-[22px] font-bold leading-[1.33] tracking-[-0.015em] text-foreground">
                Preferences &amp; Learner Model controls
              </h2>
            </header>
            <p class="text-sm leading-[1.6] text-muted-foreground">
              Content fit picks the default format. Knowledge and Support shape optional help. Explicit preferences break ties when content fit allows and never skip retrieval checks or alter grading.
            </p>
            <div class="rounded-xl border border-border bg-card p-4">
              <p class="text-sm font-medium text-foreground">
                Preferences &amp; Model controls panel
              </p>
              <p class="mt-1 font-inter text-xs font-medium leading-normal text-muted-foreground">
                Representation, instructional pace, example interests, and personalization pause controls stay separated from Layer 1 Demonstrated knowledge.
              </p>
            </div>
          </article>
        </slot>
      </template>
    </section>
  </div>
</template>
