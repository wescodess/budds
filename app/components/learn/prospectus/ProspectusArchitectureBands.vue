<script setup lang="ts">
import { Shield } from '@lucide/vue'
import {
  PROSPECTUS_AUTHORITY_STATEMENT,
  PROSPECTUS_HARNESS_LANES,
  PROSPECTUS_MODALITIES,
  PROSPECTUS_TAG_CHIP,
} from '~/utils/learn-m3-prospectus'
</script>

<template>
  <div>
    <section
      id="harness-section"
      aria-labelledby="harness-heading"
      data-testid="prospectus-modality-section"
      class="border-b border-border py-7 sm:py-9"
    >
      <div class="mx-auto w-full max-w-[1120px] px-3.5 sm:px-6">
        <div class="mb-6">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            One unified harness, not five separate apps
          </p>
          <h2
            id="harness-heading"
            class="mt-1 break-words text-2xl font-bold leading-tight tracking-tight text-foreground"
          >
            Every Budds surface feeds the same capability map.
          </h2>
        </div>

        <div class="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          <div
            v-for="modality in PROSPECTUS_MODALITIES"
            :key="modality.id"
            :data-testid="`prospectus-modality-${modality.id}`"
            class="flex min-w-0 flex-col gap-1.5 border-t border-input pt-3.5"
          >
            <span class="font-inter text-xs font-medium text-muted-foreground">
              {{ modality.eyebrow }}
            </span>
            <h3 class="text-[15px] font-semibold leading-snug text-foreground">
              {{ modality.title }}
            </h3>
            <p class="break-words text-sm text-muted-foreground">
              {{ modality.description }}
            </p>
          </div>
        </div>
      </div>
    </section>

    <section
      id="lanes-section"
      aria-labelledby="lanes-heading"
      data-testid="prospectus-lanes-section"
      class="border-b border-border py-9 sm:py-13"
    >
      <div class="mx-auto w-full max-w-[1120px] px-3.5 sm:px-6">
        <div class="mb-6">
          <p class="font-inter text-xs font-medium text-muted-foreground">
            4-lane AI architecture
          </p>
          <h2
            id="lanes-heading"
            class="mt-1 break-words text-2xl font-bold leading-tight tracking-tight text-foreground"
          >
            Bring your own AI — or start on built-in open-weight defaults.
          </h2>
          <p class="mt-1.5 max-w-[60ch] break-words text-sm text-muted-foreground">
            Raw tokens get cheaper every quarter. Use Budds’ built-in open-weight models at $0 setup, or plug in your existing ChatGPT, Claude, local CLI, or OpenRouter setup without paying twice for AI.
          </p>
        </div>

        <div class="overflow-hidden rounded-xl border border-border bg-card">
          <div class="grid grid-cols-1 lg:grid-cols-2">
            <div
              v-for="(laneCard, index) in PROSPECTUS_HARNESS_LANES"
              :key="laneCard.lane"
              :data-testid="`prospectus-lane-${laneCard.lane}`"
              class="flex min-w-0 flex-col gap-2 border-b border-border p-5"
              :class="[
                index % 2 === 0 ? 'lg:border-r lg:border-border' : '',
                index >= PROSPECTUS_HARNESS_LANES.length - 2 ? 'lg:border-b-0' : '',
                index === PROSPECTUS_HARNESS_LANES.length - 1 ? 'border-b-0' : '',
              ]"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="font-inter text-xs font-medium text-muted-foreground">
                  {{ laneCard.indexLabel }}
                </span>
                <span :class="PROSPECTUS_TAG_CHIP">
                  {{ laneCard.availabilityTag }}
                </span>
              </div>
              <h3 class="text-base font-semibold text-foreground">
                {{ laneCard.title }}
              </h3>
              <p class="break-words text-sm text-muted-foreground">
                {{ laneCard.description }}
              </p>
              <p class="mt-1 break-words font-mono text-[13px] leading-[1.54] text-muted-foreground">
                {{ laneCard.technicalNote }}
              </p>
            </div>
          </div>

          <div
            data-testid="prospectus-authority-bar"
            class="flex items-start gap-3 border-t border-border border-l-[3px] border-l-primary bg-background px-5 py-3.5"
          >
            <Shield class="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <p class="min-w-0 flex-1 break-words text-sm text-foreground">
              <strong class="font-semibold">Server-authoritative harness:</strong>
              {{ PROSPECTUS_AUTHORITY_STATEMENT }}
            </p>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
