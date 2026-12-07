<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import {
  CalendarClock,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  ListOrdered,
  LoaderCircle,
  Lock,
  RefreshCw,
  RotateCcw,
  WifiOff,
  X,
} from '@lucide/vue'
import { useOnlineStatus } from '~/composables/useOnlineStatus'
import {
  hasAnyEntityId,
  resolveRevisionReplacementViewModel,
  type RevisionReplacementActionDetail,
  type RevisionReplacementBlockerItem,
  type RevisionReplacementHostKind,
  type RevisionReplacementKind,
} from '~/components/learn/revision-replacement-recovery-model'

const props = withDefaults(defineProps<{
  host?: RevisionReplacementHostKind
  studySessionId?: string | null
  sessionRevision?: number | null
  contentRevision?: number | null
  assessmentOpportunityId?: string | null
  submissionId?: string | null
  payload?: unknown
  replacementKind?: RevisionReplacementKind | null
  showDraftBar?: boolean
  acceptLabel?: string | null
  keepStudyingHref?: string | null
  headingTag?: 'h2' | 'h3' | 'h4' | 'h5'
  onResume?: (detail: RevisionReplacementActionDetail) => void | Promise<void>
  onRetry?: (detail: RevisionReplacementActionDetail) => void | Promise<void>
  onReload?: (detail: RevisionReplacementActionDetail) => void | Promise<void>
  onAccept?: (detail: RevisionReplacementActionDetail) => void | Promise<void>
  onLeave?: () => void | Promise<void>
}>(), {
  host: 'draft',
  studySessionId: null,
  sessionRevision: null,
  contentRevision: null,
  assessmentOpportunityId: null,
  submissionId: null,
  payload: undefined,
  replacementKind: null,
  showDraftBar: false,
  acceptLabel: null,
  keepStudyingHref: null,
  headingTag: 'h2',
  onResume: undefined,
  onRetry: undefined,
  onReload: undefined,
  onAccept: undefined,
  onLeave: undefined,
})

const { isOnline } = useOnlineStatus()
const id = useId()

const cardTitleId = `${id}-card-title`
const dialogTitleId = `${id}-see-all-title`
const dialogDescId = `${id}-see-all-desc`
const lockLineId = `${id}-accept-lock`
const offlineNoticeId = `${id}-offline-notice`
const dialogOfflineNoticeId = `${id}-dialog-offline-notice`
const actionErrorId = `${id}-action-error`
const dialogActionErrorId = `${id}-dialog-action-error`

const seeAllOpen = ref(false)
const rootRef = ref<HTMLElement | null>(null)
const cardSectionRef = ref<HTMLElement | null>(null)
const seeAllTriggerRef = ref<HTMLButtonElement | null>(null)
const dialogPanelRef = ref<HTMLElement | null>(null)
const dialogCloseButtonRef = ref<HTMLButtonElement | null>(null)

const activeActionKey = ref<string | null>(null)
const actionError = ref<string | null>(null)
const announcement = ref('')
const pendingFocusOriginTestId = ref<string | null>(null)
const focusTrackedInside = ref(false)
let actionGeneration = 0
let announceToken = 0
let focusTrackingToken = 0
let disposed = false

const viewModel = computed(() =>
  resolveRevisionReplacementViewModel({
    payload: props.payload,
    replacementKind: props.replacementKind,
    keepStudyingHref: props.keepStudyingHref,
    hostIdentity: {
      studySessionId: props.studySessionId,
      assessmentOpportunityId: props.assessmentOpportunityId,
      submissionId: props.submissionId,
    },
  }),
)

const dialogHasActionableBlocker = computed(() =>
  viewModel.value.blockers.some(item => item.actionKind !== null),
)

const isBlocked = computed(() => viewModel.value.mode !== 'ready')
const isBusy = computed(() => activeActionKey.value !== null)
const canAcceptInline = computed(() => viewModel.value.mode === 'ready' && !props.showDraftBar && Boolean(props.onAccept))
const effectiveAcceptLabel = computed(() => props.acceptLabel?.trim() || viewModel.value.defaultAcceptLabel)

