<script setup lang="ts">
import { computed } from 'vue'
import type { Id } from '~~/convex/_generated/dataModel'
import SplitNotebookShell from '~/components/learn/how-youre-learning/SplitNotebookShell.vue'
import { useHowYoureLearning } from '~/composables/useHowYoureLearning'
import { HOW_YOURE_LEARNING_BUTTON_OUTLINE } from '~/utils/learn-how-youre-learning'

definePageMeta({
  navActive: 'how-youre-learning',
})

const route = useRoute()

const learningVoidId = computed<Id<'learningVoids'> | undefined>(() => {
  const raw = route.query.learningVoidId
  return typeof raw === 'string' && raw.trim().length > 0
    ? raw.trim() as Id<'learningVoids'>
    : undefined
})

const {
  enabled,
  allowed,
  checkingAccess,
  activeSection,
  selectSection,
  selectedTargetKey,
  selectConcept,
  index,
  indexDisabledByServer,
  indexLoading,
  conceptDetail,
  detailDisabledByServer,
  detailLoading,
  modelEnabled,
  freshCheckState,
  disputeState,
  withdrawDisputeState,
  flagMappingState,
  clearActionState,
  requestFreshCheck,
  openDispute,
  withdrawDispute,
  flagConceptMapping,
} = useHowYoureLearning({
  learningVoidId,
})

const unavailableByFlag = computed(
  () => !enabled.value || indexDisabledByServer.value || detailDisabledByServer.value,
)
</script>

<template>
  <div class="flex min-h-full flex-1 flex-col bg-background text-foreground">
    <section
      v-if="unavailableByFlag"
      data-testid="how-youre-learning-disabled"
      class="mx-auto flex w-full max-w-2xl flex-col gap-3 p-6"
    >
      <h1 class="font-dm-sans text-2xl font-bold leading-[1.33] text-foreground">
        How you're learning
      </h1>
      <p class="text-sm leading-[1.6] text-muted-foreground">
        This view is not available yet.
      </p>
      <div class="pt-1">
        <NuxtLink to="/app/learn" :class="HOW_YOURE_LEARNING_BUTTON_OUTLINE">
          Back to Learn
        </NuxtLink>
      </div>
    </section>

    <section
      v-else-if="checkingAccess"
      data-testid="how-youre-learning-access-pending"
      aria-live="polite"
      class="mx-auto flex w-full max-w-2xl flex-col gap-2 p-6"
    >
      <h1 class="font-dm-sans text-2xl font-bold leading-[1.33] text-foreground">
        How you're learning
      </h1>
      <p class="text-sm leading-[1.6] text-muted-foreground">
        Checking access…
      </p>
    </section>

    <section
      v-else-if="!allowed"
      data-testid="how-youre-learning-denied"
      class="mx-auto flex w-full max-w-2xl flex-col gap-3 p-6"
    >
      <h1 class="font-dm-sans text-2xl font-bold leading-[1.33] text-foreground">
        How you're learning
      </h1>
      <p class="text-sm leading-[1.6] text-muted-foreground">
        This learning experience is not available for this account.
      </p>
    </section>

    <SplitNotebookShell
      v-else
      :items="index?.items ?? []"
      :selected-target-key="selectedTargetKey"
      :active-section="activeSection"
      :index-loading="indexLoading"
      :detail-loading="detailLoading"
      :model-enabled="modelEnabled"
      :has-more="index?.hasMore ?? false"
      :detail="conceptDetail"
      :fresh-check-state="freshCheckState"
      :dispute-state="disputeState"
      :withdraw-dispute-state="withdrawDisputeState"
      :flag-mapping-state="flagMappingState"
      @select-concept="selectConcept"
      @select-section="selectSection"
      @request-fresh-check="requestFreshCheck"
      @open-dispute="openDispute"
      @withdraw-dispute="withdrawDispute"
      @flag-mapping="flagConceptMapping"
      @clear-action-state="clearActionState"
    />
  </div>
</template>
