<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { AlertTriangle, ArrowRight, Clock, ExternalLink, RefreshCw } from '@lucide/vue'
import { api } from '#convex/api'
import { isValidStarterTrackSlug } from '~~/shared/learn-sign-in-destination'
import { EmptyKbCreateEntry, PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED } from '~/lib/learn-empty-kb-create-entry'
import { useLearnDeepLinkQuery } from '~/composables/useLearnDeepLinkQuery'
import { useLearnV2Journey } from '~/composables/useLearnV2Journey'
import type { LearnOutcomeDraft } from '~/types/learn-v2-journey'
import {
  PROSPECTUS_AUTHORITY_PENDING_NOTICE,
  PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE,
  PROSPECTUS_BTN_GHOST,
  PROSPECTUS_BTN_OUTLINE,
  PROSPECTUS_BTN_PRIMARY,
  PROSPECTUS_CITE_PILL,
  PROSPECTUS_FOCUS_RING,
  PROSPECTUS_TAG_CHIP,
  type ProspectusTrackCardView,
} from '~/utils/learn-m3-prospectus'

type PublicStarterTrackCatalogResponse = {
  tracks: readonly ProspectusTrackCardView[]
  checkedAt: number
}

type EnrollInStarterTrackResult =
  | {
    enabled: false
    reason: 'm3_starter_track_enrollment_disabled'
  }
  | {
    enabled: true
    enrolled: true
    idempotentReplay: boolean
    slug: string
    title: string
    learningVoidId: string
    route: string
  }
  | {
    enabled: true
    enrolled: false
    code: 'starter_sources_pending_ingestion'
    reason: 'starter_sources_pending_ingestion'
    retryable: boolean
    verifiedSourceCount: number
    pendingSourceCount: number
    message: string
  }
  | {
    enabled: true
    enrolled: false
    code?: undefined
    reason: 'unknown_starter_track' | 'source_withdrawn_suppressed' | 'tier_subject_limit_reached' | 'portfolio_subject_ceiling_reached'
    message: string
    upgradeRequired?: boolean
  }

const route = useRoute(); const router = useRouter(); const { allFolders } = useFolders()
const draftId = computed(() => typeof route.query.draftId === 'string' ? route.query.draftId : null)
const { allowed, checkingAccess, createMission, saveOutcomeDraft, mission, busy, error, readFailure, retryRead } = useLearnV2Journey(draftId)
const selectedFolderId = ref(String(route.query.folderId ?? ''))
const selectedFolder = computed(() => allFolders.value?.find(folder => String(folder._id) === selectedFolderId.value) ?? null)
const initialTopicQuery = computed(() => (
  typeof route.query.topic === 'string'
    ? route.query.topic.replace(/[\r\n\t]+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 160).trim()
    : ''
))
watch(mission, value => { if (value?.learningVoid?.status === 'draft') selectedFolderId.value = String(value.learningVoid.folderId) }, { immediate: true })

// Starter-track curated enrollment flow (?track=<slug>).
const rawTrackQuery = computed<string | null>(() => {
  const value = route.query.track
  if (typeof value === 'string') return value
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  return null
})
const hasTrackQueryParam = computed(() => rawTrackQuery.value !== null && rawTrackQuery.value.length > 0)
const validatedTrackSlug = computed<string | null>(() => (
  isValidStarterTrackSlug(rawTrackQuery.value) ? rawTrackQuery.value : null
))
const preferCustomSubject = ref(false)
const showStarterTrackFlow = computed(() => hasTrackQueryParam.value && !preferCustomSubject.value)
const shouldLoadStarterTrackCatalog = computed(() => (
  showStarterTrackFlow.value && validatedTrackSlug.value !== null && allowed.value === true
))

const starterTrackCatalogQuery = useLearnDeepLinkQuery(
  api.learnM3StarterTracks.getPublicStarterTrackCatalog,
  {},
  { enabled: shouldLoadStarterTrackCatalog },
)

const enrollStarterTrackMutation = import.meta.client
  ? useConvexMutation(api.learnM3StarterTracks.enrollInStarterTrack)
  : {
      mutate: async () => null,
      isLoading: ref(false),
      error: ref<unknown>(null),
    }

const starterTrackCatalogPending = computed(() => (
  shouldLoadStarterTrackCatalog.value
  && !starterTrackCatalogQuery.error?.value
  && (starterTrackCatalogQuery.pending?.value === true || starterTrackCatalogQuery.data?.value === undefined)
))
const starterTrackCatalogError = computed(() => Boolean(starterTrackCatalogQuery.error?.value))

