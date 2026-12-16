import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  COMPETENCE_LINK_ISSUER,
  COMPETENCE_LINK_SCHEMA_VERSION,
  LEARN_M5_CAPSTONE_CAPABILITIES,
  LEARN_M5_CAPSTONE_CONTRACT_VERSION,
  LEARN_M5_CAPSTONE_MODE,
  buildCompetenceVerificationUrl,
  computeEvidenceCommitmentDigest,
  generateCompetenceSigningKeyPair,
  signCompetenceCertificate,
  verifyCompetenceCertificate,
  type CapstoneDeliverableAttachment,
  type CapstoneLearnerDefenseSummary,
  type CapstoneLifecycleState,
  type CapstoneLocalLabSummary,
  type CapstoneWithdrawalAuthority,
  type PublicCompetenceVerificationProjection,
  type RecordLocalCapstoneOutcomeInput,
} from '~~/shared/learn-m5-capstones'
import CapstoneQuietVoidFolio from '~/components/learn-v2/capstones/CapstoneQuietVoidFolio.vue'
import {
  LEARN_M5_CAPSTONE_UI_ENABLED,
  useLearnM5Capstones,
  type CapstoneBridgeMetaInput,
  type CapstonePrerequisiteItemInput,
  type CapstoneStation,
  type CapstoneWriteupSummaryInput,
  type LearnM5CapstoneCapabilityFlags,
} from '~/composables/useLearnM5Capstones'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const BASE_NOW_MS = 1_765_800_000_000
const COMMIT_SHA = '9f4c2a8e1b0d7c3f4a19e2d8b6c5a4f3e2d1c0b9'
const DELIVERABLE_SHA256 = '7d3a91c4e802f6b19a03d7e4c5128a6b0f9e4d3c2b1a0987654321fedcbab51f'
const MANIFEST_SHA256 = '1b84e2c9a701d5f3e8c2b4a6901d3e5f7a9c1b3d5e7f9a1c3b5d7e9f1a3c2d8e'
const STDOUT_SHA256 = '2c95f3d0b812e6a4f9d3c5b7012e4f6a8b0d2c4e6f8a0b2d4c6e8f0a2b4d3e9f'
const RUBRIC_SHA256 = '3d06a4e1c923f7b5a0e4d6c8123f5a7b9c1e3d5f7a9b1c3e5d7f9a1b3c5e4f0a'
const SOURCE_SHA256 = '4e17b5f2da34a8c6b1f5e7d9234a6b8cad2f4e6a8b0c2d4f6e8a0b2c4d6f5a1b'
const SOURCE_URL_1 = 'https://raft.github.io/raft.pdf'
const SOURCE_URL_2 = 'https://dataintensive.net/chapters/consensus'
const CREDENTIAL_REF = 'cred_9k7x2m4q8p1w6n3v8t5y'
const CAPABILITY_LABEL = 'Applied Distributed Storage · Raft Consensus & WAL Durability'
const MILESTONE_TITLE = 'Milestone 3 · Consensus & Crash Recovery'

function buildDeliverable(overrides: Partial<CapstoneDeliverableAttachment> = {}): CapstoneDeliverableAttachment {
  return {
    mode: LEARN_M5_CAPSTONE_MODE,
    capstoneId: 'cap-raft-wal',
    ownerKey: 'usr_owner_demo',
    milestoneId: 'ms-raft-consensus',
    objectiveId: 'obj-raft-wal',
    kind: 'github_repo',
    title: 'Fault-Tolerant Raft Log Replication & Write-Ahead Storage Engine',
    summary: 'Implements leader append pipeline, CRC32-framed WAL segments, and snapshot truncation across 3-node simulated partitions.',
    artifactUrl: 'https://github.com/learner-lab/raft-wal-engine',
    revisionPinKind: 'git_commit_sha',
    artifactRevision: COMMIT_SHA,
    deliverableSha256: DELIVERABLE_SHA256,
    attachedAtMs: BASE_NOW_MS - 3_600_000,
    ...overrides,
  }
}

function buildWriteup(): CapstoneWriteupSummaryInput {
  return {
    filename: 'raft-wal-tradeoffs-memo.md',
    wordCountLabel: '1,420 words',
    updatedAtLabel: 'Dec 14, 2026 · 20:15 UTC',
    excerpt: 'Batched fsync per append group cuts write amplification by 4.1x while preserving majority durability before commit index advancement.',
  }
}

function buildLocalLabSummary(overrides: Partial<CapstoneLocalLabSummary> = {}): CapstoneLocalLabSummary {
  return {
    contractVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    lane: 'budds_bridge',
    ownerKey: 'usr_owner_demo',
    capstoneId: 'cap-raft-wal',
    objectiveId: 'obj-raft-wal',
    artifactRevision: COMMIT_SHA,
    approvedTestManifestDigest: MANIFEST_SHA256,
    assessmentRevision: 1,
    idempotencyKey: 'bridge_run_raft_001',
    runner: 'typescript',
    passedCount: 14,
    failedCount: 0,
    stdoutSha256: STDOUT_SHA256,
    diffStats: { filesChanged: 11, insertions: 428, deletions: 62 },
    executedAtMs: BASE_NOW_MS - 120_000,
    signedAtMs: BASE_NOW_MS - 115_000,
    expiresAtMs: BASE_NOW_MS + 600_000,
    signature: `sig_${'a'.repeat(48)}`,
    ...overrides,
  }
}

function buildLocalOutcomeInput(): RecordLocalCapstoneOutcomeInput {
  return {
    currentState: 'artifact_attached',
    expectedOwnerKey: 'usr_owner_demo',
    expectedCapstoneId: 'cap-raft-wal',
    expectedObjectiveId: 'obj-raft-wal',
    expectedArtifactRevision: COMMIT_SHA,
    expectedApprovedTestManifestDigest: MANIFEST_SHA256,
    expectedAssessmentRevision: 1,
    nowMs: BASE_NOW_MS,
    bridgeSignatureVerified: true,
    localLabSummary: buildLocalLabSummary(),
  }
}

function buildBridgeMeta(): CapstoneBridgeMetaInput {
  return {
    workstationLabel: 'MacBook-Pro-M4.local',
    bridgeVersion: 'budds-bridge v0.9.4 (MIT)',
    commandLabel: 'npx budds-bridge run raft-chaos-suite --commit 9f4c2a8e',
  }
}