const needsNetworkNotice = computed(() => {
  if (isOnline.value) return false
  if (viewModel.value.primaryAction !== null) return true
  if (viewModel.value.mode === 'ready' && (props.showDraftBar || Boolean(props.onAccept))) return true
  return viewModel.value.blockers.some(item => item.actionKind !== null)
})

const visibleActionError = computed(() => (isOnline.value ? actionError.value : null))

const offlineNoticeText = computed(() => {
  if (viewModel.value.mode === 'conflict') {
    return 'You’re offline. Reconnect to reload and check what’s next.'
  }
  if (viewModel.value.mode === 'ready') {
    return `You’re offline. Reconnect to accept your new ${viewModel.value.subjectNoun}.`
  }
  if (viewModel.value.leadBlocker?.kind === 'open_session') {
    return 'You’re offline. Reconnect to resume this session. Nothing is lost.'
  }
  return 'You’re offline. Reconnect to try again. Nothing is lost.'
})

const displayedCardBody = computed(() =>
  isOnline.value ? viewModel.value.body : viewModel.value.bodyOffline,
)

const focusRingClass = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const primaryButtonClass = `inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-center text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none ${focusRingClass}`

const outlineButtonClass = `inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-border bg-background px-5 py-2 text-center text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 dark:border-input motion-reduce:transition-none ${focusRingClass}`

const inlineLinkClass = `inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-primary ${focusRingClass}`

const acceptButtonClasses = computed(() => {
  const base = `ml-auto inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl px-4 py-2 text-center text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none ${focusRingClass}`
  if (isBlocked.value) {
    return `${base} border border-border bg-background text-foreground hover:bg-accent hover:text-accent-foreground dark:border-input`
  }
  return `${base} bg-primary text-primary-foreground hover:bg-primary/90`
})

const acceptDescribedBy = computed(() => {
  const ids: string[] = []
  if (isBlocked.value && viewModel.value.barLockLine) ids.push(lockLineId)
  if (!isBlocked.value && !isOnline.value && needsNetworkNotice.value) ids.push(offlineNoticeId)
  if (!isBlocked.value && Boolean(visibleActionError.value) && !seeAllOpen.value) ids.push(actionErrorId)
  return ids.length > 0 ? ids.join(' ') : undefined
})

const primaryActionDescribedBy = computed(() => {
  if (!isOnline.value && needsNetworkNotice.value) return offlineNoticeId
  if (visibleActionError.value && !seeAllOpen.value) return actionErrorId
  return undefined
})

const dialogRowActionDescribedBy = computed(() => {
  if (!isOnline.value && dialogHasActionableBlocker.value) return dialogOfflineNoticeId
  if (visibleActionError.value && seeAllOpen.value) return dialogActionErrorId
  return undefined
})

function clearAnnouncement(expectedToken?: number) {
  if (expectedToken !== undefined && expectedToken !== announceToken) return
  announceToken++
  announcement.value = ''
}

function announce(message: string): number {
  const token = ++announceToken
  announcement.value = ''
  void nextTick(() => {
    if (disposed || token !== announceToken) return
    announcement.value = message
  })
  return token
}

function clearFocusTracking(expectedToken?: number) {
  if (expectedToken !== undefined && expectedToken !== focusTrackingToken) return
  pendingFocusOriginTestId.value = null
  focusTrackedInside.value = false
}

function isElementDisabled(el: HTMLElement): boolean {
  return el.hasAttribute('disabled') || ('disabled' in el && Boolean((el as HTMLButtonElement).disabled))
}

function findUsableByTestId(container: HTMLElement | null, testId: string | null): HTMLElement | null {
  if (!container || !testId) return null
  const el = container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
  if (!el || !el.isConnected || isElementDisabled(el)) return null
  return el
}