const resolvedStarterTrack = computed<ProspectusTrackCardView | null>(() => {
  if (!validatedTrackSlug.value) return null
  const payload = starterTrackCatalogQuery.data?.value as PublicStarterTrackCatalogResponse | null | undefined
  if (!payload || !Array.isArray(payload.tracks)) return null
  return payload.tracks.find(item => item.preview.slug === validatedTrackSlug.value) ?? null
})

const enrollingStarterTrack = ref(false)
const starterTrackError = ref<string | null>(null)
const starterTrackQuotaAlert = ref<{ message: string, upgradeRequired: boolean } | null>(null)
const starterTrackPendingIngestionNotice = ref<{
  message: string
  verifiedSourceCount: number
  pendingSourceCount: number
  retryable: boolean
} | null>(null)
const starterTrackDisabledNotice = ref<string | null>(null)
let starterTrackEnrollGeneration = 0
let starterTrackIdempotencyKey = ''

function generateStarterTrackIdempotencyKey(slug: string): string {
  const suffix = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  return `starter-track:${slug}:${suffix}`
}

watch(rawTrackQuery, (nextSlug) => {
  preferCustomSubject.value = false
  starterTrackError.value = null
  starterTrackQuotaAlert.value = null
  starterTrackPendingIngestionNotice.value = null
  starterTrackDisabledNotice.value = null
  enrollingStarterTrack.value = false
  starterTrackEnrollGeneration += 1
  starterTrackIdempotencyKey = isValidStarterTrackSlug(nextSlug)
    ? generateStarterTrackIdempotencyKey(nextSlug)
    : ''
}, { immediate: true })

watch(allowed, (isAllowed) => {
  if (!isAllowed) {
    starterTrackEnrollGeneration += 1
    enrollingStarterTrack.value = false
    starterTrackError.value = null
    starterTrackQuotaAlert.value = null
    starterTrackPendingIngestionNotice.value = null
    starterTrackDisabledNotice.value = null
  }
})

const isStarterTrackEnrollDisabled = computed(() => (
  checkingAccess.value
  || !allowed.value
  || starterTrackCatalogPending.value
  || starterTrackCatalogError.value
  || enrollingStarterTrack.value
  || !resolvedStarterTrack.value
  || !resolvedStarterTrack.value.preview.enrollmentAllowed
))

async function handleEnrollStarterTrack() {
  if (isStarterTrackEnrollDisabled.value || !validatedTrackSlug.value || !resolvedStarterTrack.value) return
  const slug = validatedTrackSlug.value
  const gen = ++starterTrackEnrollGeneration
  if (!starterTrackIdempotencyKey) {
    starterTrackIdempotencyKey = generateStarterTrackIdempotencyKey(slug)
  }

  enrollingStarterTrack.value = true
  starterTrackError.value = null
  starterTrackQuotaAlert.value = null
  starterTrackPendingIngestionNotice.value = null
  starterTrackDisabledNotice.value = null

  try {
    const result = await enrollStarterTrackMutation.mutate({
      slug,
      idempotencyKey: starterTrackIdempotencyKey,
    }) as EnrollInStarterTrackResult | null

    if (gen !== starterTrackEnrollGeneration || !allowed.value) return
    if (!result) {
      starterTrackError.value = 'Could not start this curated track right now. Please try again.'
      return
    }
    if (result.enabled === false) {
      starterTrackDisabledNotice.value = 'One-click starter track enrollment is rolling out for beta accounts. You can build a custom subject plan with this topic now.'
      return
    }
    if (result.enrolled === true) {
      await router.push(result.route)
      return
    }
    if (result.reason === 'starter_sources_pending_ingestion' || result.code === 'starter_sources_pending_ingestion') {
      starterTrackPendingIngestionNotice.value = {
        message: result.message,
        verifiedSourceCount: result.verifiedSourceCount,
        pendingSourceCount: result.pendingSourceCount,
        retryable: result.retryable !== false,
      }
      return
    }
    if (result.reason === 'tier_subject_limit_reached' || result.reason === 'portfolio_subject_ceiling_reached') {
      starterTrackQuotaAlert.value = {
        message: result.message,
        upgradeRequired: result.upgradeRequired === true,
      }
      return
    }
    starterTrackError.value = result.message
  }
  catch (err) {
    if (gen !== starterTrackEnrollGeneration || !allowed.value) return
    starterTrackError.value = err instanceof Error && err.message.trim().length > 0
      ? err.message
      : 'Could not start this curated track right now. Please try again.'
  }
  finally {
    if (gen === starterTrackEnrollGeneration) {
      enrollingStarterTrack.value = false
    }
  }
}

