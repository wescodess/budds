<script setup lang="ts">
import {
  FALSE_MASTERY_NEXT_DELAYED_VERSION, LEARN_REPORT_PUBLICATION_POLICY_VERSION, LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION,
  LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION, LEARN_V2_MEASUREMENT_REPORT_VERSION, LEARN_V2_REPORT_SENSITIVITY_POLICY_VERSION, VERIFIED_LEARNING_GAIN_VERSION,
} from '#shared/learn-v2-measurement-report'
import { entryPoints, formatTimeRange, shortDigest, type ReportCell, type ViewGrant, type SealedManifest } from './model'

const { manifest, grant, cells } = defineProps<{ manifest: SealedManifest | null, grant: ViewGrant | null, cells: ReportCell[] }>()

const rows = computed(() => {
  const scope = manifest?.query ?? grant
  const points = entryPoints(cells)
  const provenance = manifest?.provenance
  return [
    ...(scope ? [['Cohort', scope.cohortVersion], ['Epoch', scope.epoch], ['Protocol', scope.protocolVersion]] : [['Protocol', 'not frozen']]),
    ...(points.today.length ? [['Today entry point', points.today.join(', ')]] : []),
    ...(points.canvas.length ? [['Canvas entry point', points.canvas.join(', ')]] : []),
    ['Report output', LEARN_V2_MEASUREMENT_REPORT_VERSION],
    ['Gain definition', VERIFIED_LEARNING_GAIN_VERSION],
    ['False mastery definition', FALSE_MASTERY_NEXT_DELAYED_VERSION],
    ['Query', manifest?.query.version ?? LEARN_V2_MEASUREMENT_REPORT_QUERY_VERSION],
    ['Source', provenance?.sourceVersion ?? LEARN_V2_MEASUREMENT_REPORT_SOURCE_VERSION],
    ...(provenance ? [['Computation', provenance.codeVersion], ['Adapter', provenance.adapterVersion]] : []),
    ['Publication rule', provenance?.publicationPolicyVersion ?? LEARN_REPORT_PUBLICATION_POLICY_VERSION],
    ['Flag sensitivity', LEARN_V2_REPORT_SENSITIVITY_POLICY_VERSION],
    ...(provenance ? [
      ['Input digest', shortDigest(provenance.inputDigest), provenance.inputDigest],
      ['Roster digest', shortDigest(provenance.rosterDigest), provenance.rosterDigest],
      ['Bootstrap seed', `${shortDigest(provenance.bootstrapSeed)}, ${provenance.bootstrapReplicates.toLocaleString('en-GB')} replicates`, provenance.bootstrapSeed],
      ['Extraction', formatTimeRange(provenance.extractionStartedAt, provenance.extractionEndedAt)],
      ['Source coverage', provenance.sourceCoverage],
      ['Evidence provenance', manifest?.syntheticEvidence === true ? 'synthetic' : manifest?.syntheticEvidence === false ? 'live' : 'unknown'],
    ] : []),
  ] as [string, string, string?][]
})
</script>

<template>
  <section class="space-y-3 rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="baseline-versions-heading" data-testid="baseline-versions">
    <h2 id="baseline-versions-heading" class="text-sm font-medium">Frozen versions and provenance</h2>
    <dl class="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-4">
      <div v-for="[label, value, full] in rows" :key="label" class="min-w-0">
        <dt class="font-inter text-xs font-medium text-muted-foreground">{{ label }}</dt>
        <dd class="break-words font-inter text-xs font-medium text-foreground" :title="full">{{ value }}</dd>
      </div>
    </dl>
  </section>
</template>