function isFocusInsideRoot(): boolean {
  if (typeof document === 'undefined' || !rootRef.value) return false
  const active = document.activeElement
  return Boolean(active && rootRef.value.contains(active))
}

async function restoreFocusIfDropped(options?: {
  originTestId?: string | null
  preferSeeAllTrigger?: boolean
  clearToken?: number
}) {
  await nextTick()
  if (disposed || typeof document === 'undefined') return

  const originTestId = options?.originTestId ?? pendingFocusOriginTestId.value
  const active = document.activeElement as HTMLElement | null
  const inDialog = Boolean(seeAllOpen.value && active && dialogPanelRef.value?.contains(active))
  const dropped = !active
    || !active.isConnected
    || active === document.body
    || active === document.documentElement
    || (Boolean(rootRef.value?.contains(active)) && isElementDisabled(active))
    || (seeAllOpen.value && !inDialog)

  if (dropped) {
    if (seeAllOpen.value) {
      const dialogOrigin = findUsableByTestId(dialogPanelRef.value, originTestId)
      if (dialogOrigin) {
        dialogOrigin.focus()
      }
      else {
        dialogCloseButtonRef.value?.focus()
      }
    }
    else if (
      options?.preferSeeAllTrigger
      && seeAllTriggerRef.value
      && seeAllTriggerRef.value.isConnected
      && !isElementDisabled(seeAllTriggerRef.value)
    ) {
      seeAllTriggerRef.value.focus()
    }
    else {
      const cardOrigin = findUsableByTestId(rootRef.value, originTestId)
      if (cardOrigin) {
        cardOrigin.focus()
      }
      else if (viewModel.value.mode === 'ready') {
        const readyAccept = findUsableByTestId(rootRef.value, 'learn-replacement-recovery-accept')
          ?? findUsableByTestId(rootRef.value, 'learn-replacement-recovery-accept-inline')
        if (readyAccept) {
          readyAccept.focus()
        }
        else {
          cardSectionRef.value?.focus()
        }
      }
      else {
        cardSectionRef.value?.focus()
      }
    }
  }

  if (options?.clearToken !== undefined) {
    clearFocusTracking(options.clearToken)
  }
}

watch(
  isOnline,
  (online) => {
    if (!online) {
      const hadFocus = focusTrackedInside.value || isFocusInsideRoot()
      const originTestId = pendingFocusOriginTestId.value
      actionError.value = null
      if (hadFocus) {
        void restoreFocusIfDropped({ originTestId })
      }
    }
  },
  { flush: 'pre' },
)

watch(
  () => [props.payload, props.studySessionId, props.assessmentOpportunityId, props.submissionId] as const,
  () => {
    const hadFocus = focusTrackedInside.value || isFocusInsideRoot()
    const savedOrigin = pendingFocusOriginTestId.value
    actionGeneration++
    activeActionKey.value = null
    actionError.value = null
    clearFocusTracking()

    if (seeAllOpen.value && (viewModel.value.mode === 'ready' || viewModel.value.blockers.length <= 1)) {
      const active = typeof document !== 'undefined' ? document.activeElement : null
      const focusOutsideElsewhere = Boolean(
        active
        && active !== document.body
        && active !== document.documentElement
        && !rootRef.value?.contains(active),
      )
      closeSeeAll(hadFocus || !focusOutsideElsewhere)
      return
    }
    if (hadFocus) {
      void restoreFocusIfDropped({ originTestId: savedOrigin })
    }
  },
  { flush: 'pre' },
)

watch(
  () => viewModel.value.mode,
  (nextMode, prevMode) => {
    if (nextMode === 'ready' && prevMode && prevMode !== 'ready') {
      announce(viewModel.value.heading)
    }
  },
)

