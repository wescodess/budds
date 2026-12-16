<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED,
  MultimodalStudioQuietVoidFolioEntry,
} from '~/lib/learn-m4-multimodal-entry'
import {
  LEARN_M4_MICROLAB_ENTRY_ENABLED,
  MicroLabQuietVoidSheetEntry,
} from '~/lib/learn-m4-microlab-entry'
import {
  LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED,
  CodeSandboxQuietVoidSheetEntry,
} from '~/lib/learn-m4-code-sandbox-entry'
import {
  createLearnM4VoidHostBridge,
  type LearnM4VoidSurfaceId,
  type VoidHostSourceLike,
} from '~/lib/learn-m4-void-host-bridge'

const props = defineProps<{
  learningVoidId: string
  blueprintRevisionId: string | null
  allowed: boolean
  checkingAccess: boolean
  readBlocked: boolean
  sources: readonly VoidHostSourceLike[]
  subjectTitle: string
}>()

const emit = defineEmits<{
  'surface-active': [active: boolean]
}>()

const route = useRoute()
const router = useRouter()

const hasAnyM4Entry = (
  LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED
  || LEARN_M4_MICROLAB_ENTRY_ENABLED
  || LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED
)

const m4VoidBridge = hasAnyM4Entry
  ? createLearnM4VoidHostBridge({
      learningVoidId: () => props.learningVoidId,
      blueprintRevisionId: () => props.blueprintRevisionId,
      allowed: () => props.allowed,
      checkingAccess: () => props.checkingAccess,
      readBlocked: () => props.readBlocked,
      sources: () => props.sources,
      subjectTitle: () => props.subjectTitle,
      initialSurface: computed(() => (typeof route.query.m4 === 'string' ? route.query.m4 : null)),
    })
  : null

const hasActiveSurface = computed(() => Boolean(m4VoidBridge && !props.readBlocked && m4VoidBridge.activeSurface.value))

watch(
  hasActiveSurface,
  (active) => {
    emit('surface-active', active)
  },
  { immediate: true, flush: 'sync' },
)

onBeforeUnmount(() => {
  emit('surface-active', false)
})

const m4FocusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const m4StudioLauncherRef = ref<HTMLButtonElement | null>(null)
const m4MicroLabLauncherRef = ref<HTMLButtonElement | null>(null)
const m4CodeSandboxLauncherRef = ref<HTMLButtonElement | null>(null)
let lastOpenedM4Surface: LearnM4VoidSurfaceId | null = null
let m4CloseFocusGeneration = 0

function openM4VoidSurface(surface: LearnM4VoidSurfaceId): void {
  if (!m4VoidBridge || props.checkingAccess || !props.allowed || props.readBlocked) return
  if (surface === 'studio' && !m4VoidBridge.studioCheckingAccess.value && !m4VoidBridge.studioEnabled.value) return
  lastOpenedM4Surface = surface
  m4VoidBridge.openSurface(surface)
}

async function closeM4VoidSurface(): Promise<void> {
  if (!m4VoidBridge) return
  const targetSurface = m4VoidBridge.activeSurface.value ?? lastOpenedM4Surface
  m4VoidBridge.closeSurface()
  if (route.query.m4 !== undefined) {
    const nextQuery = { ...route.query }
    delete nextQuery.m4
    void Promise.resolve(router.replace({ query: nextQuery })).catch(() => {})
  }
  const captured = ++m4CloseFocusGeneration
  await nextTick()
  if (captured !== m4CloseFocusGeneration) return
  if (targetSurface === 'studio') m4StudioLauncherRef.value?.focus()
  else if (targetSurface === 'microlab') m4MicroLabLauncherRef.value?.focus()
  else if (targetSurface === 'code_sandbox') m4CodeSandboxLauncherRef.value?.focus()
}
</script>