async function switchToCustomSubject(prefillTopic?: string) {
  starterTrackEnrollGeneration += 1
  enrollingStarterTrack.value = false
  preferCustomSubject.value = true
  const nextQuery: Record<string, string> = {}
  if (typeof route.query.folderId === 'string' && route.query.folderId.length > 0) {
    nextQuery.folderId = route.query.folderId
  }
  const cleanTopic = (prefillTopic ?? resolvedStarterTrack.value?.preview.title ?? '').trim()
  if (cleanTopic.length > 0) {
    nextQuery.topic = cleanTopic.slice(0, 160)
  }
  await router.replace({ query: nextQuery })
}

const draft = computed<LearnOutcomeDraft>(() => ({ folderName: selectedFolder.value?.name, folderDocumentCount: 0, outcome: mission.value?.currentBlueprint?.desiredOutcome ?? mission.value?.learningVoid?.title ?? initialTopicQuery.value, mode: mission.value?.currentBlueprint?.mode ?? 'understand', depth: mission.value?.currentBlueprint?.desiredDepth ?? 'working', targetDate: mission.value?.currentBlueprint?.targetLocalDate ?? undefined, sessionMinutes: mission.value?.currentBlueprint?.sessionMinutes ?? 25, sourcePolicy: mission.value?.currentBlueprint?.sourcePolicy ?? 'folder_plus_web' }))
async function continueToSources(intent: LearnOutcomeDraft) { if (!selectedFolderId.value) return; const id = await createMission(selectedFolderId.value, intent); await router.push(`/app/learn/${id}?section=sources`) }
async function saveDraft(intent: LearnOutcomeDraft) { if (!selectedFolderId.value) return; const id = await saveOutcomeDraft(selectedFolderId.value, intent); await router.replace({ query: { draftId: id } }) }

