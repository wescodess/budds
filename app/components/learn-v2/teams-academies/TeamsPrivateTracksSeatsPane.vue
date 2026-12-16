<script setup lang="ts">
import { Plus, ShieldCheck } from '@lucide/vue'
import type { OrgPrivateTrackSummary, OrgScimSeatGroupSummary } from '~/composables/useLearnM5TeamsAcademies'

// All boolean props are strictly required (G-08).
defineProps<{
  checkingAccess: boolean; createTrackDisabled: boolean; adjustSeatsDisabled: boolean; canReadSeats: boolean; tracksCapabilityEnabled: boolean
  tracks: readonly OrgPrivateTrackSummary[]; seatGroups: readonly OrgScimSeatGroupSummary[]
  activeSeatCount: number; seatLimit: number; openSeatCount: number; activeMonthlyCostLabel: string; poolMonthlyCostLabel: string
}>()
const emit = defineEmits<{ 'create-track': []; 'edit-track': [trackId: string]; 'adjust-seats': [] }>()
const ring = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--learn-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-background'
const trackStatusLabel = (t: OrgPrivateTrackSummary): string => (t.status === 'pilot_suppressed' ? 'Pilot · #564 k < 5' : t.status === 'draft' ? 'Draft' : 'Published')
</script>

<template>
  <div data-testid="teams-pane-tracks" class="flex min-w-0 flex-col gap-5">
    <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-border pb-4">
      <div class="flex min-w-0 flex-[1_1_260px] flex-col gap-1">
        <span class="font-inter text-xs font-medium text-muted-foreground">Org curriculum &amp; seats · $29/seat/mo</span>
        <h2 class="font-dm-sans text-[22px] font-bold leading-snug tracking-tight text-foreground break-words [overflow-wrap:anywhere]">Private tracks &amp; seat allocation</h2>
      </div>
      <button type="button" data-testid="teams-create-track-cta" :disabled="createTrackDisabled" :aria-disabled="createTrackDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-2xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('create-track')">
        <Plus class="size-4 shrink-0" aria-hidden="true" /><span>New private track</span>
      </button>
    </header>

    <div class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4">
      <div>
        <h3 class="font-dm-sans text-[15px] font-semibold text-foreground">Organization-authored private tracks</h3>
        <p class="font-inter text-xs font-medium text-muted-foreground">Private tracks stay scoped to active org seats and respect canonical rights withdrawal. Zero individual learner study rows appear here.</p>
      </div>
      <div v-if="!tracksCapabilityEnabled" class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">Organization private tracks capability is currently disabled.</div>
      <div v-else-if="tracks.length === 0" class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">No private tracks authored yet. Build on internal RFCs, engineering handbooks, or verified OER sources.</div>
      <div v-else class="flex flex-col">
        <div v-for="track in tracks" :key="track.trackId" :data-testid="`teams-private-track-${track.trackId}`" class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0">
          <div class="min-w-0 flex-[1_1_260px]">
            <p class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ track.title }}</p>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]"><span class="font-mono text-foreground">{{ track.slug }}</span> · {{ track.groundingLabel }} · {{ track.conceptCount }} {{ track.conceptCount === 1 ? 'concept' : 'concepts' }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <span class="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium text-foreground"><span :class="`size-[7px] shrink-0 rounded-full ${track.cohortSuppressed || track.status !== 'published' ? 'bg-muted-foreground' : 'bg-green-700 dark:bg-green-400'}`" aria-hidden="true" /><span>{{ trackStatusLabel(track) }}</span></span>
            <button type="button" :data-testid="`teams-edit-track-${track.trackId}`" :disabled="createTrackDisabled" :aria-disabled="createTrackDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('edit-track', track.trackId)">Edit track</button>
          </div>
        </div>
      </div>
    </div>

    <div class="flex min-w-0 flex-col gap-3.5 rounded-xl border border-border bg-card p-4">
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="min-w-0 flex-1">
          <h3 class="font-dm-sans text-[15px] font-semibold text-foreground">Seat allocation &amp; SCIM provisioning groups</h3>
          <p data-testid="teams-seat-summary-line" class="font-inter text-xs font-medium tabular-nums text-muted-foreground">{{ canReadSeats ? `${activeSeatCount} / ${seatLimit} seats assigned · ${openSeatCount} open ${openSeatCount === 1 ? 'seat' : 'seats'} · $29/seat/mo (${poolMonthlyCostLabel} pool · ${activeMonthlyCostLabel} active)` : `${activeSeatCount} / ${seatLimit} seats assigned · Billing management requires org admin access` }}</p>
        </div>
        <button type="button" data-testid="teams-adjust-seats-cta" :disabled="adjustSeatsDisabled" :aria-disabled="adjustSeatsDisabled ? 'true' : undefined" :class="`inline-flex min-h-11 min-w-11 items-center justify-center rounded-2xl border border-input bg-transparent px-3.5 py-2 text-[13px] font-medium text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50 ${ring}`" @click="emit('adjust-seats')">Adjust seat count</button>
      </div>
      <div v-if="!canReadSeats" data-testid="teams-seat-groups-admin-notice" class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">SCIM provisioning groups and seat billing administration require organization admin role.</div>
      <div v-else-if="seatGroups.length === 0" class="rounded-lg border border-border bg-background px-3.5 py-3 font-inter text-xs font-medium text-muted-foreground">No SCIM provisioning groups synced yet.</div>
      <div v-else class="flex flex-col">
        <div v-for="group in seatGroups" :key="group.groupId" :data-testid="`teams-seat-group-${group.groupId}`" class="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2.5 border-t border-border py-3 first:border-t-0 first:pt-0 last:pb-0">
          <div class="min-w-0 flex-[1_1_260px]">
            <p class="text-sm font-medium text-foreground break-words [overflow-wrap:anywhere]">{{ group.name }}</p>
            <p class="font-inter text-xs font-medium text-muted-foreground break-words [overflow-wrap:anywhere]"><span class="font-mono text-foreground">{{ group.scimGroupKey }}</span> · {{ group.assignedTrackCount }} assigned {{ group.assignedTrackCount === 1 ? 'track' : 'tracks' }} · {{ group.note }}</p>
          </div>
          <span class="inline-flex items-center rounded-lg border border-border bg-background px-2.5 py-1 font-inter text-xs font-medium tabular-nums text-foreground">{{ group.assignedSeatCount }} {{ group.assignedSeatCount === 1 ? 'seat' : 'seats' }}</span>
        </div>
      </div>
      <div class="flex flex-col gap-1.5 rounded-lg border border-border bg-background px-3.5 py-3">
        <div class="flex items-center gap-2"><ShieldCheck class="size-4 shrink-0 text-green-700 dark:text-green-400" aria-hidden="true" /><span class="font-inter text-xs font-medium text-foreground">Org vs. personal mastery portability on offboarding</span></div>
        <p class="font-inter text-xs font-medium text-muted-foreground">Removing a seat or deprovisioning a member via SCIM immediately revokes access to org-owned private tracks and org BYOK routing, while the learner's personal study history, FSRS schedules, and personal mastery stay intact and portable in their own Budds account.</p>
      </div>
    </div>
  </div>
</template>