function buildActionDetail(
  action: RevisionReplacementActionDetail['action'],
  blocker: RevisionReplacementBlockerItem | null,
): RevisionReplacementActionDetail {
  const blockerHasOwnIdentity = blocker !== null && hasAnyEntityId(blocker.identity)
  const matchesHostSession = blocker === null
    || !blockerHasOwnIdentity
    || (props.studySessionId !== null && blocker.identity.studySessionId === props.studySessionId)

  return {
    action,
    host: props.host,
    replacementKind: viewModel.value.replacementKind,
    learningVoidId: viewModel.value.learningVoidId,
    guardRevision: viewModel.value.guardRevision,
    studySessionId: blockerHasOwnIdentity
      ? blocker.identity.studySessionId
      : (blocker?.identity.studySessionId ?? props.studySessionId ?? null),
    sessionRevision: matchesHostSession ? (props.sessionRevision ?? null) : null,
    contentRevision: matchesHostSession ? (props.contentRevision ?? null) : null,
    assessmentOpportunityId: blockerHasOwnIdentity
      ? blocker.identity.assessmentOpportunityId
      : (blocker?.identity.assessmentOpportunityId ?? props.assessmentOpportunityId ?? null),
    submissionId: blockerHasOwnIdentity
      ? blocker.identity.submissionId
      : (blocker?.identity.submissionId ?? props.submissionId ?? null),
    blocker,
  }
}

async function runAction(
  actionKey: string,
  action: RevisionReplacementActionDetail['action'],
  blocker: RevisionReplacementBlockerItem | null,
  originTestId: string,
) {
  if (!isOnline.value || isBusy.value) return
  const detail = buildActionDetail(action, blocker)
  const handler = action === 'resume'
    ? props.onResume
    : action === 'retry'
      ? props.onRetry
      : action === 'reload'
        ? (props.onReload ?? props.onRetry)
        : props.onAccept

  if (!handler) return

  const generation = ++actionGeneration
  const focusToken = ++focusTrackingToken
  pendingFocusOriginTestId.value = originTestId
  focusTrackedInside.value = true
  activeActionKey.value = actionKey
  actionError.value = null
  const actionAnnounceToken = announce(
    action === 'resume'
      ? 'Opening your unfinished session.'
      : action === 'accept'
        ? `Checking if your new ${viewModel.value.subjectNoun} can be accepted.`
        : 'Checking status.',
  )
  let closedDialogFromAction = false

  try {
    await handler(detail)
    if (disposed || generation !== actionGeneration) return
    if (seeAllOpen.value && (action === 'resume' || action === 'retry')) {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null
      const focusInsideDialogOrBody = !activeEl
        || activeEl === document.body
        || Boolean(dialogPanelRef.value?.contains(activeEl))
      closedDialogFromAction = true
      closeSeeAll(focusInsideDialogOrBody)
    }
  }
  catch {
    if (disposed || generation !== actionGeneration) return
    clearAnnouncement(actionAnnounceToken)
    if (!isOnline.value) {
      actionError.value = null
      return
    }
    actionError.value = action === 'resume'
      ? 'Couldn’t open that session right now. Try again.'
      : action === 'accept'
        ? `Couldn’t accept your new ${viewModel.value.subjectNoun} right now. Your draft is still saved. Try again.`
        : 'Couldn’t check right now. Your saved work is safe. Try again.'
  }
  finally {
    if (!disposed && generation === actionGeneration) {
      activeActionKey.value = null
      clearAnnouncement(actionAnnounceToken)
      if (closedDialogFromAction) {
        clearFocusTracking(focusToken)
      }
      else {
        void restoreFocusIfDropped({ originTestId, clearToken: focusToken })
      }
    }
  }
}

function handleCardPrimaryAction() {
  const primary = viewModel.value.primaryAction
  if (!primary) return
  void runAction(
    `card:${primary.kind}`,
    primary.kind,
    viewModel.value.leadBlocker,
    `learn-replacement-recovery-action-${primary.kind}`,
  )
}

function handleBlockerRowAction(blocker: RevisionReplacementBlockerItem, index: number) {
  if (!blocker.actionKind) return
  void runAction(
    `row:${blocker.key}`,
    blocker.actionKind,
    blocker,
    `learn-replacement-recovery-item-action-${index}`,
  )
}