<template>
  <template v-if="hasAnyM4Entry && m4VoidBridge && !readBlocked && m4VoidBridge.activeSurface.value">
    <div
      v-if="LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'studio'"
      data-testid="learn-v2-void-m4-studio-host"
    >
      <section
        v-if="m4VoidBridge.studioModuleLoading.value || !m4VoidBridge.studioController.value"
        role="status"
        aria-live="polite"
        data-testid="learn-v2-void-m4-studio-loading"
        class="rounded-xl border border-border bg-card p-5 text-sm text-foreground"
      >
        Checking Multimodal Studio access…
      </section>
      <component
        :is="MultimodalStudioQuietVoidFolioEntry"
        v-else-if="MultimodalStudioQuietVoidFolioEntry"
        :enabled="m4VoidBridge.studioEnabled.value"
        :checking-access="m4VoidBridge.studioCheckingAccess.value"
        :show-back-action="true"
        :studio-controller="m4VoidBridge.studioController.value"
        @back-to-session="closeM4VoidSurface"
      />
    </div>

    <div
      v-else-if="LEARN_M4_MICROLAB_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'microlab'"
      data-testid="learn-v2-void-m4-microlab-host"
      class="space-y-4"
    >
      <div
        v-if="m4VoidBridge.microLabOptions.value.length > 1"
        class="flex flex-wrap items-center gap-2"
        data-testid="learn-v2-void-m4-microlab-selector"
      >
        <button
          v-for="lab in m4VoidBridge.microLabOptions.value"
          :key="lab.id"
          type="button"
          :data-testid="`learn-v2-void-m4-microlab-option-${lab.id}`"
          :aria-pressed="(m4VoidBridge.selectedMicroLabId.value ?? m4VoidBridge.microLabOptions.value[0]?.id) === lab.id"
          :disabled="checkingAccess"
          :class="`inline-flex min-h-11 items-center rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
            (m4VoidBridge.selectedMicroLabId.value ?? m4VoidBridge.microLabOptions.value[0]?.id) === lab.id
              ? 'border-primary bg-card text-foreground'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          } ${m4FocusRingClass}`"
          @click="m4VoidBridge.selectMicroLab(lab.id)"
        >
          {{ lab.title }}
        </button>
      </div>
      <component
        :is="MicroLabQuietVoidSheetEntry"
        v-if="MicroLabQuietVoidSheetEntry"
        :enabled="allowed && !readBlocked"
        :checking-access="checkingAccess || m4VoidBridge.microLabLoading.value"
        :show-back-action="true"
        :template="m4VoidBridge.activeMicroLabTemplate.value"
        :withdrawn-canonical-urls="m4VoidBridge.withdrawnCanonicalUrls.value"
        :subject-title="subjectTitle"
        @back-to-session="closeM4VoidSurface"
      />
    </div>

    <div
      v-else-if="LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED && m4VoidBridge.activeSurface.value === 'code_sandbox'"
      data-testid="learn-v2-void-m4-code-sandbox-host"
      class="space-y-4"
    >
      <div
        v-if="m4VoidBridge.codeSandboxOptions.value.length > 1"
        class="flex flex-wrap items-center gap-2"
        data-testid="learn-v2-void-m4-code-sandbox-selector"
      >
        <button
          v-for="lab in m4VoidBridge.codeSandboxOptions.value"
          :key="lab.id"
          type="button"
          :data-testid="`learn-v2-void-m4-code-sandbox-option-${lab.id}`"
          :aria-pressed="(m4VoidBridge.selectedCodeSandboxId.value ?? m4VoidBridge.codeSandboxOptions.value[0]?.id) === lab.id"
          :disabled="checkingAccess"
          :class="`inline-flex min-h-11 items-center rounded-xl border px-3 py-2 text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 ${
            (m4VoidBridge.selectedCodeSandboxId.value ?? m4VoidBridge.codeSandboxOptions.value[0]?.id) === lab.id
              ? 'border-primary bg-card text-foreground'
              : 'border-border bg-background text-muted-foreground hover:text-foreground'
          } ${m4FocusRingClass}`"
          @click="m4VoidBridge.selectCodeSandbox(lab.id)"
        >
          {{ lab.title }}
        </button>
      </div>
      <component
        :is="CodeSandboxQuietVoidSheetEntry"
        v-if="CodeSandboxQuietVoidSheetEntry"
        :enabled="allowed && !readBlocked"
        :checking-access="checkingAccess || m4VoidBridge.codeSandboxLoading.value"
        :show-back-action="true"
        :template="m4VoidBridge.activeCodeSandboxTemplate.value"
        :withdrawn-canonical-urls="m4VoidBridge.withdrawnCanonicalUrls.value"
        :subject-title="subjectTitle"
        @back-to-session="closeM4VoidSurface"
      />
    </div>
  </template>

  <UiCard
    v-else-if="hasAnyM4Entry && m4VoidBridge && !readBlocked"
    data-testid="learn-v2-m4-void-shelf"
    class="gap-3 p-5 shadow-none"
  >
    <div>
      <h2 class="font-dm-sans text-lg font-semibold text-foreground">
        Study studio &amp; interactive labs
      </h2>
      <p class="mt-1 text-sm text-muted-foreground">
        Ungraded exploration surfaces for this subject. They do not alter mastery grades.
      </p>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <button
        v-if="LEARN_M4_MULTIMODAL_STUDIO_ENTRY_ENABLED && MultimodalStudioQuietVoidFolioEntry"
        ref="m4StudioLauncherRef"
        type="button"
        data-testid="learn-v2-open-multimodal-studio"
        :disabled="checkingAccess || m4VoidBridge.studioCheckingAccess.value || !m4VoidBridge.studioEnabled.value"
        :aria-disabled="checkingAccess || m4VoidBridge.studioCheckingAccess.value || !m4VoidBridge.studioEnabled.value ? 'true' : undefined"
        :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
        @click="openM4VoidSurface('studio')"
      >
        Multimodal Studio
      </button>
      <button
        v-if="LEARN_M4_MICROLAB_ENTRY_ENABLED && MicroLabQuietVoidSheetEntry"
        ref="m4MicroLabLauncherRef"
        type="button"
        data-testid="learn-v2-open-microlab"
        :disabled="checkingAccess"
        :aria-disabled="checkingAccess ? 'true' : undefined"
        :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
        @click="openM4VoidSurface('microlab')"
      >
        Interactive Micro-Lab
      </button>
      <button
        v-if="LEARN_M4_CODE_SANDBOX_ENTRY_ENABLED && CodeSandboxQuietVoidSheetEntry"
        ref="m4CodeSandboxLauncherRef"
        type="button"
        data-testid="learn-v2-open-code-sandbox"
        :disabled="checkingAccess"
        :aria-disabled="checkingAccess ? 'true' : undefined"
        :class="`inline-flex min-h-11 items-center justify-center rounded-xl border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:border-primary hover:bg-secondary disabled:pointer-events-none disabled:opacity-50 ${m4FocusRingClass}`"
        @click="openM4VoidSurface('code_sandbox')"
      >
        Code Sandbox
      </button>
    </div>
  </UiCard>
</template>