const folderlessVoidId = computed(() => (
  PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED && EmptyKbCreateEntry && typeof route.query.folderlessVoidId === 'string' && route.query.folderlessVoidId.trim().length > 0
    ? route.query.folderlessVoidId.trim()
    : null
))
const preferFolderMode = ref(false)
if (PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED && EmptyKbCreateEntry) {
  watch(folderlessVoidId, (nextId) => {
    if (nextId) preferFolderMode.value = false
  })
}
const showFolderlessEmptyKb = computed(() => {
  if (!PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED || !EmptyKbCreateEntry) return false
  if (preferFolderMode.value) return false
  if (folderlessVoidId.value) return true
  if (draftId.value || selectedFolderId.value) return false
  return true
})
async function handleLinkFolder(folderId?: string) {
  const nextFolderId = typeof folderId === 'string' && folderId.trim().length > 0 ? folderId.trim() : null
  if (nextFolderId) selectedFolderId.value = nextFolderId
  preferFolderMode.value = true
  if (route.query.folderlessVoidId !== undefined || nextFolderId) {
    const nextQuery = { ...route.query }
    delete nextQuery.folderlessVoidId
    if (nextFolderId) nextQuery.folderId = nextFolderId
    await router.replace({ query: nextQuery })
  }
}
</script>
<template>
  <main>
    <section v-if="checkingAccess" class="p-6" aria-live="polite">Checking access…</section>
    <section v-else-if="!allowed" class="p-6">This learning experience is not available for this account.</section>
    <section
      v-else-if="showStarterTrackFlow"
      data-testid="starter-track-enrollment-section"
      class="mx-auto max-w-3xl px-4 py-8 sm:px-6"
    >
      <div
        v-if="!validatedTrackSlug"
        role="alert"
        data-testid="starter-track-invalid-alert"
        class="space-y-4 rounded-xl border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-card p-6"
      >
        <div class="flex items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0 space-y-1">
            <h1 class="text-lg font-bold text-foreground">
              Unrecognized starter track link
            </h1>
            <p class="text-sm text-muted-foreground">
              The requested starter track slug is not valid. Browse the Personal University catalog or build a custom subject plan instead.
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <NuxtLink to="/university#tracks-section" :class="PROSPECTUS_BTN_OUTLINE">
            Browse starter tracks
          </NuxtLink>
          <button
            type="button"
            data-testid="starter-track-custom-subject-btn"
            :class="PROSPECTUS_BTN_GHOST"
            @click="switchToCustomSubject('')"
          >
            Build a custom subject instead
          </button>
        </div>
      </div>

      <div
        v-else-if="starterTrackCatalogPending"
        role="status"
        data-testid="starter-track-loading-status"
        class="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <p class="font-inter text-xs font-medium text-muted-foreground">
          Curated Starter Track
        </p>
        <h1 class="text-xl font-bold text-foreground">
          Preparing your starter track…
        </h1>
        <p class="text-sm text-muted-foreground">
          {{ PROSPECTUS_AUTHORITY_PENDING_NOTICE }}
        </p>
        <button
          type="button"
          data-testid="starter-track-enroll-btn"
          disabled
          :class="PROSPECTUS_BTN_PRIMARY"
        >
          Verifying sources…
        </button>
      </div>

      <div
        v-else-if="starterTrackCatalogError"
        role="alert"
        data-testid="starter-track-unavailable-alert"
        class="space-y-4 rounded-xl border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-card p-6"
      >
        <div class="flex items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0 space-y-1">
            <h1 class="text-lg font-bold text-foreground">
              Starter track verification unavailable
            </h1>
            <p class="text-sm text-foreground">
              {{ PROSPECTUS_AUTHORITY_UNAVAILABLE_NOTICE }}
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <NuxtLink to="/university#tracks-section" :class="PROSPECTUS_BTN_OUTLINE">
            Return to starter tracks
          </NuxtLink>
          <button
            type="button"
            data-testid="starter-track-custom-subject-btn"
            :class="PROSPECTUS_BTN_GHOST"
            @click="switchToCustomSubject('')"
          >
            Build a custom subject instead
          </button>
        </div>
      </div>

      <div
        v-else-if="!resolvedStarterTrack"
        role="alert"
        data-testid="starter-track-not-found-alert"
        class="space-y-4 rounded-xl border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-card p-6"
      >
        <div class="flex items-start gap-2.5">
          <AlertTriangle class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <div class="min-w-0 space-y-1">
            <h1 class="text-lg font-bold text-foreground">
              Starter track not found
            </h1>
            <p class="text-sm text-muted-foreground">
              We could not find a curated flagship starter track matching "{{ validatedTrackSlug }}".
            </p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <NuxtLink to="/university#tracks-section" :class="PROSPECTUS_BTN_OUTLINE">
            Browse starter tracks
          </NuxtLink>
          <button
            type="button"
            data-testid="starter-track-custom-subject-btn"
            :class="PROSPECTUS_BTN_GHOST"
            @click="switchToCustomSubject('')"
          >
            Build a custom subject instead
          </button>
        </div>
      </div>

      <article
        v-else
        data-testid="starter-track-enrollment-card"
        class="flex flex-col gap-5 rounded-xl border border-border bg-card p-6"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2">
            <span :class="PROSPECTUS_CITE_PILL" data-testid="starter-track-license-pill">
              {{ resolvedStarterTrack.licenseSummaryLine }}
            </span>
            <span :class="PROSPECTUS_TAG_CHIP" data-testid="starter-track-verification-badge">
              {{ resolvedStarterTrack.verificationBadgeLabel }}
            </span>
          </div>
          <span class="font-inter text-xs font-medium tabular-nums text-muted-foreground">
            Track {{ resolvedStarterTrack.catalogNumber }} · {{ resolvedStarterTrack.cadenceLabel }}
          </span>
        </div>

        <div class="space-y-1.5">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Curated Starter Track · {{ resolvedStarterTrack.disciplineLabel }}
          </p>
          <h1 class="break-words text-2xl font-bold leading-tight tracking-tight text-foreground" data-testid="starter-track-title">
            {{ resolvedStarterTrack.preview.title }}
          </h1>
          <p class="break-words text-sm text-muted-foreground" data-testid="starter-track-summary">
            {{ resolvedStarterTrack.preview.summary }}
          </p>
        </div>

        <div
          v-if="resolvedStarterTrack.preview.availability === 'source_withdrawn_suppressed' || !resolvedStarterTrack.preview.enrollmentAllowed"
          role="alert"
          data-testid="starter-track-withdrawal-alert"
          class="flex items-start gap-2.5 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-4"
        >
          <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <p class="min-w-0 flex-1 break-words text-sm text-foreground">
            {{ resolvedStarterTrack.preview.suppressionNotice || 'This starter track is temporarily paused pending a source rights review.' }}
          </p>
        </div>

        <div
          v-if="starterTrackQuotaAlert"
          role="alert"
          data-testid="starter-track-quota-alert"
          class="space-y-3 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-4"
        >
          <div class="flex items-start gap-2.5">
            <AlertTriangle class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <p class="min-w-0 flex-1 break-words text-sm text-foreground">
              {{ starterTrackQuotaAlert.message }}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <NuxtLink
              v-if="starterTrackQuotaAlert.upgradeRequired"
              to="/university#pricing-section"
              data-testid="starter-track-quota-upgrade-link"
              :class="PROSPECTUS_BTN_OUTLINE"
            >
              View Harness Pro plans
            </NuxtLink>
            <NuxtLink to="/app/learn" :class="PROSPECTUS_BTN_GHOST">
              Manage active subjects
            </NuxtLink>
          </div>
        </div>

        <div
          v-if="starterTrackPendingIngestionNotice"
          role="status"
          aria-live="polite"
          data-testid="starter-track-pending-ingestion-notice"
          class="space-y-3 rounded-lg border border-input border-l-[3px] border-l-[var(--learn-attention)] bg-background p-4"
        >
          <div class="flex items-start gap-2.5">
            <Clock class="mt-0.5 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <div class="min-w-0 flex-1 space-y-1">
              <p class="text-sm font-medium text-foreground">
                Source verification still in progress
              </p>
              <p class="break-words text-sm text-muted-foreground">
                {{ starterTrackPendingIngestionNotice.message }}
              </p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="starterTrackPendingIngestionNotice.retryable"
              type="button"
              data-testid="starter-track-retry-enroll-btn"
              :disabled="isStarterTrackEnrollDisabled"
              :class="PROSPECTUS_BTN_OUTLINE"
              @click="handleEnrollStarterTrack"
            >
              <RefreshCw class="size-3.5 shrink-0" aria-hidden="true" />
              <span>Retry enrollment</span>
            </button>
            <button
              type="button"
              data-testid="starter-track-pending-custom-btn"
              :class="PROSPECTUS_BTN_GHOST"
              @click="switchToCustomSubject(resolvedStarterTrack.preview.title)"
            >
              Start a custom subject instead
            </button>
          </div>
        </div>

        <div
          v-if="starterTrackDisabledNotice"
          role="status"
          data-testid="starter-track-disabled-notice"
          class="space-y-3 rounded-lg border border-border bg-background p-4"
        >
          <p class="break-words text-sm text-foreground">
            {{ starterTrackDisabledNotice }}
          </p>
          <button
            type="button"
            data-testid="starter-track-fallback-custom-btn"
            :class="PROSPECTUS_BTN_OUTLINE"
            @click="switchToCustomSubject(resolvedStarterTrack.preview.title)"
          >
            Continue with custom subject plan
          </button>
        </div>

        <p
          v-if="starterTrackError"
          role="alert"
          data-testid="starter-track-enrollment-error"
          class="rounded-lg border border-destructive/40 bg-background px-4 py-3 text-sm text-destructive"
        >
          {{ starterTrackError }}
        </p>

        <div
          v-if="resolvedStarterTrack.preview.sourceAttributionBadges.length > 0"
          class="space-y-2 border-t border-border pt-4"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Open-licensed OER provenance &amp; attribution
          </p>
          <ul class="space-y-2.5" data-testid="starter-track-sources-list">
            <li
              v-for="source in resolvedStarterTrack.preview.sourceAttributionBadges"
              :key="source.sourceAlias"
              class="min-w-0 space-y-1"
            >
              <div class="flex flex-wrap items-baseline justify-between gap-2">
                <p class="min-w-0 break-words text-sm font-medium text-foreground">
                  {{ source.title }} — {{ source.publisher }}
                </p>
                <a
                  :href="source.licenseUrl"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex min-h-11 items-center gap-1 rounded px-1 font-inter text-xs font-semibold text-foreground underline decoration-primary decoration-2 underline-offset-4 hover:opacity-80"
                  :class="PROSPECTUS_FOCUS_RING"
                >
                  <span>{{ source.licenseId }}</span>
                  <ExternalLink class="size-3 shrink-0" aria-hidden="true" />
                </a>
              </div>
              <p class="break-words font-inter text-xs text-muted-foreground">
                {{ source.attribution }}
              </p>
            </li>
          </ul>
        </div>

        <div
          v-if="resolvedStarterTrack.preview.syllabusOutline.length > 0"
          class="space-y-2 border-t border-border pt-4"
        >
          <p class="font-inter text-xs font-medium text-muted-foreground">
            Curated capability map ({{ resolvedStarterTrack.preview.syllabusOutline.length }} milestones · {{ resolvedStarterTrack.totalObjectives }} objectives)
          </p>
          <ul class="space-y-2" data-testid="starter-track-milestones-list">
            <li
              v-for="milestone in resolvedStarterTrack.preview.syllabusOutline"
              :key="milestone.key"
              class="flex items-start gap-2 text-sm text-foreground"
            >
              <span aria-hidden="true" class="mt-0.5 text-primary">•</span>
              <div class="min-w-0 flex-1">
                <span class="block break-words font-medium text-foreground">{{ milestone.title }}</span>
                <span class="block break-words font-inter text-xs text-muted-foreground">
                  {{ milestone.objectives.map(obj => obj.title).join(' · ') }}
                </span>
              </div>
            </li>
          </ul>
        </div>

        <div class="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <button
            type="button"
            data-testid="starter-track-enroll-btn"
            :disabled="isStarterTrackEnrollDisabled"
            :class="PROSPECTUS_BTN_PRIMARY"
            @click="handleEnrollStarterTrack"
          >
            <template v-if="enrollingStarterTrack">
              Creating curated learning map…
            </template>
            <template v-else-if="!resolvedStarterTrack.preview.enrollmentAllowed">
              Temporarily paused
            </template>
            <template v-else>
              <span>Start curated track</span>
              <ArrowRight class="size-4 shrink-0" aria-hidden="true" />
            </template>
          </button>
          <button
            type="button"
            data-testid="starter-track-custom-subject-btn"
            :class="PROSPECTUS_BTN_GHOST"
            @click="switchToCustomSubject(resolvedStarterTrack.preview.title)"
          >
            Build a custom subject instead
          </button>
        </div>
      </article>
    </section>
    <section v-else-if="PHASE_G_EMPTY_KB_CREATE_ENTRY_ENABLED && EmptyKbCreateEntry && showFolderlessEmptyKb">
      <component
        :is="EmptyKbCreateEntry"
        v-if="EmptyKbCreateEntry"
        :initial-outcome="draft.outcome"
        :selected-folder-id="selectedFolderId || undefined"
        @link-folder="handleLinkFolder"
      />
    </section>
    <section v-else><div class="mx-auto max-w-5xl px-4 pt-6 sm:px-6"><label class="block max-w-sm text-sm font-medium">Folder<select v-model="selectedFolderId" data-testid="learn-v2-create-folder" class="mt-1.5 w-full rounded-lg border border-input bg-background px-3 py-2"><option value="" disabled>Choose a folder</option><option v-for="folder in allFolders" :key="folder._id" :value="String(folder._id)">{{ folder.name }}</option></select></label><p v-if="!selectedFolderId" class="mt-2 text-sm text-muted-foreground">Choose the folder whose evidence should ground this learning plan.</p><p v-else-if="draftId" class="mt-2 text-sm text-muted-foreground" data-testid="learn-v2-draft-resumed">Draft resumed. Your outcome and study rhythm are saved to this learning plan.</p><template v-if="readFailure"><LearnOpenCheckNotice v-if="!readFailure.retryable" :failure="readFailure" density="page" class="mt-3" data-testid="learn-v2-create-read-paused" /><div v-else role="alert" data-testid="learn-v2-create-read-error" class="rounded-lg border border-destructive/40 p-3 text-sm text-destructive mt-3"><p>Could not load your saved draft.</p><button type="button" data-testid="learn-v2-create-read-retry" class="mt-2 font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" @click="retryRead">Try again</button></div></template><p v-if="error" role="alert" class="mt-3 text-sm text-destructive">{{ error }}</p><p v-if="busy" aria-live="polite" class="mt-3 text-sm text-muted-foreground">Saving your learning workspace…</p></div><LearnV2OutcomeCanvas :draft="draft" @save-draft="saveDraft" @continue-to-sources="continueToSources" /></section>
  </main>
</template>