function handleAccept(originTestId: string) {
  if (isBlocked.value) return
  void runAction('bar:accept', 'accept', null, originTestId)
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter(el => el.getAttribute('aria-hidden') !== 'true')
}

async function openSeeAll() {
  if (viewModel.value.blockers.length <= 1) return
  if (!isBusy.value) {
    actionError.value = null
  }
  seeAllOpen.value = true
  announce(`${viewModel.value.dialogHeading}. ${viewModel.value.blockers.length} items.`)
  await nextTick()
  dialogCloseButtonRef.value?.focus()
}

function closeSeeAll(restoreFocus = true) {
  if (!seeAllOpen.value) return
  seeAllOpen.value = false
  if (!isBusy.value) {
    actionError.value = null
  }
  if (restoreFocus) {
    void restoreFocusIfDropped({ preferSeeAllTrigger: true })
  }
}

function onWindowKeydown(event: KeyboardEvent) {
  if (!seeAllOpen.value) return
  if (event.key === 'Escape') {
    event.preventDefault()
    closeSeeAll(true)
    return
  }
  if (event.key === 'Tab' && dialogPanelRef.value) {
    const focusables = getFocusableElements(dialogPanelRef.value)
    if (focusables.length === 0) {
      event.preventDefault()
      dialogCloseButtonRef.value?.focus()
      return
    }
    const first = focusables[0]!
    const last = focusables[focusables.length - 1]!
    const active = document.activeElement as HTMLElement | null
    if (event.shiftKey) {
      if (!active || active === first || !dialogPanelRef.value.contains(active)) {
        event.preventDefault()
        last.focus()
      }
    }
    else if (!active || active === last || !dialogPanelRef.value.contains(active)) {
      event.preventDefault()
      first.focus()
    }
  }
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('keydown', onWindowKeydown)
  }
})

onBeforeUnmount(() => {
  disposed = true
  actionGeneration++
  if (typeof window !== 'undefined') {
    window.removeEventListener('keydown', onWindowKeydown)
  }
})

function busyLabelFor(action: 'resume' | 'retry' | 'reload' | 'accept', defaultLabel: string): string {
  if (!isBusy.value) return defaultLabel
  if (action === 'resume') return 'Opening…'
  if (action === 'accept') return 'Accepting…'
  if (action === 'reload') return 'Reloading…'
  return 'Checking…'
}
</script>