function buildPrerequisites(overrides: Partial<CapstonePrerequisiteItemInput>[] = []): CapstonePrerequisiteItemInput[] {
  const base: CapstonePrerequisiteItemInput[] = [
    { objectiveId: 'obj-quorum', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Quorum leader election & split-vote recovery', spanLabel: '38 days · 3 spaced checks', citationIndex: 1 },
    { objectiveId: 'obj-compaction', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Log compaction & snapshot installation', spanLabel: '34 days · 3 spaced checks', citationIndex: 1 },
    { objectiveId: 'obj-read-leases', rung: 'retained', liveReadiness: true, evidenceAvailability: 'available', label: 'Linearizable read leases under network partition', spanLabel: '31 days · 3 spaced checks', citationIndex: 2 },
  ]
  return base.map((item, idx) => ({ ...item, ...(overrides[idx] ?? {}) }))
}

function buildSealedDefense(overrides: Partial<CapstoneLearnerDefenseSummary> = {}): CapstoneLearnerDefenseSummary {
  return {
    capstoneId: 'cap-raft-wal',
    objectiveId: 'obj-raft-wal',
    artifactRevisionId: COMMIT_SHA,
    deliverableSha256: DELIVERABLE_SHA256,
    sealedAt: BASE_NOW_MS - 1_800_000,
    passed: true,
    authoritative: true,
    scoringStatus: 'scored',
    assistanceState: 'unassisted',
    provenanceTier: 'T0',
    t0EvidenceChainValid: true,
    scoredAtMs: BASE_NOW_MS - 900_000,
    ...overrides,
  }
}

async function buildVerifiedPublicProjection(): Promise<PublicCompetenceVerificationProjection> {
  const pair = await generateCompetenceSigningKeyPair()
  const commitment = computeEvidenceCommitmentDigest({
    policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
    capstoneId: 'cap-raft-wal',
    milestoneId: 'ms-raft-consensus',
    artifactRevision: COMMIT_SHA,
    defenseSubmissionId: 'sub-defense-901',
    defenseAttemptId: 'att-defense-901',
    defenseCaseId: 'srv_case_raft_01',
    prerequisiteObjectiveIds: ['obj-quorum', 'obj-compaction', 'obj-read-leases'],
    sourceSnapshotDigests: [SOURCE_SHA256],
  })
  const envelope = await signCompetenceCertificate(
    {
      schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
      issuer: COMPETENCE_LINK_ISSUER,
      credentialRef: CREDENTIAL_REF,
      keyId: 'budds-ed25519-2026-q4',
      capabilityLabel: CAPABILITY_LABEL,
      milestoneTitle: MILESTONE_TITLE,
      awardedAt: BASE_NOW_MS - 600_000,
      issuedAt: BASE_NOW_MS - 300_000,
      expiresAt: BASE_NOW_MS + 365 * 86_400_000,
      policyVersion: LEARN_M5_CAPSTONE_CONTRACT_VERSION,
      evidenceCommitmentDigest: commitment,
    },
    {
      keyId: 'budds-ed25519-2026-q4',
      privateKey: pair.privateKey,
      approvedLabels: { capabilityLabel: CAPABILITY_LABEL, milestoneTitle: MILESTONE_TITLE },
    },
  )
  return verifyCompetenceCertificate(envelope, {
    keyRegistry: [{ keyId: 'budds-ed25519-2026-q4', algorithm: 'Ed25519', status: 'active', publicKeyJwk: pair.publicKeyJwk }],
    withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
    nowMs: BASE_NOW_MS,
    ownerDeleted: false,
    revocationState: 'active',
    previouslyRevokedOrWithdrawn: false,
    phaseELadderReady: true,
    allPrerequisitesRetained: true,
    backingSourceUrls: [SOURCE_URL_1, SOURCE_URL_2],
    approvedLabels: { capabilityLabel: CAPABILITY_LABEL, milestoneTitle: MILESTONE_TITLE },
  })
}

function mountFolio(overrides: Partial<{
  enabled: boolean
  checkingAccess: boolean
  showBackAction: boolean
  linkConsentEnabled: boolean
  previouslyRevokedOrWithdrawn: boolean
  capabilities: LearnM5CapstoneCapabilityFlags | null
  lifecycleState: CapstoneLifecycleState | null
  subjectTitle: string | null
  milestoneTitle: string | null
  capstoneTitle: string | null
  capabilityLabel: string | null
  deliverable: unknown
  writeup: CapstoneWriteupSummaryInput | null
  localLabSummary: unknown
  localOutcomeInput: RecordLocalCapstoneOutcomeInput | null
  localBridgeMeta: CapstoneBridgeMetaInput | null
  prerequisites: readonly CapstonePrerequisiteItemInput[] | null
  sealedDefense: unknown
  publicVerification: unknown
  withdrawalAuthority: CapstoneWithdrawalAuthority | unknown
  backingSourceUrls: readonly string[] | null
  revocationState: 'active' | 'revoked' | null
  heldOutTexts: readonly string[] | null
  nowMs: number
  initialStation: CapstoneStation
}> = {}) {
  return mount(CapstoneQuietVoidFolio, {
    attachTo: document.body,
    props: {
      enabled: overrides.enabled ?? true,
      checkingAccess: overrides.checkingAccess ?? false,
      showBackAction: overrides.showBackAction ?? true,
      linkConsentEnabled: overrides.linkConsentEnabled ?? false,
      previouslyRevokedOrWithdrawn: overrides.previouslyRevokedOrWithdrawn ?? false,
      capabilities: overrides.capabilities ?? null,
      lifecycleState: overrides.lifecycleState !== undefined ? overrides.lifecycleState : 'local_outcome_recorded',
      subjectTitle: overrides.subjectTitle !== undefined ? overrides.subjectTitle : 'Distributed Systems & Storage Engines',
      milestoneTitle: overrides.milestoneTitle !== undefined ? overrides.milestoneTitle : MILESTONE_TITLE,
      capstoneTitle: overrides.capstoneTitle !== undefined ? overrides.capstoneTitle : 'Fault-Tolerant Raft Log Replication & Write-Ahead Storage Engine',
      capabilityLabel: overrides.capabilityLabel !== undefined ? overrides.capabilityLabel : CAPABILITY_LABEL,
      deliverable: overrides.deliverable !== undefined ? overrides.deliverable : buildDeliverable(),
      writeup: overrides.writeup !== undefined ? overrides.writeup : buildWriteup(),
      localLabSummary: overrides.localLabSummary !== undefined ? overrides.localLabSummary : buildLocalLabSummary(),
      localOutcomeInput: overrides.localOutcomeInput !== undefined ? overrides.localOutcomeInput : buildLocalOutcomeInput(),
      localBridgeMeta: overrides.localBridgeMeta !== undefined ? overrides.localBridgeMeta : buildBridgeMeta(),
      prerequisites: overrides.prerequisites !== undefined ? overrides.prerequisites : buildPrerequisites(),
      sealedDefense: overrides.sealedDefense !== undefined ? overrides.sealedDefense : null,
      publicVerification: overrides.publicVerification !== undefined ? overrides.publicVerification : null,
      withdrawalAuthority: 'withdrawalAuthority' in overrides ? overrides.withdrawalAuthority : { status: 'complete', withdrawnCanonicalUrls: [] },
      backingSourceUrls: 'backingSourceUrls' in overrides ? (overrides.backingSourceUrls ?? null) : [SOURCE_URL_1, SOURCE_URL_2],
      revocationState: overrides.revocationState ?? 'active',
      heldOutTexts: overrides.heldOutTexts ?? null,
      nowMs: 'nowMs' in overrides ? overrides.nowMs : BASE_NOW_MS,
      initialStation: overrides.initialStation,
    },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('M5-01B-UI Applied Capstones & Verifiable Competence Portfolio (Quiet Capstone Folio)', () => {
  describe('Default-off capability gate, static guardrails, line budget & CI env parity (G-02 / G-07 / G-08)', () => {
    it('fails closed by default under LEARN_M5_CAPSTONE_CAPABILITIES and synchronously wipes state on true -> false', () => {
      expect(LEARN_M5_CAPSTONE_CAPABILITIES).toEqual({
        appliedCapstones: false,
        bridgeLocalVerification: false,
        verifiableCompetenceLinks: false,
      })
      expect(LEARN_M5_CAPSTONE_UI_ENABLED).toBe(false)

      const defaultCtrl = useLearnM5Capstones({ checkingAccess: false })
      expect(defaultCtrl.isEnabled.value).toBe(false)
      expect(defaultCtrl.lifecycle.value).toBe('disabled')
      expect(defaultCtrl.requestAttachDeliverable()).toBe(false)

      const wrapperOff = mountFolio({ enabled: false })
      expect(wrapperOff.find('[data-testid="capstone-quiet-void-folio"]').exists()).toBe(false)
      expect(wrapperOff.findAll('button, section')).toHaveLength(0)

      const wrapperCapsOff = mountFolio({ enabled: true, capabilities: LEARN_M5_CAPSTONE_CAPABILITIES })
      expect(wrapperCapsOff.find('[data-testid="capstone-quiet-void-folio"]').exists()).toBe(false)

      // Synchronous true -> false flip wipes all hydrated state and bumps controllerEpoch
      const enabledRef = ref(true)
      const onAttach = vi.fn()
      const ctrl = useLearnM5Capstones({
        enabled: enabledRef,
        checkingAccess: false,
        deliverable: buildDeliverable(),
        localLabSummary: buildLocalLabSummary(),
        prerequisites: buildPrerequisites(),
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
        nowMs: BASE_NOW_MS,
        subjectTitle: 'Custom Distributed Track',
        onAttachDeliverable: onAttach,
      })
      expect(ctrl.lifecycle.value).toBe('bridge_recorded')
      expect(ctrl.stateFingerprint.value).toMatch(/^capfp_[0-9a-f]{32}$/)
      const prevEpoch = ctrl.controllerEpoch.value

      enabledRef.value = false
      expect(ctrl.lifecycle.value).toBe('disabled')
      expect(ctrl.state.value.deliverable).toBeNull()
      expect(ctrl.state.value.bridge).toBeNull()
      expect(ctrl.state.value.prerequisites).toHaveLength(0)
      expect(ctrl.stateFingerprint.value).toBe('')
      expect(ctrl.state.value.subjectTitle).not.toContain('Custom Distributed Track')
      expect(ctrl.controllerEpoch.value).toBeGreaterThan(prevEpoch)
      expect(ctrl.requestAttachDeliverable()).toBe(false)
      expect(onAttach).not.toHaveBeenCalled()
    })

    it('enforces granular sub-capabilities (bridgeLocalVerification and verifiableCompetenceLinks)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const wrapper = mountFolio({
        enabled: true,
        capabilities: { appliedCapstones: true, bridgeLocalVerification: false, verifiableCompetenceLinks: false },
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'apply',
      })
      expect(wrapper.vm.controller.state.value.bridge).toBeNull()
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(false)

      await wrapper.get('[data-testid="capstone-deliv-tab-bridge"]').trigger('click')
      expect(wrapper.get('[data-testid="capstone-deliv-bridge"]').text()).toContain('disabled')

      await wrapper.get('[data-testid="capstone-station-verify"]').trigger('click')
      expect(wrapper.get('[data-testid="capstone-consent-switch"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()
    })

    it('enforces zero optional boolean props, zero 100vh/100dvh, zero role=tablist, zero raw hex, zero <style>, zero Math.random, zero Convex imports, and <= 1,000 non-test lines', () => {
      const compDir = resolve(REPO_ROOT, 'app/components/learn-v2/capstones')
      const vueFiles = readdirSync(compDir).filter(f => f.endsWith('.vue')).sort().map(f => resolve(compDir, f))
      expect(vueFiles.length).toBeGreaterThanOrEqual(1)
      expect(vueFiles.length).toBeLessThanOrEqual(3)

      const composablePath = resolve(REPO_ROOT, 'app/composables/useLearnM5Capstones.ts')
      let totalLines = 0
      for (const filePath of [...vueFiles, composablePath]) {
        const source = readFileSync(filePath, 'utf8')
        totalLines += source.split('\n').length - (source.endsWith('\n') ? 1 : 0)
        const codeOnly = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '')
        expect(codeOnly, filePath).not.toMatch(/\bMath\s*\.\s*random\s*\(/u)
        expect(codeOnly, filePath).not.toMatch(/1_?765_?800_?000_?000/u)
        expect(source, filePath).not.toMatch(/#convex\/api|from\s+['"]~?\/?server\//u)
        if (filePath.endsWith('.vue')) {
          expect(source, filePath).not.toMatch(/\?\s*:\s*boolean\b/u)
          expect(source, filePath).not.toMatch(/100d?vh|min-h-screen|h-screen/u)
          expect(source, filePath).not.toMatch(/role=["']tablist["']/u)
          expect(source, filePath).not.toMatch(/<style\b/iu)
          expect(source, filePath).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/iu)
        }
      }
      expect(totalLines).toBeLessThanOrEqual(1_000)
    })

    it('runs cleanly under CI NUXT_PUBLIC_CONVEX_URL parity', () => {
      const prev = process.env.NUXT_PUBLIC_CONVEX_URL
      process.env.NUXT_PUBLIC_CONVEX_URL = ''
      try {
        const wrapper = mountFolio()
        expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('bridge_recorded')
      }
      finally {
        if (prev === undefined) delete process.env.NUXT_PUBLIC_CONVEX_URL
        else process.env.NUXT_PUBLIC_CONVEX_URL = prev
      }
    })
  })

  describe('All 5 authoritative lifecycle states & 3 stations (G-06)', () => {
    it('renders empty_unstarted state with Phase E Retained prerequisites and Attach CTA', async () => {
      const wrapper = mountFolio({
        lifecycleState: null,
        deliverable: null,
        writeup: null,
        localLabSummary: null,
        localOutcomeInput: null,
      })
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('empty_unstarted')
      expect(wrapper.get('[data-testid="capstone-empty-body"]').text()).toContain('No applied capstone started')
      expect(wrapper.get('[data-testid="capstone-prereq-pill"]').text()).toContain('3/3 Retained')
      expect(wrapper.findAll('[data-stage-status="pending"]')).toHaveLength(5)

      await wrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(wrapper.emitted('attach-deliverable')).toHaveLength(1)
    })

    it('renders bridge_recorded state with awardsMastery: false and NEVER self-awards without passed unassisted defense', async () => {
      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded', // adversarial attempt to award with local bridge only & no sealed defense
        sealedDefense: null,
      })
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('bridge_recorded')
      expect(wrapper.vm.controller.state.value.bridge?.awardsMastery).toBe(false)
      expect(wrapper.vm.controller.state.value.bridge?.outcome?.awardsMastery).toBe(false)
      expect(wrapper.get('[data-testid="capstone-bridge-boundary-banner"]').text()).toContain('awardsMastery: false')
      expect(wrapper.get('[data-testid="capstone-boundary-pill"]').text()).toContain('awardsMastery: false')
      expect(wrapper.findAll('[role="tablist"]')).toHaveLength(0)

      // Switch across all 3 deliverable evidence views
      await wrapper.get('[data-testid="capstone-deliv-tab-github"]').trigger('click')
      expect(wrapper.get('[data-testid="capstone-deliv-github"]').text()).toContain(COMMIT_SHA)
      await wrapper.get('[data-testid="capstone-deliv-tab-writeup"]').trigger('click')
      expect(wrapper.get('[data-testid="capstone-deliv-writeup"]').text()).toContain('raft-wal-tradeoffs-memo.md')
      await wrapper.get('[data-testid="capstone-deliv-tab-bridge"]').trigger('click')
      expect(wrapper.get('[data-testid="capstone-deliv-bridge"]').text()).toContain('14 of 14 local typescript tests observed')

      // Enter sealed defense handoff emits cleanly and moves to Station 2
      await wrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(wrapper.emitted('enter-defense-handoff')).toHaveLength(1)
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('defense')
    })

    it('renders defense_handoff state with Phase C Learn Standard #20 isolation rules and Begin CTA', async () => {
      const wrapper = mountFolio({ lifecycleState: 'defense_pending' })
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('defense_handoff')
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('defense')
      expect(wrapper.get('[data-testid="capstone-defense-isolation-strip"]').text()).toContain('Remote MCP paused')
      expect(wrapper.get('[data-testid="capstone-defense-isolation-strip"]').text()).toContain('Zero rubrics loaded')

      await wrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(wrapper.emitted('begin-sealed-defense')).toHaveLength(1)
    })

    it('renders awarded_verified state with real Ed25519 verified projection, copy/consent/revoke flows, and strict public allowlist', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      expect(verifiedProjection.verified).toBe(true)

      const writeText = vi.fn().mockResolvedValue(undefined)
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
      })

      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('awarded_verified')
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('verify')
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(true)
      expect(wrapper.get('[data-testid="capstone-opaque-url"]').text()).toBe(buildCompetenceVerificationUrl(CREDENTIAL_REF))

      // Public verifier sheet shows ONLY allowlisted fields (zero repo URL, zero writeup filename/excerpt, zero ownerKey)
      await wrapper.get('[data-testid="capstone-verify-sub-verifier"]').trigger('click')
      const verifierSheetText = wrapper.get('[data-testid="capstone-public-verifier-sheet"]').text()
      expect(verifierSheetText).toContain(CAPABILITY_LABEL)
      expect(verifierSheetText).toContain('3/3 Phase E Retained + sealed unassisted defense')
      expect(verifierSheetText).toContain('Shown to verifiers')
      expect(verifierSheetText).toContain('Strictly withheld')
      expect(verifierSheetText).not.toContain('usr_owner_demo')
      expect(verifierSheetText).not.toContain('raft-wal-engine')
      expect(verifierSheetText).not.toContain('raft-wal-tradeoffs-memo.md')
      expect(verifierSheetText).not.toContain('Batched fsync')

      // Copy opaque link works and announces safely
      await wrapper.get('[data-testid="capstone-verify-sub-owner"]').trigger('click')
      await wrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      await nextTick()
      expect(writeText).toHaveBeenCalledWith(buildCompetenceVerificationUrl(CREDENTIAL_REF))
      expect(wrapper.emitted('copy-link')?.[0]).toEqual([buildCompetenceVerificationUrl(CREDENTIAL_REF)])
      expect(wrapper.get('[data-testid="capstone-copied-status"]').text()).toContain('Zero PII')

      // Inline revoke confirmation retains keyboard focus cleanly across open -> cancel -> open -> confirm
      const openRevokeBtn = wrapper.get('[data-testid="capstone-open-revoke-btn"]')
      ;(openRevokeBtn.element as HTMLButtonElement).focus()
      await openRevokeBtn.trigger('click')
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-confirm-revoke-btn')

      await wrapper.get('[data-testid="capstone-cancel-revoke-btn"]').trigger('click')
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-open-revoke-btn')

      await wrapper.get('[data-testid="capstone-open-revoke-btn"]').trigger('click')
      await nextTick()
      await wrapper.get('[data-testid="capstone-confirm-revoke-btn"]').trigger('click')
      expect(wrapper.emitted('revoke-link')).toHaveLength(1)

      // Consent switch toggle emits requested change
      await wrapper.get('[data-testid="capstone-consent-switch"]').trigger('click')
      expect(wrapper.emitted('toggle-link-consent')?.[0]).toEqual([false])
    }, 15_000)

    it('handles owner revocation and canonical backing-source withdrawal fail-closed (G-01)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()

      // 1. Owner revocation fails closed on external verifier view and supports fresh reissuance
      const revokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        revocationState: 'revoked',
        linkConsentEnabled: true,
      })
      expect(revokedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(revokedWrapper.get('[data-testid="capstone-verifier-revoked-alert"]').attributes('role')).toBe('alert')
      const revokedVerifierText = revokedWrapper.get('[data-testid="capstone-public-verifier-sheet"]').text()
      expect(revokedVerifierText).not.toContain(CAPABILITY_LABEL)
      expect(revokedVerifierText).not.toContain(CREDENTIAL_REF)
      await revokedWrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(revokedWrapper.emitted('reissue-link')).toHaveLength(1)

      // 2. Live canonical rights withdrawal wipes ALL source-derived & private content and focuses alert heading
      const liveWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'apply',
      })
      ;(liveWrapper.get('[data-testid="capstone-station-apply"]').element as HTMLButtonElement).focus()
      await liveWrapper.setProps({
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [SOURCE_URL_1] },
      })
      await nextTick()
      expect(liveWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(liveWrapper.get('[data-testid="capstone-withdrawn-panel"]').attributes('role')).toBe('alert')
      const bodyText = liveWrapper.text()
      expect(bodyText).not.toContain('raft-wal-engine')
      expect(bodyText).not.toContain('raft-wal-tradeoffs-memo.md')
      expect(bodyText).not.toContain('Quorum leader election')
      expect(bodyText).not.toContain(CAPABILITY_LABEL)
      expect(liveWrapper.vm.controller.requestReissueLink()).toBe(false)
      expect(document.activeElement?.tagName).toBe('H2')
      expect(liveWrapper.get('[data-testid="capstone-withdrawn-panel"]').element.contains(document.activeElement)).toBe(true)

      // 3. Unavailable withdrawal authority also fails closed immediately
      const unavailableAuthWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        withdrawalAuthority: { status: 'unavailable', reason: 'registry_offline' },
      })
      expect(unavailableAuthWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(unavailableAuthWrapper.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
    }, 15_000)
  })

  describe('Pending access (checkingAccess), Learn Standard #20 isolation & stress resilience (G-03 / G-06 / G-08)', () => {
    it('strictly disables all gated CTAs while checkingAccess === true and discards stale async clipboard completions', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const wrapper = mountFolio({
        checkingAccess: true,
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
      })

      expect(wrapper.get('[data-testid="capstone-checking-access-banner"]').attributes('role')).toBe('status')
      expect(wrapper.get('[data-testid="capstone-checking-access-banner"]').attributes('aria-live')).toBe('polite')
      expect(wrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="capstone-dock-primary"]').attributes('aria-disabled')).toBe('true')
      expect(wrapper.get('[data-testid="capstone-back-button"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="capstone-consent-switch"]').attributes('disabled')).toBeDefined()
      expect(wrapper.get('[data-testid="capstone-consent-switch"]').attributes('aria-disabled')).toBe('true')

      // Programmatic calls are strictly blocked while checkingAccess === true
      expect(wrapper.vm.controller.requestToggleLinkConsent()).toBe(false)
      expect(wrapper.vm.controller.requestAttachDeliverable()).toBe(false)
      expect(await wrapper.vm.controller.copyOpaqueLink()).toBe(false)

      // Unlock access, start a slow clipboard write, then flip checkingAccess back to true before it resolves -> stale promise ignored!
      await wrapper.setProps({ checkingAccess: false })
      let resolveClip!: () => void
      const clipPromise = new Promise<void>((resolve) => { resolveClip = resolve })
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => clipPromise }, configurable: true })

      const dockBtn = wrapper.get('[data-testid="capstone-dock-primary"]').element as HTMLButtonElement
      dockBtn.focus()
      const copyTask = wrapper.vm.controller.copyOpaqueLink()
      await wrapper.setProps({ checkingAccess: true })
      await nextTick()
      // Focus moved cleanly to mainHeading instead of staying on a newly disabled button
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-heading')

      resolveClip()
      expect(await copyTask).toBe(false)
      expect(wrapper.vm.controller.copiedLink.value).toBe(false)
      expect(wrapper.emitted('copy-link')).toBeUndefined()
    }, 15_000)

    it('rejects Learn Standard #20 leakage, PII labels, non-allowlisted verifier fields, and invalid schemas fail-closed', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()

      // 1. #20 rubric phrase in writeup excerpt -> unavailable
      const rubricWrapper = mountFolio({
        writeup: { ...buildWriteup(), excerpt: 'Follow the grading rubric to earn full marks.' },
      })
      expect(rubricWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(rubricWrapper.text()).not.toContain('grading rubric')

      // 2. CJK #20 disclosure & held-out prompt text -> unavailable
      const cjkWrapper = mountFolio({ capstoneTitle: '分布式共识 标准答案 演练' })
      expect(cjkWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')

      const heldOutWrapper = mountFolio({
        heldOutTexts: ['CRC32-framed WAL segments'],
      })
      expect(heldOutWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')

      // 3. PII / email in public capabilityLabel -> privacy_violation
      const piiWrapper = mountFolio({ capabilityLabel: 'Verified for learner@example.com' })
      expect(piiWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('privacy_violation')

      // 4. Non-allowlisted extra field on publicVerification -> disclosure_rejected
      const leakyVerifierWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: { ...verifiedProjection, email: 'private@example.com' },
      })
      expect(leakyVerifierWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
      expect(leakyVerifierWrapper.text()).not.toContain('private@example.com')

      // 5. Malformed deliverable schema (non-hex commit SHA) -> invalid_envelope
      const invalidDeliverableWrapper = mountFolio({
        deliverable: { ...buildDeliverable(), artifactRevision: 'not-a-valid-commit-sha' },
      })
      expect(invalidDeliverableWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
    }, 15_000)

    it('survives rapid station/tab clicks and worst-case max-length (160-char) text without dropping state or throwing', async () => {
      const maxLenTitle = 'Distributed Consensus, Multi-Region Quorum Reconfiguration, Snapshot Compaction & Deterministic Crash-Recovery Write-Ahead Storage Engine Capstone (2026-Q4)'
      expect(maxLenTitle.length).toBeLessThanOrEqual(160)
      const wrapper = mountFolio({
        subjectTitle: 'Distributed Consensus, Multi-Region Replication & Deterministic Crash-Recovery Systems',
        milestoneTitle: 'Milestone 3 · Multi-Region Quorum Consensus, Snapshot Compaction & Crash Recovery',
        capstoneTitle: maxLenTitle,
        prerequisites: [],
      })

      for (let i = 0; i < 6; i++) {
        await wrapper.get('[data-testid="capstone-station-defense"]').trigger('click')
        await wrapper.get('[data-testid="capstone-station-verify"]').trigger('click')
        await wrapper.get('[data-testid="capstone-verify-sub-verifier"]').trigger('click')
        await wrapper.get('[data-testid="capstone-verify-sub-owner"]').trigger('click')
        await wrapper.get('[data-testid="capstone-station-apply"]').trigger('click')
        await wrapper.get('[data-testid="capstone-deliv-tab-github"]').trigger('click')
        await wrapper.get('[data-testid="capstone-deliv-tab-writeup"]').trigger('click')
        await wrapper.get('[data-testid="capstone-deliv-tab-bridge"]').trigger('click')
      }
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('apply')
      expect(wrapper.get('[data-testid="capstone-deliv-bridge"]').exists()).toBe(true)

      // Exceeding CAPSTONE_LIMITS.maxTitleLength (161 chars) fails closed cleanly
      const overMaxWrapper = mountFolio({ capstoneTitle: 'A'.repeat(161) })
      expect(overMaxWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
    })
  })

  describe('Stage 0 Pre-Review regression guards (G-01 / G-02 / G-03 / G-06 / G-08)', () => {
    it('wipes credentialRef, subjectTitle, and liveAnnouncement on withdrawal and fails closed on non-available prerequisite evidence (Stage 0 #1)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        subjectTitle: 'Custom Confidential Track',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'apply',
      })

      // Populate liveAnnouncement before withdrawal triggers
      await wrapper.get('[data-testid="capstone-station-verify"]').trigger('click')
      expect(wrapper.vm.controller.liveAnnouncement.value).not.toBe('')

      // Flip prerequisite evidenceAvailability to 'stale' (non-available)
      await wrapper.setProps({
        prerequisites: buildPrerequisites([{ evidenceAvailability: 'stale' }]),
      })
      await nextTick()

      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(wrapper.vm.controller.state.value.backingSourceWithdrawn).toBe(true)
      expect(wrapper.vm.controller.state.value.withdrawnSourceCount).toBe(1)
      expect(wrapper.vm.controller.state.value.subjectTitle).toBe('Applied Capstones')
      expect(wrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapper.get('[data-testid="capstone-live-region"]').text()).toBe('')
      expect(wrapper.text()).not.toContain('Custom Confidential Track')
      expect(wrapper.text()).not.toContain(CREDENTIAL_REF)

      // Also verify 'evidence_unavailable' fails closed with identical wipe
      const unavailWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        subjectTitle: 'Secret Track Beta',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        prerequisites: buildPrerequisites([{ evidenceAvailability: 'evidence_unavailable' }]),
      })
      expect(unavailWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(unavailWrapper.vm.controller.state.value.subjectTitle).toBe('Applied Capstones')
      expect(unavailWrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(unavailWrapper.text()).not.toContain('Secret Track Beta')
    }, 15_000)

    it('rejects malformed verified: true public verifier projections and future issuedAt fail-closed (Stage 0 #2)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const invalidCases: Array<[string, Record<string, unknown>]> = [
        ['empty capabilityLabel', { ...verifiedProjection, capabilityLabel: '' }],
        ['short/untrimmed capabilityLabel', { ...verifiedProjection, capabilityLabel: '  ab  ' }],
        ['over-max capabilityLabel', { ...verifiedProjection, capabilityLabel: 'A'.repeat(121) }],
        ['empty milestoneTitle', { ...verifiedProjection, milestoneTitle: '' }],
        ['untrimmed milestoneTitle', { ...verifiedProjection, milestoneTitle: ` ${MILESTONE_TITLE} ` }],
        ['over-max milestoneTitle', { ...verifiedProjection, milestoneTitle: 'M'.repeat(161) }],
        ['all-zero digest', { ...verifiedProjection, evidenceCommitmentDigest: '0'.repeat(64) }],
        ['invalid keyId', { ...verifiedProjection, keyId: 'INVALID_KEY!' }],
        ['reissuanceRequired: true', { ...verifiedProjection, reissuanceRequired: true }],
        ['non-verified reason', { ...verifiedProjection, reason: 'revoked' }],
      ]

      for (const [label, badProjection] of invalidCases) {
        const badWrapper = mountFolio({
          lifecycleState: 'capstone_awarded',
          sealedDefense: buildSealedDefense(),
          publicVerification: badProjection,
          linkConsentEnabled: true,
        })
        expect(badWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason'), label).toBe('invalid_envelope')
        badWrapper.unmount()
      }

      // Future issuedAt fails closed as credential_not_yet_valid with reissuanceRequired: false
      const futureWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          ...verifiedProjection,
          awardedAt: BASE_NOW_MS + 30_000,
          issuedAt: BASE_NOW_MS + 60_000,
          expiresAt: BASE_NOW_MS + 365 * 86_400_000,
        },
        linkConsentEnabled: true,
        nowMs: BASE_NOW_MS,
      })
      expect(futureWrapper.vm.controller.state.value.publicVerifier?.status).toBe('invalid')
      expect(futureWrapper.vm.controller.state.value.publicVerifier?.verified).toBe(false)
      expect(futureWrapper.vm.controller.state.value.publicVerifier?.reason).toBe('credential_not_yet_valid')
      expect(futureWrapper.vm.controller.state.value.publicVerifier?.reissuanceRequired).toBe(false)
      expect(futureWrapper.vm.controller.publicLinkActive.value).toBe(false)
    }, 15_000)

    it('increments controllerEpoch and discards in-flight clipboard copy across checkingAccess, linkConsentEnabled, and capabilities flips (Stage 0 #3)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const fullCaps: LearnM5CapstoneCapabilityFlags = { appliedCapstones: true, bridgeLocalVerification: true, verifiableCompetenceLinks: true }
      const flips: Array<{
        name: string
        offPatch: Record<string, unknown>
        onPatch: Record<string, unknown>
      }> = [
        { name: 'checkingAccess', offPatch: { checkingAccess: true }, onPatch: { checkingAccess: false } },
        { name: 'linkConsentEnabled', offPatch: { linkConsentEnabled: false }, onPatch: { linkConsentEnabled: true } },
        { name: 'capabilities', offPatch: { capabilities: { ...fullCaps, verifiableCompetenceLinks: false } }, onPatch: { capabilities: fullCaps } },
      ]

      for (const flip of flips) {
        const wrapper = mountFolio({
          lifecycleState: 'capstone_awarded',
          sealedDefense: buildSealedDefense(),
          publicVerification: verifiedProjection,
          linkConsentEnabled: true,
          capabilities: fullCaps,
          checkingAccess: false,
          initialStation: 'verify',
        })
        let resolveClip!: () => void
        const clipPromise = new Promise<void>((resolve) => { resolveClip = resolve })
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => clipPromise }, configurable: true })

        expect(wrapper.vm.controller.openRevokeConfirm()).toBe(true)
        expect(wrapper.vm.controller.confirmRevokeOpen.value).toBe(true)
        const epochBefore = wrapper.vm.controller.controllerEpoch.value
        const copyTask = wrapper.vm.controller.copyOpaqueLink()

        // Toggle off then back on BEFORE clipboard resolves -> epoch invalidates stale promise and resets confirmRevokeOpen
        await wrapper.setProps(flip.offPatch)
        expect(wrapper.vm.controller.controllerEpoch.value, `${flip.name} off`).toBeGreaterThan(epochBefore)
        expect(wrapper.vm.controller.confirmRevokeOpen.value, `${flip.name} confirm reset`).toBe(false)
        await wrapper.setProps(flip.onPatch)
        expect(wrapper.vm.controller.publicLinkActive.value, `${flip.name} restored`).toBe(true)

        resolveClip()
        expect(await copyTask, `${flip.name} stale copy`).toBe(false)
        expect(wrapper.vm.controller.copiedLink.value, `${flip.name} copiedLink`).toBe(false)
        expect(wrapper.emitted('copy-link'), `${flip.name} emit`).toBeUndefined()
        wrapper.unmount()
      }
    }, 15_000)

    it('retains keyboard focus on detached revoke buttons during checkingAccess, on live withdrawal from owner-revoked state, and guards rapid confirmRevokeOpen flips (Stage 0 #4)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()

      // 1. Focus on detached confirm-revoke button when checkingAccess flips false -> true -> moves to main heading
      const detachWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        checkingAccess: false,
        initialStation: 'verify',
      })
      await detachWrapper.get('[data-testid="capstone-open-revoke-btn"]').trigger('click')
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-confirm-revoke-btn')

      await detachWrapper.setProps({ checkingAccess: true })
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-heading')

      // 1b. Focus on detached open-revoke button when checkingAccess flips false -> true -> moves to main heading
      await detachWrapper.setProps({ checkingAccess: false })
      await nextTick()
      ;(detachWrapper.get('[data-testid="capstone-open-revoke-btn"]').element as HTMLButtonElement).focus()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-open-revoke-btn')
      await detachWrapper.setProps({ checkingAccess: true })
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-heading')

      // 2. Rapid open -> cancel -> re-open across prop updates guards stale confirmRevokeOpen watcher
      await detachWrapper.setProps({ checkingAccess: false })
      await nextTick()
      await detachWrapper.get('[data-testid="capstone-open-revoke-btn"]').trigger('click')
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-confirm-revoke-btn')
      detachWrapper.vm.controller.cancelRevokeConfirm()
      await nextTick()
      detachWrapper.vm.controller.openRevokeConfirm()
      await nextTick()
      await nextTick()
      expect(document.activeElement?.getAttribute('data-testid')).toBe('capstone-confirm-revoke-btn')
      detachWrapper.unmount()

      // 3. Live canonical withdrawal from already owner-revoked state moves focus to alert heading (not document.body)
      const ownerRevokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        revocationState: 'revoked',
        initialStation: 'verify',
      })
      ;(ownerRevokedWrapper.get('[data-testid="capstone-dock-primary"]').element as HTMLButtonElement).focus()
      expect(ownerRevokedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')

      await ownerRevokedWrapper.setProps({
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [SOURCE_URL_1] },
      })
      await nextTick()
      expect(document.activeElement?.tagName).toBe('H2')
      expect(ownerRevokedWrapper.get('[data-testid="capstone-withdrawn-panel"]').element.contains(document.activeElement)).toBe(true)
    }, 15_000)

    it('fails closed when budds-bridge localOutcomeInput is rejected by recordLocalCapstoneOutcome (Stage 0 #5)', () => {
      const rejectedSigWrapper = mountFolio({
        localOutcomeInput: { ...buildLocalOutcomeInput(), bridgeSignatureVerified: false },
      })
      expect(rejectedSigWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(rejectedSigWrapper.vm.controller.state.value.bridge).toBeNull()
      expect(rejectedSigWrapper.text()).not.toContain('Local bridge observation recorded')

      const expiredReceiptWrapper = mountFolio({
        localOutcomeInput: {
          ...buildLocalOutcomeInput(),
          localLabSummary: buildLocalLabSummary({ executedAtMs: BASE_NOW_MS - 600_000, signedAtMs: BASE_NOW_MS - 500_000, expiresAtMs: BASE_NOW_MS - 1_000 }),
        },
      })
      expect(expiredReceiptWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(expiredReceiptWrapper.vm.controller.state.value.bridge).toBeNull()
      expect(expiredReceiptWrapper.text()).not.toContain('Local bridge observation recorded')
    })

    it('redacts owner_deleted and non-eligible revoked states completely and blocks reissuance (Stage 0 #6 / P1 #2)', async () => {
      const ownerDeletedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        subjectTitle: 'Deleted Account Confidential Track',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'unavailable',
          verified: false,
          reason: 'owner_deleted',
          reissuanceRequired: true,
          verifiedAt: BASE_NOW_MS,
        },
        initialStation: 'apply',
      })
      expect(ownerDeletedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(ownerDeletedWrapper.get('[data-testid="capstone-withdrawn-panel"]').attributes('role')).toBe('alert')
      expect(ownerDeletedWrapper.find('[data-testid="capstone-folio-frame"]').exists()).toBe(false)
      expect(ownerDeletedWrapper.find('[data-testid="capstone-station-switcher"]').exists()).toBe(false)
      expect(ownerDeletedWrapper.vm.controller.state.value.publicVerifier?.reason).toBe('owner_deleted')
      expect(ownerDeletedWrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(ownerDeletedWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(ownerDeletedWrapper.vm.controller.state.value.bridge).toBeNull()
      expect(ownerDeletedWrapper.vm.controller.state.value.defense).toBeNull()
      expect(ownerDeletedWrapper.vm.controller.state.value.subjectTitle).toBe('Applied Capstones')
      expect(ownerDeletedWrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(ownerDeletedWrapper.vm.controller.requestReissueLink()).toBe(false)
      expect(ownerDeletedWrapper.vm.controller.setStation('apply')).toBe(false)
      expect(ownerDeletedWrapper.vm.controller.setStation('defense')).toBe(false)
      expect(ownerDeletedWrapper.text()).not.toContain('Deleted Account Confidential Track')
      expect(ownerDeletedWrapper.text()).not.toContain('raft-wal-engine')
      expect(ownerDeletedWrapper.text()).not.toContain(CREDENTIAL_REF)

      // Non-eligible owner-revoked (no passed defense) -> full redacted alert panel
      const ineligibleNoDefense = mountFolio({
        lifecycleState: 'local_outcome_recorded',
        sealedDefense: null,
        revocationState: 'revoked',
        initialStation: 'verify',
      })
      expect(ineligibleNoDefense.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(ineligibleNoDefense.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
      expect(ineligibleNoDefense.find('[data-testid="capstone-folio-frame"]').exists()).toBe(false)
      expect(ineligibleNoDefense.vm.controller.state.value.deliverable).toBeNull()
      expect(ineligibleNoDefense.vm.controller.canReissueLink.value).toBe(false)
      expect(ineligibleNoDefense.vm.controller.requestReissueLink()).toBe(false)
      expect(ineligibleNoDefense.vm.controller.setStation('apply')).toBe(false)

      // Non-eligible owner-revoked (prerequisite not retained) -> full redacted alert panel
      const ineligiblePrereq = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        prerequisites: buildPrerequisites([{ rung: 'independent' }]),
        revocationState: 'revoked',
        initialStation: 'verify',
      })
      expect(ineligiblePrereq.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
      expect(ineligiblePrereq.find('[data-testid="capstone-folio-frame"]').exists()).toBe(false)
      expect(ineligiblePrereq.vm.controller.state.value.deliverable).toBeNull()
      expect(ineligiblePrereq.vm.controller.state.value.awardEligibility).toBeNull()
      expect(ineligiblePrereq.vm.controller.canReissueLink.value).toBe(false)
      expect(ineligiblePrereq.vm.controller.requestReissueLink()).toBe(false)
    })
  })

  describe('Fix Cycle 1 Option A+ regression guards (P1 #1..#2, P2 #3..#5, clipboard rejection)', () => {
    it('keeps withdrawn capstones fail-closed when withdrawalAuthority transitions withdrawn -> null/undefined (P1 #1)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
        nowMs: BASE_NOW_MS,
        initialStation: 'verify',
      })
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('awarded_verified')
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(true)
      expect(wrapper.vm.controller.state.value.deliverable).not.toBeNull()
      expect(wrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBe(CREDENTIAL_REF)

      // 1. Live withdrawal redacts everything
      await wrapper.setProps({ withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [SOURCE_URL_1] } })
      await nextTick()
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(wrapper.vm.controller.state.value.backingSourceWithdrawn).toBe(true)
      expect(wrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(wrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(false)

      // 2. Dropping withdrawalAuthority to null MUST stay fail-closed and NEVER restore deliverable, credentialRef, or active link
      await wrapper.setProps({ withdrawalAuthority: null })
      await nextTick()
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(wrapper.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
      expect(wrapper.vm.controller.state.value.backingSourceWithdrawn).toBe(true)
      expect(wrapper.vm.controller.state.value.publicVerifier?.status).toBe('unavailable')
      expect(wrapper.vm.controller.state.value.publicVerifier?.reason).toBe('withdrawal_authority_unavailable')
      expect(wrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(wrapper.vm.controller.state.value.publicVerifier?.opaqueUrl).toBeNull()
      expect(wrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(wrapper.vm.controller.state.value.writeup).toBeNull()
      expect(wrapper.vm.controller.state.value.bridge).toBeNull()
      expect(wrapper.vm.controller.state.value.defense).toBeNull()
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(false)
      expect(wrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(wrapper.text()).not.toContain('raft-wal-engine')
      expect(wrapper.text()).not.toContain(CREDENTIAL_REF)
      expect(wrapper.text()).not.toContain(CAPABILITY_LABEL)

      // 3. Dropping withdrawalAuthority to undefined also stays fail-closed
      await wrapper.setProps({ withdrawalAuthority: undefined })
      await nextTick()
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(wrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(false)
      expect(wrapper.vm.controller.state.value.publicVerifier?.reason).toBe('withdrawal_authority_unavailable')

      // 4. Fresh mount without withdrawalAuthority fails closed immediately on enabled states
      const missingAuthWrapper = mountFolio({ withdrawalAuthority: undefined, nowMs: BASE_NOW_MS })
      expect(missingAuthWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(missingAuthWrapper.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
      expect(missingAuthWrapper.vm.controller.state.value.deliverable).toBeNull()
    }, 15_000)

    it('wipes all private content on live transition to owner_deleted or non-reissuable revocation and blocks private stations (P1 #2)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        subjectTitle: 'Confidential Storage Cohort',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'apply',
      })
      await wrapper.get('[data-testid="capstone-station-verify"]').trigger('click')
      expect(wrapper.vm.controller.liveAnnouncement.value).not.toBe('')
      ;(wrapper.get('[data-testid="capstone-station-apply"]').element as HTMLButtonElement).focus()

      // Live flip to owner_deleted wipes all private fields, focuses alert heading, and removes private stations
      await wrapper.setProps({
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'unavailable',
          verified: false,
          reason: 'owner_deleted',
          reissuanceRequired: true,
          verifiedAt: BASE_NOW_MS,
        },
      })
      await nextTick()
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(wrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('verify')
      expect(wrapper.get('[data-testid="capstone-withdrawn-panel"]').attributes('data-redacted-reason')).toBe('owner_deleted')
      expect(wrapper.find('[data-testid="capstone-station-switcher"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="capstone-folio-frame"]').exists()).toBe(false)
      expect(wrapper.find('[data-testid="capstone-back-button"]').exists()).toBe(false)
      expect(wrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(wrapper.vm.controller.state.value.writeup).toBeNull()
      expect(wrapper.vm.controller.state.value.bridge).toBeNull()
      expect(wrapper.vm.controller.state.value.defense).toBeNull()
      expect(wrapper.vm.controller.state.value.prerequisites).toHaveLength(0)
      expect(wrapper.vm.controller.state.value.subjectTitle).toBe('Applied Capstones')
      expect(wrapper.vm.controller.state.value.publicVerifier?.credentialRef).toBeNull()
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapper.vm.controller.setStation('apply')).toBe(false)
      expect(wrapper.vm.controller.setStation('defense')).toBe(false)
      expect(wrapper.vm.controller.setDeliverableTab('github')).toBe(false)
      expect(wrapper.vm.controller.requestAttachDeliverable()).toBe(false)
      expect(wrapper.text()).not.toContain('Confidential Storage Cohort')
      expect(wrapper.text()).not.toContain('raft-wal-engine')
      expect(wrapper.text()).not.toContain('raft-wal-tradeoffs-memo.md')
      expect(wrapper.text()).not.toContain(CREDENTIAL_REF)
      expect(document.activeElement?.tagName).toBe('H2')
      expect(wrapper.get('[data-testid="capstone-withdrawn-panel"]').element.contains(document.activeElement)).toBe(true)

      // Non-reissuable revocation reasons (prior_revocation_requires_reissuance, key_revoked) also redact fully even when revocationState === 'revoked'
      const prevRevokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        revocationState: 'revoked',
        previouslyRevokedOrWithdrawn: true,
      })
      expect(prevRevokedWrapper.get('[data-testid="capstone-withdrawn-panel"]').exists()).toBe(true)
      expect(prevRevokedWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(prevRevokedWrapper.vm.controller.canReissueLink.value).toBe(false)

      const keyRevokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'revoked',
          verified: false,
          reason: 'key_revoked',
          reissuanceRequired: true,
          verifiedAt: BASE_NOW_MS,
        },
        revocationState: 'revoked',
      })
      expect(keyRevokedWrapper.get('[data-testid="capstone-withdrawn-panel"]').attributes('data-redacted-reason')).toBe('key_revoked')
      expect(keyRevokedWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(keyRevokedWrapper.vm.controller.canReissueLink.value).toBe(false)
    }, 15_000)

    it('fails closed without throwing ZodError on duplicate objective IDs, prerequisite overflow, or invalid aggregate inputs (P2 #3)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()

      // 1. Duplicate objective ID introduced on live awarded_verified state wipes active link without throwing
      const dupWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'verify',
      })
      expect(dupWrapper.vm.controller.publicLinkActive.value).toBe(true)
      const [firstPrereq] = buildPrerequisites()
      await expect(dupWrapper.setProps({ prerequisites: [firstPrereq!, { ...firstPrereq! }] })).resolves.toBeUndefined()
      await nextTick()
      expect(dupWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(dupWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(dupWrapper.vm.controller.publicLinkActive.value).toBe(false)
      expect(dupWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(dupWrapper.vm.controller.state.value.publicVerifier).toBeNull()

      // 2. Cardinality overflow (> 64 prerequisites) wipes active link without throwing
      const overflowWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'verify',
      })
      const overflowPrereqs: CapstonePrerequisiteItemInput[] = Array.from({ length: 65 }, (_, i) => ({
        objectiveId: `obj-prereq-${i + 1}`,
        rung: 'retained',
        liveReadiness: true,
        evidenceAvailability: 'available',
        label: `Retained prerequisite objective ${i + 1}`,
      }))
      await expect(overflowWrapper.setProps({ prerequisites: overflowPrereqs })).resolves.toBeUndefined()
      await nextTick()
      expect(overflowWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(overflowWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(overflowWrapper.vm.controller.publicLinkActive.value).toBe(false)

      // 3. Invalid aggregate inputs (short < 3 char milestoneTitle / capabilityLabel, non-array prereqs, invalid heldOutTexts) fail closed without throwing
      const shortLabelWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
      })
      await expect(shortLabelWrapper.setProps({ milestoneTitle: 'AB' })).resolves.toBeUndefined()
      expect(shortLabelWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(shortLabelWrapper.vm.controller.publicLinkActive.value).toBe(false)

      const badShapeCtrl = useLearnM5Capstones({
        enabled: true,
        checkingAccess: false,
        deliverable: buildDeliverable(),
        prerequisites: 'not-an-array' as unknown as readonly CapstonePrerequisiteItemInput[],
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
        nowMs: BASE_NOW_MS,
      })
      expect(badShapeCtrl.lifecycle.value).toBe('unavailable')
      expect(badShapeCtrl.state.value.unavailableReason).toBe('invalid_envelope')

      const badHeldOutCtrl = useLearnM5Capstones({
        enabled: true,
        checkingAccess: false,
        deliverable: buildDeliverable(),
        heldOutTexts: [123 as unknown as string],
        withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
        nowMs: BASE_NOW_MS,
      })
      expect(badHeldOutCtrl.lifecycle.value).toBe('unavailable')
      expect(badHeldOutCtrl.state.value.unavailableReason).toBe('invalid_envelope')
    }, 15_000)

    it('fails closed when nowMs is omitted or non-finite and rejects expired credentials without any hardcoded clock (P2 #4)', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()

      // 1. Omitted nowMs fails closed immediately (never uses 1765800000000 fallback)
      const omittedClockWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        nowMs: undefined,
      })
      expect(omittedClockWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(omittedClockWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('invalid_envelope')
      expect(omittedClockWrapper.vm.controller.publicLinkActive.value).toBe(false)
      expect(omittedClockWrapper.vm.controller.state.value.publicVerifier).toBeNull()

      // 2. Non-finite / invalid nowMs values fail closed
      for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1, 1.5]) {
        const badClockWrapper = mountFolio({
          lifecycleState: 'capstone_awarded',
          sealedDefense: buildSealedDefense(),
          publicVerification: verifiedProjection,
          linkConsentEnabled: true,
          nowMs: badNow,
        })
        expect(badClockWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason'), String(badNow)).toBe('invalid_envelope')
        expect(badClockWrapper.vm.controller.publicLinkActive.value).toBe(false)
        badClockWrapper.unmount()
      }

      // 3. Advancing authoritative nowMs past credential expiry immediately rejects credential fail-closed
      const expiryWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        nowMs: BASE_NOW_MS,
        initialStation: 'verify',
      })
      expect(expiryWrapper.vm.controller.publicLinkActive.value).toBe(true)
      const prevEpoch = expiryWrapper.vm.controller.controllerEpoch.value

      await expiryWrapper.setProps({ nowMs: BASE_NOW_MS + 365 * 86_400_000 })
      await nextTick()
      expect(expiryWrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(prevEpoch)
      expect(expiryWrapper.vm.controller.publicLinkActive.value).toBe(false)
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.status).toBe('expired')
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.verified).toBe(false)
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.reason).toBe('credential_expired')
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.reissuanceRequired).toBe(true)
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.opaqueUrl).toBeNull()
      expect(expiryWrapper.vm.controller.state.value.publicVerifier?.capabilityLabel).toBeNull()
      expect(expiryWrapper.find('[data-testid="capstone-opaque-url"]').exists()).toBe(false)

      // Dropping nowMs to undefined on live awarded state wipes active verification immediately
      await expiryWrapper.setProps({ nowMs: undefined })
      await nextTick()
      expect(expiryWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(expiryWrapper.vm.controller.state.value.deliverable).toBeNull()
    }, 15_000)

    it('distinguishes passed and failed defense_scored states truthfully and forbids restarting sealed defense (P2 #5)', async () => {
      // 1. Authoritative defense_pending allows begin CTA
      const pendingWrapper = mountFolio({ lifecycleState: 'defense_pending' })
      expect(pendingWrapper.vm.controller.canBeginSealedDefense.value).toBe(true)
      expect(pendingWrapper.vm.controller.isDefensePassed.value).toBe(false)

      // 2. Passed defense_scored (awaiting Phase E Retained prerequisite / award) -> isDefensePassed true, CANNOT restart defense
      const passedScoredWrapper = mountFolio({
        lifecycleState: 'defense_scored',
        sealedDefense: buildSealedDefense({ passed: true }),
        prerequisites: buildPrerequisites([{ rung: 'independent' }]),
      })
      expect(passedScoredWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('defense_scored')
      expect(passedScoredWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('defense')
      expect(passedScoredWrapper.vm.controller.isDefensePassed.value).toBe(true)
      expect(passedScoredWrapper.vm.controller.canBeginSealedDefense.value).toBe(false)
      expect(passedScoredWrapper.vm.controller.requestBeginSealedDefense()).toBe(false)
      expect(passedScoredWrapper.vm.controller.requestEnterDefenseHandoff()).toBe(false)
      expect(passedScoredWrapper.get('[data-testid="capstone-defense-passed"]').text()).toContain('Unassisted defense passed')
      expect(passedScoredWrapper.find('[data-testid="capstone-defense-handoff"]').exists()).toBe(false)
      expect(passedScoredWrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()
      await passedScoredWrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(passedScoredWrapper.emitted('begin-sealed-defense')).toBeUndefined()
      expect(passedScoredWrapper.emitted('enter-defense-handoff')).toBeUndefined()
      expect(passedScoredWrapper.text()).not.toContain('92')
      expect(passedScoredWrapper.text()).not.toContain(RUBRIC_SHA256)

      // 3. Failed defense_scored -> isDefensePassed false, renders recorded not-passed verdict without #20 score/rubric leaks, CANNOT restart
      const failedScoredWrapper = mountFolio({
        lifecycleState: 'defense_scored',
        sealedDefense: buildSealedDefense({ passed: false }),
      })
      expect(failedScoredWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('defense_scored')
      expect(failedScoredWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-station')).toBe('defense')
      expect(failedScoredWrapper.vm.controller.isDefensePassed.value).toBe(false)
      expect(failedScoredWrapper.vm.controller.canBeginSealedDefense.value).toBe(false)
      expect(failedScoredWrapper.vm.controller.requestBeginSealedDefense()).toBe(false)
      expect(failedScoredWrapper.vm.controller.requestEnterDefenseHandoff()).toBe(false)
      expect(failedScoredWrapper.get('[data-testid="capstone-defense-failed"]').text()).toContain('Not passed (retake ineligible)')
      expect(failedScoredWrapper.find('[data-testid="capstone-defense-passed"]').exists()).toBe(false)
      expect(failedScoredWrapper.find('[data-testid="capstone-defense-handoff"]').exists()).toBe(false)
      expect(failedScoredWrapper.get('[data-stage-id="scored"]').attributes('data-stage-status')).toBe('error')
      expect(failedScoredWrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()
      await failedScoredWrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(failedScoredWrapper.emitted('begin-sealed-defense')).toBeUndefined()
      expect(failedScoredWrapper.text()).not.toContain('62')
      expect(failedScoredWrapper.text()).not.toContain(RUBRIC_SHA256)

      // 4. Non-authoritative verdict claiming passed: true renders verdict-unavailable (NEVER final failure!) and keeps Begin disabled
      const nonAuthScoredWrapper = mountFolio({
        lifecycleState: 'defense_scored',
        sealedDefense: buildSealedDefense({ passed: true, authoritative: false }),
      })
      expect(nonAuthScoredWrapper.vm.controller.isDefensePassed.value).toBe(false)
      expect(nonAuthScoredWrapper.vm.controller.isDefenseScoredAuthoritative.value).toBe(false)
      expect(nonAuthScoredWrapper.vm.controller.canBeginSealedDefense.value).toBe(false)
      expect(nonAuthScoredWrapper.find('[data-testid="capstone-defense-verdict-unavailable"]').exists()).toBe(true)
      expect(nonAuthScoredWrapper.find('[data-testid="capstone-defense-failed"]').exists()).toBe(false)
      expect(nonAuthScoredWrapper.find('[data-testid="capstone-defense-passed"]').exists()).toBe(false)
      expect(nonAuthScoredWrapper.get('[data-testid="capstone-boundary-pill"]').text()).toContain('Defense verdict unavailable · Standard #20')
      expect(nonAuthScoredWrapper.get('[data-testid="capstone-boundary-pill"]').html()).not.toContain('bg-destructive')
      expect(nonAuthScoredWrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()

      // 5. Missing sealedDefense when lifecycleState is defense_scored also renders verdict-unavailable (NEVER final failure!) and keeps Begin disabled
      const missingVerdictWrapper = mountFolio({
        lifecycleState: 'defense_scored',
        sealedDefense: undefined,
      })
      expect(missingVerdictWrapper.vm.controller.isDefensePassed.value).toBe(false)
      expect(missingVerdictWrapper.vm.controller.isDefenseScoredAuthoritative.value).toBe(false)
      expect(missingVerdictWrapper.vm.controller.canBeginSealedDefense.value).toBe(false)
      expect(missingVerdictWrapper.get('[data-testid="capstone-defense-verdict-unavailable"]').text()).toContain('Defense verdict unavailable')
      expect(missingVerdictWrapper.find('[data-testid="capstone-defense-failed"]').exists()).toBe(false)
      expect(missingVerdictWrapper.get('[data-testid="capstone-boundary-pill"]').text()).toContain('Defense verdict unavailable · Standard #20')
      expect(missingVerdictWrapper.get('[data-testid="capstone-boundary-pill"]').html()).not.toContain('bg-destructive')
      expect(missingVerdictWrapper.get('[data-stage-id="scored"]').attributes('data-stage-status')).toBe('pending')
      expect(missingVerdictWrapper.get('[data-testid="capstone-dock-primary"]').attributes('disabled')).toBeDefined()
    })

    it('rejects unavailable/inconsistent verifier envelopes with omitted or mismatched reasons without retaining private state or enabling reissue (Fix Cycle 2 P1 #1)', () => {
      // 1. status: 'unavailable', verified: false with OMITTED reason MUST fail closed (NEVER default to 'revoked' / enable reissue!)
      const omittedReasonWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'unavailable',
          verified: false,
          verifiedAt: BASE_NOW_MS,
        },
      })
      expect(omittedReasonWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(omittedReasonWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(omittedReasonWrapper.vm.controller.state.value.publicVerifier).toBeNull()
      expect(omittedReasonWrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(omittedReasonWrapper.vm.controller.requestReissueLink()).toBe(false)

      // 2. status: 'unavailable' with inconsistent reason: 'revoked' MUST ALSO fail closed
      const inconsistentWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'unavailable',
          verified: false,
          reason: 'revoked',
          verifiedAt: BASE_NOW_MS,
        },
      })
      expect(inconsistentWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(inconsistentWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(inconsistentWrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(inconsistentWrapper.vm.controller.requestReissueLink()).toBe(false)

      // 3. status: 'revoked' with omitted reason MUST ALSO fail closed (requires affirmative owner-revocation reason)
      const revokedOmittedReasonWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'revoked',
          verified: false,
          verifiedAt: BASE_NOW_MS,
        },
      })
      expect(revokedOmittedReasonWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(revokedOmittedReasonWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(revokedOmittedReasonWrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(revokedOmittedReasonWrapper.vm.controller.requestReissueLink()).toBe(false)

      // 4. Contradictory { status: 'revoked', verified: true, reason: 'revoked' } MUST fail closed (never authorize reissue)
      const contradictoryRevokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'revoked',
          verified: true,
          reason: 'revoked',
          verifiedAt: BASE_NOW_MS,
        },
      })
      expect(contradictoryRevokedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(contradictoryRevokedWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(contradictoryRevokedWrapper.vm.controller.canReissueLink.value).toBe(false)
      expect(contradictoryRevokedWrapper.vm.controller.requestReissueLink()).toBe(false)

      // 5. Cross-status mismatched { status: 'invalid', verified: false, reason: 'owner_deleted' } MUST fail closed
      const crossStatusOwnerDeletedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'invalid',
          verified: false,
          reason: 'owner_deleted',
          verifiedAt: BASE_NOW_MS,
        },
      })
      expect(crossStatusOwnerDeletedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
      expect(crossStatusOwnerDeletedWrapper.vm.controller.state.value.deliverable).toBeNull()
      expect(crossStatusOwnerDeletedWrapper.vm.controller.canReissueLink.value).toBe(false)
    })

    it('keeps copiedLink false and skips onCopyLink when clipboard write rejects or is unavailable', async () => {
      const verifiedProjection = await buildVerifiedPublicProjection()
      const rejectingWrite = vi.fn().mockRejectedValue(new Error('Clipboard permission denied'))
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: rejectingWrite }, configurable: true })

      const wrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: verifiedProjection,
        linkConsentEnabled: true,
        initialStation: 'verify',
      })

      expect(await wrapper.vm.controller.copyOpaqueLink()).toBe(false)
      await nextTick()
      expect(rejectingWrite).toHaveBeenCalledWith(buildCompetenceVerificationUrl(CREDENTIAL_REF))
      expect(wrapper.vm.controller.copiedLink.value).toBe(false)
      expect(wrapper.emitted('copy-link')).toBeUndefined()
      expect(wrapper.find('[data-testid="capstone-copied-status"]').exists()).toBe(false)
      expect(wrapper.vm.controller.liveAnnouncement.value).toContain('Copy the opaque verification URL directly')
      expect(wrapper.vm.controller.publicLinkActive.value).toBe(true)

      // Missing clipboard API also fails gracefully without setting copiedLink or emitting copy-link
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
      expect(await wrapper.vm.controller.copyOpaqueLink()).toBe(false)
      expect(wrapper.vm.controller.copiedLink.value).toBe(false)
      expect(wrapper.emitted('copy-link')).toBeUndefined()
      expect(wrapper.vm.controller.liveAnnouncement.value).toContain('Clipboard copy unavailable')

      // Stale clipboard rejection after epoch change (e.g., withdrawal) does not clobber wiped liveAnnouncement
      let rejectClip!: (err: Error) => void
      const pendingReject = new Promise<void>((_, reject) => { rejectClip = reject })
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => pendingReject }, configurable: true })
      const staleTask = wrapper.vm.controller.copyOpaqueLink()
      await wrapper.setProps({ withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [SOURCE_URL_1] } })
      rejectClip(new Error('Late rejection'))
      expect(await staleTask).toBe(false)
      expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
      expect(wrapper.vm.controller.copiedLink.value).toBe(false)
    }, 15_000)

    it('rejects #20 prohibited scoring metadata on sealedDefense fail-closed and allows owner reissuance after revocation (Fix #2 & Fix #9)', async () => {
      // Fix #2: Any prohibited #20 scoring field (scorePercent, allEssentialCriteriaMet, rubricCommitHash) on client sealedDefense fails closed
      for (const leak of [
        { scorePercent: 92 },
        { allEssentialCriteriaMet: true },
        { rubricCommitHash: RUBRIC_SHA256 },
      ]) {
        const leakWrapper = mountFolio({
          lifecycleState: 'defense_scored',
          sealedDefense: { ...buildSealedDefense(), ...leak },
        })
        expect(leakWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('unavailable')
        expect(leakWrapper.get('[data-testid="capstone-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
        expect(leakWrapper.vm.controller.state.value.defense).toBeNull()
        leakWrapper.unmount()
      }

      // Fix #9: Owner-revoked link with previouslyRevokedOrWithdrawn: true AND server publicVerification.reason === 'revoked' allows fresh reissuance
      const ownerRevokedWrapper = mountFolio({
        lifecycleState: 'capstone_awarded',
        sealedDefense: buildSealedDefense(),
        publicVerification: {
          schemaVersion: COMPETENCE_LINK_SCHEMA_VERSION,
          issuer: COMPETENCE_LINK_ISSUER,
          credentialRef: CREDENTIAL_REF,
          status: 'revoked',
          verified: false,
          reason: 'revoked',
          reissuanceRequired: true,
          verifiedAt: BASE_NOW_MS,
        },
        revocationState: 'revoked',
        previouslyRevokedOrWithdrawn: true,
        initialStation: 'verify',
      })
      expect(ownerRevokedWrapper.get('[data-testid="capstone-quiet-void-folio"]').attributes('data-lifecycle')).toBe('revoked_withdrawn')
      expect(ownerRevokedWrapper.vm.controller.canReissueLink.value).toBe(true)
      expect(ownerRevokedWrapper.vm.controller.isRedacted.value).toBe(false)
      await ownerRevokedWrapper.get('[data-testid="capstone-dock-primary"]').trigger('click')
      expect(ownerRevokedWrapper.emitted('reissue-link')).toHaveLength(1)
    }, 15_000)
  })
})