<template>
  <div
    ref="rootRef"
    data-testid="learn-replacement-recovery"
    :data-recovery-mode="viewModel.mode"
    :data-recovery-kind="viewModel.icon"
    :data-replacement-kind="viewModel.replacementKind"
    class="w-full text-left"
  >
    <p aria-live="polite" data-testid="learn-replacement-recovery-live" class="sr-only">
      {{ announcement }}
    </p>

    <section
      ref="cardSectionRef"
      tabindex="-1"
      :role="viewModel.mode === 'error' ? 'alert' : undefined"
      :aria-labelledby="cardTitleId"
      data-testid="learn-replacement-recovery-card"
      :class="`rounded-xl border border-border bg-card p-4 sm:p-6 forced-colors:border-current ${focusRingClass}`"
    >
      <div class="flex items-start gap-3">
        <CircleCheck
          v-if="viewModel.icon === 'ready'"
          class="mt-0.5 size-5 shrink-0 text-green-700 dark:text-green-400"
          aria-hidden="true"
        />
        <LoaderCircle
          v-else-if="viewModel.icon === 'pending_result'"
          class="mt-0.5 size-5 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
          aria-hidden="true"
        />
        <CircleDashed
          v-else-if="viewModel.icon === 'open_session'"
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />
        <CalendarClock
          v-else-if="viewModel.icon === 'booked_check'"
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />
        <RefreshCw
          v-else-if="viewModel.icon === 'conflict'"
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />
        <CircleAlert
          v-else-if="viewModel.icon === 'error'"
          class="mt-0.5 size-5 shrink-0 text-destructive"
          aria-hidden="true"
        />
        <CircleAlert
          v-else
          class="mt-0.5 size-5 shrink-0 text-[var(--learn-attention)]"
          aria-hidden="true"
        />

        <div class="min-w-0 flex-1">
          <p
            data-testid="learn-replacement-recovery-eyebrow"
            class="font-inter text-xs font-medium text-foreground"
          >
            {{ viewModel.eyebrow }}
          </p>

          <component
            :is="headingTag"
            :id="cardTitleId"
            data-testid="learn-replacement-recovery-heading"
            class="mt-2 break-words font-dm-sans text-lg font-semibold text-foreground"
          >
            {{ viewModel.heading }}
          </component>

          <p
            data-testid="learn-replacement-recovery-body"
            class="mt-2 max-w-xl break-words text-sm leading-6 text-foreground"
          >
            {{ displayedCardBody }}
          </p>

          <p
            v-if="viewModel.followUp"
            data-testid="learn-replacement-recovery-followup"
            class="mt-2 max-w-xl break-words text-sm font-medium leading-6 text-foreground"
          >
            {{ viewModel.followUp }}
          </p>

          <p
            v-if="needsNetworkNotice"
            :id="offlineNoticeId"
            data-testid="learn-replacement-recovery-offline"
            role="status"
            class="mt-3 flex items-start gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm leading-6 text-foreground forced-colors:border-current"
          >
            <WifiOff class="mt-1 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
            <span>{{ offlineNoticeText }}</span>
          </p>

          <p
            v-if="visibleActionError && !seeAllOpen"
            :id="actionErrorId"
            data-testid="learn-replacement-recovery-action-error"
            role="alert"
            class="mt-3 flex items-start gap-2 rounded-lg border border-border bg-background px-3 py-2 text-sm leading-6 text-foreground forced-colors:border-current"
          >
            <CircleAlert class="mt-1 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span>{{ visibleActionError }}</span>
          </p>

          <div
            v-if="viewModel.remainingLine"
            data-testid="learn-replacement-recovery-more"
            class="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3"
          >
            <p class="text-sm leading-6 text-foreground">
              {{ viewModel.remainingLine }}
            </p>
            <button
              ref="seeAllTriggerRef"
              type="button"
              data-testid="learn-replacement-recovery-see-all"
              aria-haspopup="dialog"
              :aria-expanded="seeAllOpen"
              :class="inlineLinkClass"
              @click="openSeeAll"
            >
              <ListOrdered class="size-4 shrink-0" aria-hidden="true" />
              See all
            </button>
          </div>

          <div
            v-if="viewModel.primaryAction || viewModel.keepStudyingHref || canAcceptInline"
            class="mt-5 flex flex-wrap items-center gap-3"
          >
            <button
              v-if="viewModel.primaryAction"
              type="button"
              :data-testid="`learn-replacement-recovery-action-${viewModel.primaryAction.kind}`"
              :disabled="!isOnline || isBusy"
              :aria-describedby="primaryActionDescribedBy"
              :class="viewModel.primaryAction.variant === 'primary' ? primaryButtonClass : outlineButtonClass"
              @click="handleCardPrimaryAction"
            >
              <LoaderCircle
                v-if="activeActionKey === `card:${viewModel.primaryAction.kind}`"
                class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <RotateCcw
                v-else-if="viewModel.primaryAction.kind === 'retry'"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              <RefreshCw
                v-else-if="viewModel.primaryAction.kind === 'reload'"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              <span>{{ activeActionKey === `card:${viewModel.primaryAction.kind}` ? busyLabelFor(viewModel.primaryAction.kind, viewModel.primaryAction.label) : viewModel.primaryAction.label }}</span>
              <ChevronRight
                v-if="viewModel.primaryAction.kind === 'resume' && activeActionKey !== 'card:resume'"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
            </button>

            <button
              v-else-if="canAcceptInline"
              type="button"
              data-testid="learn-replacement-recovery-accept-inline"
              :disabled="!isOnline || isBusy"
              :aria-describedby="primaryActionDescribedBy"
              :class="primaryButtonClass"
              @click="handleAccept('learn-replacement-recovery-accept-inline')"
            >
              <LoaderCircle
                v-if="activeActionKey === 'bar:accept'"
                class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              <span>{{ activeActionKey === 'bar:accept' ? busyLabelFor('accept', effectiveAcceptLabel) : effectiveAcceptLabel }}</span>
            </button>

            <a
              v-if="viewModel.keepStudyingHref"
              :href="viewModel.keepStudyingHref"
              data-testid="learn-replacement-recovery-keep-studying"
              :class="inlineLinkClass"
            >
              Keep studying
            </a>
          </div>
        </div>
      </div>
    </section>

    <div
      v-if="showDraftBar"
      data-testid="learn-replacement-recovery-draft-bar"
      class="mt-4 border-t border-border bg-background pt-2 pb-1"
    >
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card p-2 forced-colors:border-current">
        <slot name="bar-leading" />

        <p
          v-if="isBlocked && viewModel.barLockLine"
          :id="lockLineId"
          data-testid="learn-replacement-recovery-lock-line"
          class="flex min-w-0 flex-1 basis-40 items-start gap-2 text-sm leading-6 text-foreground"
        >
          <Lock class="mt-1 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span class="min-w-0 break-words">{{ viewModel.barLockLine }}</span>
        </p>
        <span v-else class="flex-1" />

        <button
          type="button"
          data-testid="learn-replacement-recovery-accept"
          :disabled="isBlocked || !isOnline || isBusy"
          :aria-describedby="acceptDescribedBy"
          :class="acceptButtonClasses"
          @click="handleAccept('learn-replacement-recovery-accept')"
        >
          <LoaderCircle
            v-if="activeActionKey === 'bar:accept'"
            class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          <span>{{ activeActionKey === 'bar:accept' ? busyLabelFor('accept', effectiveAcceptLabel) : effectiveAcceptLabel }}</span>
        </button>
      </div>
    </div>

    <template v-if="seeAllOpen">
      <div
        data-testid="learn-replacement-recovery-backdrop"
        class="fixed inset-0 z-40 bg-black/80"
        aria-hidden="true"
        @click="closeSeeAll(true)"
      />
      <div
        ref="dialogPanelRef"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="dialogTitleId"
        :aria-describedby="dialogDescId"
        data-testid="learn-replacement-recovery-dialog"
        class="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col gap-3 rounded-t-2xl border border-border bg-background px-4 pt-3 pb-5 shadow-lg sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6 forced-colors:border-current"
      >
        <span
          class="mx-auto h-2 w-[100px] shrink-0 rounded-full bg-muted sm:hidden"
          aria-hidden="true"
        />

        <div class="flex shrink-0 items-start justify-between gap-3">
          <component
            :is="headingTag"
            :id="dialogTitleId"
            data-testid="learn-replacement-recovery-dialog-title"
            class="pt-2 font-dm-sans text-lg font-semibold text-foreground"
          >
            {{ viewModel.dialogHeading }}
          </component>
          <button
            ref="dialogCloseButtonRef"
            type="button"
            aria-label="Close"
            data-testid="learn-replacement-recovery-dialog-close"
            :class="`inline-flex size-11 shrink-0 items-center justify-center rounded-xl text-foreground transition-colors hover:bg-accent hover:text-accent-foreground motion-reduce:transition-none ${focusRingClass}`"
            @click="closeSeeAll(true)"
          >
            <X class="size-4 shrink-0" aria-hidden="true" />
          </button>
        </div>

        <p
          :id="dialogDescId"
          class="shrink-0 text-sm leading-6 text-foreground"
        >
          {{ viewModel.dialogDescription }}
        </p>

        <p
          v-if="!isOnline && dialogHasActionableBlocker"
          :id="dialogOfflineNoticeId"
          data-testid="learn-replacement-recovery-dialog-offline"
          role="status"
          class="flex shrink-0 items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm leading-6 text-foreground forced-colors:border-current"
        >
          <WifiOff class="mt-1 size-4 shrink-0 text-[var(--learn-attention)]" aria-hidden="true" />
          <span>You’re offline. Reconnect to act on these items. Nothing is lost.</span>
        </p>

        <p
          v-if="visibleActionError"
          :id="dialogActionErrorId"
          data-testid="learn-replacement-recovery-dialog-action-error"
          role="alert"
          class="flex shrink-0 items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm leading-6 text-foreground forced-colors:border-current"
        >
          <CircleAlert class="mt-1 size-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>{{ visibleActionError }}</span>
        </p>

        <div
          role="region"
          :aria-labelledby="dialogTitleId"
          tabindex="0"
          data-testid="learn-replacement-recovery-dialog-list"
          :class="`min-h-0 flex-1 overflow-y-auto border-y border-border ${focusRingClass}`"
        >
          <ol class="divide-y divide-border">
            <li
              v-for="(blocker, index) in viewModel.blockers"
              :key="blocker.key"
              :data-testid="`learn-replacement-recovery-item-${index}`"
              :data-blocker-kind="blocker.kind"
              :data-blocker-lead="index === viewModel.leadIndex ? 'true' : 'false'"
              class="py-4"
            >
              <div class="flex flex-wrap items-start gap-x-3 gap-y-3">
                <span class="mt-0.5 shrink-0">
                  <LoaderCircle
                    v-if="blocker.kind === 'pending_result'"
                    class="size-5 shrink-0 animate-spin text-[var(--learn-attention)] motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  <CircleDashed
                    v-else-if="blocker.kind === 'open_session'"
                    class="size-5 shrink-0 text-[var(--learn-attention)]"
                    aria-hidden="true"
                  />
                  <CalendarClock
                    v-else-if="blocker.kind === 'booked_check'"
                    class="size-5 shrink-0 text-[var(--learn-attention)]"
                    aria-hidden="true"
                  />
                  <CircleAlert
                    v-else
                    class="size-5 shrink-0 text-[var(--learn-attention)]"
                    aria-hidden="true"
                  />
                </span>

                <div class="min-w-0 flex-1 basis-48">
                  <p class="break-words text-[15px] font-medium text-foreground">
                    {{ blocker.listTitle }}
                  </p>
                  <p class="mt-1 break-words text-sm leading-6 text-foreground">
                    <template v-if="index === viewModel.leadIndex">
                      Up next. {{ blocker.listStatusLine }}
                    </template>
                    <template v-else>
                      {{ blocker.listStatusLine }}
                    </template>
                  </p>
                </div>

                <div
                  v-if="blocker.actionKind && blocker.listActionLabel"
                  class="flex w-full flex-wrap items-center gap-2 pl-8 sm:w-auto sm:pl-0"
                >
                  <button
                    type="button"
                    :data-testid="`learn-replacement-recovery-item-action-${index}`"
                    :disabled="!isOnline || isBusy"
                    :aria-describedby="dialogRowActionDescribedBy"
                    :class="index === viewModel.leadIndex
                      ? `${primaryButtonClass} px-4`
                      : `${outlineButtonClass} px-4`"
                    @click="handleBlockerRowAction(blocker, index)"
                  >
                    <LoaderCircle
                      v-if="activeActionKey === `row:${blocker.key}`"
                      class="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    <span>{{ activeActionKey === `row:${blocker.key}` ? busyLabelFor(blocker.actionKind, blocker.listActionLabel) : blocker.listActionLabel }}</span>
                  </button>
                </div>
              </div>
            </li>
          </ol>
        </div>

        <div class="flex shrink-0 justify-end">
          <button
            type="button"
            data-testid="learn-replacement-recovery-dialog-done"
            :class="outlineButtonClass"
            @click="closeSeeAll(true)"
          >
            Done
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
