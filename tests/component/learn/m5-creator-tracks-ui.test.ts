import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, reactive, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  LEARN_M5_CREATOR_TRACK_CAPABILITIES,
  computeCreatorTrackCanonicalDigest,
  deriveForkedTrackDraft,
  publishCreatorTrackDraft,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDraft,
  type CreatorTrackManifest,
  type CreatorTrackPurchaseEntitlement,
  type PublishedCreatorTrackRevision,
} from '~~/shared/learn-m5-creator-tracks'
import CreatorTrackMonograph from '~/components/learn-v2/creator-tracks/CreatorTrackMonograph.vue'
import {
  useLearnM5CreatorTracks,
  type CreatorTrackCapabilityFlags,
  type CreatorTrackIdentity,
} from '~/composables/useLearnM5CreatorTracks'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const NOW_MS = 1_795_000_000_000
const DIGEST_A = 'a'.repeat(64)
const DIGEST_B = 'b'.repeat(64)
const DIGEST_C = 'c'.repeat(64)
const DIGEST_D = 'd'.repeat(64)
const OER_URL_1 = 'https://oer.example.org/math/bayesian-foundations/ch1'
const OER_URL_2 = 'https://oer.example.org/cs/discrete-structures/ch2'
const OER_URL_CANDIDATE = 'https://notes.example.org/stats/hierarchical-draft'
const EMPTY_AUTH: CanonicalWithdrawalAuthority = { status: 'complete', withdrawnCanonicalUrls: [] }
const ENABLED_CAPS: CreatorTrackCapabilityFlags = { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false }

function buildManifest(overrides: Partial<CreatorTrackManifest> = {}): CreatorTrackManifest {
  const trackId = overrides.trackId ?? 'trk_demo_1'
  return {
    schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
    trackId,
    slug: overrides.slug ?? 'bayesian-empirical-stats',
    title: overrides.title ?? 'Applied Bayesian Statistics for Empirical Research',
    subtitle: 'Prior-to-posterior updating, odds form, and conjugate inference from verified CC-BY-4.0 texts.',
    summary: 'Structured open-licensed track covering sequential Bayesian updating, natural-frequency reasoning, and conjugate posteriors.',
    discipline: overrides.discipline ?? 'data_and_math',
    language: 'en',
    creatorDisplayName: 'Dr. Amara Osei',
    creatorHandle: 'amara-osei',
    tags: ['bayesian', 'statistics'],
    learningOutcomes: [
      'Invert conditional probabilities reliably using natural-frequency trees and odds form.',
      'Update conjugate Beta-Binomial priors across sequential empirical trials cleanly.',
    ],
    cadence: { estimatedWeeks: 6, weeklyMinutes: 180, minimumDayMinutes: 15 },
    pricing: { model: 'free', currency: null, priceCents: 0 },
    milestones: [
      { key: 'ms-base-rates', order: 0, title: 'Base Rates & Conditional Inversion', description: 'Build fluency translating base rates into natural frequencies and odds ratios.' },
      { key: 'ms-conjugates', order: 1, title: 'Sequential & Conjugate Updating', description: 'Apply Beta-Binomial conjugate updates across sequential observations.' },
    ],
    objectives: [
      { key: 'obj-natural-freq', milestoneKey: 'ms-base-rates', order: 0, title: 'Natural-frequency trees for diagnostic testing', capability: 'Compute posterior prevalence cleanly from natural-frequency counts.', estimatedMinutes: 45, depth: 'foundational', sourceAliases: ['src-oer-bayes'] },
      { key: 'obj-beta-binomial', milestoneKey: 'ms-conjugates', order: 1, title: 'Beta-binomial conjugate posteriors', capability: 'Update prior parameters sequentially as new trial data arrive.', estimatedMinutes: 60, depth: 'working', sourceAliases: ['src-oer-bayes'] },
    ],
    prerequisiteEdges: [{ fromObjectiveKey: 'obj-natural-freq', toObjectiveKey: 'obj-beta-binomial' }],
    instructionalMaterials: [
      { materialId: `mat-${trackId}-1`, objectiveKey: 'obj-natural-freq', kind: 'reading_pointer', title: 'Odds Form Walkthrough', summary: 'Open-licensed reading pointer introducing natural-frequency trees and likelihood ratios.', mediaDescription: null, sourceAlias: 'src-oer-bayes', awardsMastery: false, disjointFromScoredAssessments: true },
    ],
    sources: [
      {
        sourceAlias: 'src-oer-bayes',
        origin: 'oer_t0',
        title: 'Open Bayesian Reasoning Foundations',
        creator: 'Open Math Collective',
        publisher: 'Open Educational Press',
        canonicalUrl: OER_URL_1,
        licenseId: 'CC-BY-4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        licenseVersion: '4.0',
        attribution: 'Open Math Collective, Open Bayesian Reasoning Foundations, CC-BY-4.0.',
        rightsStatus: 'permitted',
        rightsVerificationStatus: 'verified_t0',
        provenanceTier: 'T0',
        licenseEvidenceDigest: DIGEST_A,
        snapshotContentDigest: DIGEST_B,
        rightsDependent: true,
      },
    ],
    attributionChain: [
      {
        entryId: `attr-${trackId}-r1`,
        trackId,
        revisionNumber: 1,
        creatorDisplayName: 'Dr. Amara Osei',
        licenseId: 'CC-BY-4.0',
        licenseVersion: '4.0',
        attributionText: 'Curated by Dr. Amara Osei from Open Math Collective under CC-BY-4.0.',
        sourceCanonicalUrls: [OER_URL_1],
        inherited: false,
      },
    ],
    ...overrides,
  }
}

function buildDraft(overrides: Partial<CreatorTrackDraft> = {}): CreatorTrackDraft {
  const trackId = overrides.trackId ?? overrides.manifest?.trackId ?? 'trk_demo_1'
  return {
    status: 'draft',
    draftId: 'draft_demo_1',
    trackId,
    ownerWorkspaceRef: 'ws_private_demo_1',
    privateAuthorNotes: 'Private workspace reminder: add worked diagram before next release.',
    basePublishedRevisionNumber: 1,
    forkLineage: null,
    manifest: buildManifest({ trackId }),
    updatedAtMs: NOW_MS - 1_000,
    ...overrides,
  }
}

function buildPublished(overrides: Partial<CreatorTrackManifest> = {}, revNum = 1): PublishedCreatorTrackRevision {
  const manifest = buildManifest(overrides)
  return publishCreatorTrackDraft(buildDraft({ trackId: manifest.trackId, manifest, basePublishedRevisionNumber: null }), {
    revisionId: `rev_${manifest.trackId}_v${revNum}`,
    revisionNumber: revNum,
    publishedAtMs: NOW_MS,
    withdrawalAuthority: EMPTY_AUTH,
  })
}

function buildSecondTrack(): PublishedCreatorTrackRevision {
  return buildPublished({
    trackId: 'trk_demo_2',
    slug: 'discrete-structures-oer',
    title: 'Discrete Structures & Logic Foundations',
    discipline: 'computer_science',
    creatorDisplayName: 'Budds Open Curriculum',
    creatorHandle: 'budds-open',
    sources: [{
      sourceAlias: 'src-oer-bayes',
      origin: 'oer_t0',
      title: 'Discrete Mathematics Open Textbook',
      creator: 'Open CS Collective',
      publisher: 'Open CS Press',
      canonicalUrl: OER_URL_2,
      licenseId: 'CC0-1.0',
      licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
      licenseVersion: '1.0',
      attribution: 'Open CS Collective, Discrete Mathematics Open Textbook, CC0-1.0.',
      rightsStatus: 'permitted',
      rightsVerificationStatus: 'verified_t0',
      provenanceTier: 'T0',
      licenseEvidenceDigest: DIGEST_C,
      snapshotContentDigest: DIGEST_D,
      rightsDependent: true,
    }],
    attributionChain: [{
      entryId: 'attr-trk_demo_2-r1',
      trackId: 'trk_demo_2',
      revisionNumber: 1,
      creatorDisplayName: 'Budds Open Curriculum',
      licenseId: 'CC0-1.0',
      licenseVersion: '1.0',
      attributionText: 'Dedicated by Open CS Collective under CC0-1.0.',
      sourceCanonicalUrls: [OER_URL_2],
      inherited: false,
    }],
  })
}

function buildForkedTrack(parent: PublishedCreatorTrackRevision): PublishedCreatorTrackRevision {
  const forkedDraft = deriveForkedTrackDraft(parent, {
    newDraftId: 'draft_fork_demo_1',
    newTrackId: 'trk_fork_demo_1',
    newSlug: 'bayesian-applied-fork',
    newTitle: 'Applied Bayesian Statistics (Community Fork)',
    newCreatorDisplayName: 'Maren Lindholm',
    newCreatorHandle: 'maren-lindholm',
    ownerWorkspaceRef: 'ws_private_demo_2',
    updatedAtMs: NOW_MS + 1_000,
    withdrawalAuthority: EMPTY_AUTH,
  })
  return publishCreatorTrackDraft(forkedDraft, {
    revisionId: 'rev_trk_fork_demo_1_v1',
    revisionNumber: 1,
    publishedAtMs: NOW_MS + 2_000,
    withdrawalAuthority: EMPTY_AUTH,
    parentPublishedRevision: parent,
  })
}

function mountMonograph(propsOverride: Record<string, unknown> = {}) {
  return mount(CreatorTrackMonograph, {
    props: {
      enabled: true,
      checkingAccess: false,
      openTrackSchemaEnabled: true,
      trackForkAndPublishEnabled: true,
      paidCreatorCommerceEnabled: false,
      publishedRevisions: [buildPublished(), buildSecondTrack()],
      draft: buildDraft(),
      withdrawalAuthority: EMPTY_AUTH,
      nowMs: NOW_MS,
      ...propsOverride,
    },
  })
}

describe('M5-02B-UI purity, budget, G-08 required booleans, and design-token guardrails', () => {
  it('keeps composable 100% pure, enforces <= 1,000 non-test app lines, and zero forbidden Vue/CSS constructs', () => {
    const compPath = resolve(REPO_ROOT, 'app/composables/useLearnM5CreatorTracks.ts')
    const compSrc = readFileSync(compPath, 'utf8')
    expect(compSrc).not.toMatch(/#convex\/api|from\s+['"]convex\/|from\s+['"]nitropack|from\s+['"]node:|#imports/)
    expect(compSrc).not.toMatch(/\b(?:Math\.random|eval|Function)\s*\(/)
    expect(compSrc).not.toContain('DEFAULT_NOW_MS')
    expect(compSrc).not.toMatch(/['"][a-f0-9]['"]\.repeat\(64\)/i)

    const dir = resolve(REPO_ROOT, 'app/components/learn-v2/creator-tracks')
    const vueFiles = readdirSync(dir).filter(f => f.endsWith('.vue'))
    expect(vueFiles.length).toBeGreaterThanOrEqual(1)
    expect(vueFiles.length).toBeLessThanOrEqual(3)

    let totalLines = compSrc.split('\n').length
    for (const file of vueFiles) {
      const src = readFileSync(resolve(dir, file), 'utf8')
      totalLines += src.split('\n').length
      expect(src, `${file} must have no <style> block`).not.toMatch(/<style\b/i)
      expect(src, `${file} must have no 100vh/100dvh`).not.toMatch(/100d?vh/i)
      expect(src, `${file} must have no raw hex`).not.toMatch(/-\[#[0-9a-f]{3,8}\]/i)
      expect(src, `${file} must have no role="tablist"`).not.toContain('role="tablist"')
      expect(src, `${file} must have zero optional boolean props (G-08)`).not.toMatch(/\?\s*:\s*boolean\b/)
    }
    expect(totalLines).toBeLessThanOrEqual(1_000)
  })
})

describe('M5-02B-UI default-off capability gate & synchronous wipe', () => {
  it('fails closed cleanly when capabilities default to LEARN_M5_CREATOR_TRACK_CAPABILITIES (all false)', () => {
    const onEnroll = vi.fn()
    const onFork = vi.fn()
    const onPublish = vi.fn()
    const ctrl = useLearnM5CreatorTracks({
      enabled: true,
      checkingAccess: false,
      publishedRevisions: [buildPublished()],
      draft: buildDraft(),
      withdrawalAuthority: EMPTY_AUTH,
      nowMs: NOW_MS,
      onEnroll,
      onFork,
      onPublish,
    })

    expect(LEARN_M5_CREATOR_TRACK_CAPABILITIES.openTrackSchema).toBe(false)
    expect(ctrl.lifecycle.value).toBe('disabled')
    expect(ctrl.isEnabled.value).toBe(false)
    expect(ctrl.projectedCatalog.value).toEqual([])
    expect(ctrl.activeTrack.value).toBeNull()
    expect(ctrl.workingDraft.value).toBeNull()
    expect(ctrl.allowlistedPayloadJson.value).toBe('')
    expect(ctrl.enrollSelectedTrack()).toBeNull()
    expect(ctrl.forkSelectedTrack()).toBeNull()
    expect(ctrl.startBlankDraft()).toBeNull()
    expect(ctrl.publishWorkingDraft()).toBeNull()
    expect(onEnroll).not.toHaveBeenCalled()
    expect(onFork).not.toHaveBeenCalled()
    expect(onPublish).not.toHaveBeenCalled()

    const wrapper = mountMonograph({
      openTrackSchemaEnabled: LEARN_M5_CREATOR_TRACK_CAPABILITIES.openTrackSchema,
      trackForkAndPublishEnabled: LEARN_M5_CREATOR_TRACK_CAPABILITIES.trackForkAndPublish,
      paidCreatorCommerceEnabled: LEARN_M5_CREATOR_TRACK_CAPABILITIES.paidCreatorCommerce,
    })
    expect(wrapper.find('[data-testid="creator-track-monograph"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('wipes all hydrated client state synchronously on enabled true -> false and respects partial fork/publish gating', async () => {
    const enabled = ref(true)
    const caps = ref<CreatorTrackCapabilityFlags>({ ...ENABLED_CAPS })
    const ctrl = useLearnM5CreatorTracks({
      enabled,
      checkingAccess: false,
      capabilities: caps,
      publishedRevisions: [buildPublished()],
      draft: buildDraft(),
      withdrawalAuthority: EMPTY_AUTH,
      nowMs: NOW_MS,
    })

    expect(ctrl.lifecycle.value).toBe('ready')
    expect(ctrl.projectedCatalog.value.length).toBe(1)
    expect(ctrl.workingDraft.value).not.toBeNull()
    const epochBefore = ctrl.controllerEpoch.value

    // Flip fork/publish off while keeping directory open -> bumps epoch & disables fork/publish only
    caps.value = { openTrackSchema: true, trackForkAndPublish: false, paidCreatorCommerce: false }
    expect(ctrl.controllerEpoch.value).toBeGreaterThan(epochBefore)
    expect(ctrl.enrollDisabled.value).toBe(false)
    expect(ctrl.forkDisabled.value).toBe(true)
    expect(ctrl.publishDisabled.value).toBe(true)
    expect(ctrl.forkSelectedTrack()).toBeNull()

    // Flip enabled -> false -> synchronously wipes everything
    const epochBeforeDisable = ctrl.controllerEpoch.value
    enabled.value = false
    expect(ctrl.lifecycle.value).toBe('disabled')
    expect(ctrl.controllerEpoch.value).toBeGreaterThan(epochBeforeDisable)
    expect(ctrl.projectedCatalog.value).toEqual([])
    expect(ctrl.activeTrack.value).toBeNull()
    expect(ctrl.workingDraft.value).toBeNull()
    expect(ctrl.allowlistedPayloadJson.value).toBe('')
    expect(ctrl.liveAnnouncement.value).toBe('')
  })
})

describe('M5-02B-UI Open Directory, Free Enrollment, Forking, Private Draft & Publish Check', () => {
  it('renders verified catalog with T0 OER badges, inherited fork lineage, strictly free enrollment, and fork-to-draft', async () => {
    const root = buildPublished()
    const forked = buildForkedTrack(root)
    const wrapper = mountMonograph({
      publishedRevisions: [forked, root, buildSecondTrack()],
      paidCreatorCommerceEnabled: false,
    })

    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('ready')
    expect(wrapper.get('[data-testid="creator-track-dossier-title"]').text()).toContain('Community Fork')
    expect(wrapper.get('[data-testid="creator-track-lineage-box"]').text()).toContain('trk_demo_1')

    // Filter by Computer Science discipline
    await wrapper.get('[data-testid="creator-track-filter-computer_science"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-dossier-title"]').text()).toContain('Discrete Structures')

    // Strictly free enrollment succeeds with paidCreatorCommerceEnabled: false
    await wrapper.get('[data-testid="creator-track-enroll-cta"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-enroll-cta"]').text()).toContain('Enrolled (Free)')
    expect(wrapper.emitted('enroll')?.length).toBe(1)
    expect((wrapper.emitted('enroll')![0]![0] as { enrollment: { reason: string } }).enrollment.reason).toBe('eligible_free_public_track')

    // Fork into Private Draft preserves upstream lineage and switches mode
    await wrapper.get('[data-testid="creator-track-fork-cta"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-mode')).toBe('authoring')
    expect(wrapper.emitted('fork')?.length).toBe(1)
    expect(wrapper.text()).toContain('Inherited upstream fork attribution locked')
  })

  it('inspects allowlisted budds.track.v1 JSON without private keys, strips held-out candidates, and publishes immutable revision', async () => {
    const draftWithHeldOut = buildDraft({
      manifest: buildManifest({
        sources: [
          ...buildManifest().sources,
          {
            sourceAlias: 'src-candidate-notes',
            origin: 'oer_t0',
            title: 'Unverified Hierarchical Notes Candidate',
            creator: 'Draft Contributor',
            publisher: 'Open Draft Notes',
            canonicalUrl: OER_URL_CANDIDATE,
            licenseId: 'CC-BY-4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            licenseVersion: '4.0',
            attribution: 'Draft Contributor, Unverified Hierarchical Notes Candidate, CC-BY-4.0.',
            rightsStatus: 'unknown',
            rightsVerificationStatus: 'unverified_hold',
            provenanceTier: 'T1',
            licenseEvidenceDigest: CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
            rightsDependent: true,
          },
        ],
      }),
    })

    const wrapper = mountMonograph({ draft: draftWithHeldOut, initialMode: 'authoring' })
    expect(wrapper.text()).toContain('Held out of T0 · Pending verification')

    // Edit title in Private Draft while published v1 stays separate
    const titleInput = wrapper.get('[data-testid="creator-track-draft-title"]')
    await titleInput.setValue('Applied Bayesian Statistics (Revised Edition)')
    await wrapper.get('[data-testid="creator-track-review-publish-cta"]').trigger('click')

    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-mode')).toBe('publish_review')
    expect(wrapper.get('[data-testid="creator-track-held-out-alert"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="creator-track-publish-cta"]').attributes('disabled')).toBeDefined()

    // While unverified candidate remains held out, exact JSON preview fails closed (no fabricated synthetic JSON)
    expect(wrapper.get('[data-testid="creator-track-toggle-json"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="creator-track-json-unavailable"]').text()).toContain('Exact JSON preview unavailable')
    expect(wrapper.find('[data-testid="creator-track-json-preview"]').exists()).toBe(false)

    // Strip unverified candidate -> publish & exact JSON preview enable
    await wrapper.get('[data-testid="creator-track-strip-held-out"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-publish-cta"]').attributes('disabled')).toBeUndefined()
    expect(wrapper.get('[data-testid="creator-track-toggle-json"]').attributes('disabled')).toBeUndefined()

    // Inspect exact published revision JSON — verify ZERO private/synthetic fields and exact parity with published payload
    await wrapper.get('[data-testid="creator-track-toggle-json"]').trigger('click')
    const jsonText = wrapper.get('[data-testid="creator-track-json-preview"]').text()
    expect(jsonText).toContain('"schemaVersion": "budds.track.v1"')
    expect(jsonText).toContain('Applied Bayesian Statistics (Revised Edition)')
    expect(jsonText).not.toContain('ownerWorkspaceRef')
    expect(jsonText).not.toContain('ws_private_demo_1')
    expect(jsonText).not.toContain('privateAuthorNotes')
    expect(jsonText).not.toContain('Private workspace reminder')
    expect(jsonText).not.toContain(OER_URL_CANDIDATE)
    expect(jsonText).not.toContain('"standard20Isolation"')
    expect(jsonText).not.toContain('"nextRevisionNumber"')
    const previewPayload = JSON.parse(jsonText) as PublishedCreatorTrackRevision

    await wrapper.get('[data-testid="creator-track-publish-cta"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-published-banner"]').text()).toContain('Immutable revision v2')
    expect(wrapper.emitted('publish')?.length).toBe(1)
    const emittedRev = (wrapper.emitted('publish')![0]![0] as { revision: PublishedCreatorTrackRevision }).revision
    expect(previewPayload).toEqual(emittedRev)
  })

  it('blocks Learn Standard #20 violations during interactive editing and fails closed on external #20 leaks or authority loss', async () => {
    const wrapper = mountMonograph({ initialMode: 'authoring' })
    await wrapper.get('[data-testid="creator-track-draft-summary"]').setValue('This summary leaks grading rubric and 参考答案 criteria into public text.')
    await wrapper.get('[data-testid="creator-track-mode-publish_review"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-s20-alert"]').exists()).toBe(true)
    expect(wrapper.get('[data-testid="creator-track-publish-cta"]').attributes('disabled')).toBeDefined()
    expect(wrapper.find('[data-testid="creator-track-json-preview"]').exists()).toBe(false)

    // External prop #20 leak fails closed immediately
    const leakyWrapper = mountMonograph({
      publishedRevisions: [{ ...buildPublished(), heldOutAnswerKey: 'secret-rubric-leak' }],
    })
    expect(leakyWrapper.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
    expect(leakyWrapper.html()).not.toContain('secret-rubric-leak')
    expect(leakyWrapper.html()).not.toContain('Applied Bayesian Statistics')

    // Unavailable canonical withdrawal authority fails closed immediately
    const authDownWrapper = mountMonograph({
      withdrawalAuthority: { status: 'incomplete_overflow', reason: 'scan_cap_exceeded' },
    })
    expect(authDownWrapper.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('withdrawal_authority_unavailable')
    expect(authDownWrapper.text()).toContain(CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE)
    expect(authDownWrapper.html()).not.toContain('Applied Bayesian Statistics')
  })
})

describe('M5-02B-UI withdrawn_suppressed (direct + inherited fork cascade), empty state, checkingAccess & focus retention', () => {
  it('atomically wipes all source-derived strings and liveAnnouncement on direct AND inherited upstream withdrawal', async () => {
    const root = buildPublished()
    const forked = buildForkedTrack(root)
    const forkedDraft = deriveForkedTrackDraft(forked, {
      newDraftId: 'draft_grandchild_1',
      newTrackId: 'trk_grandchild_1',
      newSlug: 'bayesian-grandchild',
      newTitle: 'Grandchild Bayesian Monograph',
      newCreatorDisplayName: 'Devon Alverez',
      newCreatorHandle: 'devon-alverez',
      ownerWorkspaceRef: 'ws_private_demo_3',
      updatedAtMs: NOW_MS + 3_000,
      withdrawalAuthority: EMPTY_AUTH,
    })

    const wrapper = mountMonograph({
      publishedRevisions: [forked, root],
      draft: forkedDraft,
      initialMode: 'catalog',
    })

    // First generate a liveAnnouncement before withdrawal
    await wrapper.get('[data-testid="creator-track-enroll-cta"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-live-region"]').text()).toContain('Enrolled free')

    // Now withdraw root's upstream OER URL -> MUST cascade to forked child & wipe EVERYTHING
    await wrapper.setProps({
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [OER_URL_1] },
    })

    const panel = wrapper.get('[data-testid="creator-track-withdrawn-panel"]')
    expect(panel.attributes('role')).toBe('alert')
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('withdrawn_suppressed')
    expect(wrapper.get('[data-testid="creator-track-suppression-title"]').text()).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE)
    expect(wrapper.get('[data-testid="creator-track-suppression-notice"]').text()).toBe(CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE)
    expect(wrapper.get('[data-testid="creator-track-live-region"]').text()).toBe('')
    expect(wrapper.html()).not.toContain('Applied Bayesian Statistics')
    expect(wrapper.html()).not.toContain('Community Fork')
    expect(wrapper.html()).not.toContain('Open Bayesian Reasoning Foundations')
    expect(wrapper.html()).not.toContain(OER_URL_1)
    expect(wrapper.html()).not.toContain('trk_demo_1')

    // Replace CTA opens a clean Private Draft carrying zero withdrawn strings
    await wrapper.get('[data-testid="creator-track-replace-cta"]').trigger('click')
    expect(wrapper.emitted('replace-withdrawn')?.length).toBe(1)
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-mode')).toBe('authoring')
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('ready')
    expect(wrapper.html()).not.toContain(OER_URL_1)
  })

  it('renders clean empty state and gates empty & replace CTAs strictly on checkingAccess while bumping controllerEpoch', async () => {
    const wrapper = mountMonograph({ draft: null, initialMode: 'authoring' })
    expect(wrapper.get('[data-testid="creator-track-empty-panel"]').exists()).toBe(true)
    const epoch1 = Number(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-epoch'))

    // checkingAccess === true disables empty CTAs, shows polite banner, bumps epoch
    await wrapper.setProps({ checkingAccess: true })
    const epoch2 = Number(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-epoch'))
    expect(epoch2).toBeGreaterThan(epoch1)
    expect(wrapper.get('[data-testid="creator-track-checking-access-banner"]').attributes('aria-live')).toBe('polite')
    expect(wrapper.get('[data-testid="creator-track-empty-fork-cta"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.get('[data-testid="creator-track-empty-blank-cta"]').attributes('aria-disabled')).toBe('true')

    // Resolve checkingAccess -> Start Blank OER Draft creates clean starter draft
    await wrapper.setProps({ checkingAccess: false })
    const epoch3 = Number(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-epoch'))
    expect(epoch3).toBeGreaterThan(epoch2)
    await wrapper.get('[data-testid="creator-track-empty-blank-cta"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-authoring-frame"]').exists()).toBe(true)
  })

  it('disables all gated CTAs and retains keyboard focus during checkingAccess and live withdrawal', async () => {
    const wrapper = mount(CreatorTrackMonograph, {
      attachTo: document.body,
      props: {
        enabled: true,
        checkingAccess: false,
        openTrackSchemaEnabled: true,
        trackForkAndPublishEnabled: true,
        paidCreatorCommerceEnabled: false,
        publishedRevisions: [buildPublished()],
        draft: buildDraft(),
        withdrawalAuthority: EMPTY_AUTH,
        nowMs: NOW_MS,
      },
    })

    const enrollBtn = wrapper.get('[data-testid="creator-track-enroll-cta"]').element as HTMLButtonElement
    enrollBtn.focus()
    expect(document.activeElement).toBe(enrollBtn)

    // Flip checkingAccess -> true: disables enroll/fork & retains focus inside monograph (not document.body)
    await wrapper.setProps({ checkingAccess: true })
    await nextTick()
    expect(wrapper.get('[data-testid="creator-track-enroll-cta"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.get('[data-testid="creator-track-fork-cta"]').attributes('aria-disabled')).toBe('true')
    expect(wrapper.element.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)

    // Trigger live withdrawal while checkingAccess is true -> replace CTA stays disabled & focus moves to alert heading
    await wrapper.setProps({
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [OER_URL_1] },
    })
    await nextTick()
    expect(wrapper.get('[data-testid="creator-track-replace-cta"]').attributes('aria-disabled')).toBe('true')
    expect(document.activeElement?.getAttribute('data-testid')).toBe('creator-track-suppression-title')

    wrapper.unmount()
  })
})

function buildCyclePair(): [PublishedCreatorTrackRevision, PublishedCreatorTrackRevision] {
  const makeNode = (trackId: string, parentTrackId: string): PublishedCreatorTrackRevision => {
    const inheritedAttr = {
      entryId: `attr-${parentTrackId}-r1`, trackId: parentTrackId, revisionNumber: 1, creatorDisplayName: 'Dr. Amara Osei',
      licenseId: 'CC-BY-4.0' as const, licenseVersion: '4.0', attributionText: 'Upstream attribution under CC-BY-4.0.',
      sourceCanonicalUrls: [OER_URL_1], inherited: true,
    }
    const selfAttr = {
      entryId: `attr-${trackId}-r1`, trackId, revisionNumber: 1, creatorDisplayName: 'Dr. Amara Osei',
      licenseId: 'CC-BY-4.0' as const, licenseVersion: '4.0', attributionText: 'Self attribution under CC-BY-4.0.',
      sourceCanonicalUrls: [OER_URL_1], inherited: false,
    }
    const manifest = buildManifest({ trackId, slug: `slug-${trackId.replace(/_/g, '-')}`, attributionChain: [inheritedAttr, selfAttr] })
    const dep = { canonicalUrl: OER_URL_1, origin: 'oer_t0' as const, licenseId: 'CC-BY-4.0' as const, licenseVersion: '4.0', attribution: manifest.sources[0]!.attribution, inheritedFromTrackId: parentTrackId }
    const forkLineage = {
      rootTrackId: parentTrackId, rootRevisionId: `rev_${parentTrackId}_v1`, rootRevisionNumber: 1,
      parentTrackId, parentRevisionId: `rev_${parentTrackId}_v1`, parentRevisionNumber: 1,
      ancestorTrackIds: [parentTrackId], depth: 1, licenseId: 'CC-BY-4.0' as const, licenseVersion: '4.0',
      inheritedAttributionChain: [inheritedAttr], inheritedSourceDependencies: [dep], inheritedTextReferenceUrls: [],
    }
    const base = { schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION, trackId, revisionNumber: 1, manifest, forkLineage, sourceDependencies: [dep] }
    return {
      ...base, revisionId: `rev_${trackId}_v1`, status: 'published', publishedAtMs: NOW_MS,
      canonicalDigest: computeCreatorTrackCanonicalDigest(base), suppressedReason: null,
    }
  }
  return [makeNode('trk_cycle_a', 'trk_cycle_b'), makeNode('trk_cycle_b', 'trk_cycle_a')]
}

describe('M5-02B-UI Stage 0 fail-closed regressions (authority, cascade/validator, clock, draft withdrawal & JSON preview)', () => {
  it('P1 #1: fails closed on null/undefined/malformed withdrawalAuthority and withdrawn -> null transition without restoring content', async () => {
    // Initial omitted (undefined) and null withdrawalAuthority
    for (const badAuth of [undefined, null] as const) {
      const ctrl = useLearnM5CreatorTracks({
        enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
        publishedRevisions: [buildPublished()], draft: buildDraft(), withdrawalAuthority: badAuth, nowMs: NOW_MS,
      })
      expect(ctrl.lifecycle.value).toBe('unavailable')
      expect(ctrl.unavailableReason.value).toBe('withdrawal_authority_unavailable')
      expect(ctrl.projectedCatalog.value).toEqual([])
      expect(ctrl.activeTrack.value).toBeNull()
      expect(ctrl.workingDraft.value).toBeNull()
    }

    // Malformed withdrawnCanonicalUrls (primitive string, non-string array, broken index) NEVER throw TypeError
    const malformedAuthorities: unknown[] = [
      { status: 'complete', withdrawnCanonicalUrls: OER_URL_1 },
      { status: 'complete', withdrawnCanonicalUrls: [123] },
      { status: 'complete', withdrawnCanonicalUrls: null },
      { status: 'complete', withdrawnCanonicalUrls: { exactMatches: [], querylessPathMatches: new Set() } },
      { status: 'bogus_status', withdrawnCanonicalUrls: [] },
    ]
    for (const malformed of malformedAuthorities) {
      expect(() => {
        const ctrl = useLearnM5CreatorTracks({
          enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
          publishedRevisions: [buildPublished()], draft: buildDraft(),
          withdrawalAuthority: malformed as CanonicalWithdrawalAuthority, nowMs: NOW_MS,
        })
        expect(ctrl.lifecycle.value).toBe('unavailable')
        expect(ctrl.unavailableReason.value).toBe('withdrawal_authority_unavailable')
        expect(ctrl.projectedCatalog.value).toEqual([])
        expect(ctrl.activeTrack.value).toBeNull()
      }).not.toThrow()
    }

    // withdrawn -> null transition fails closed to unavailable with ZERO restored content
    const wrapper = mountMonograph({
      publishedRevisions: [buildPublished()],
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [OER_URL_1] },
    })
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('withdrawn_suppressed')

    await wrapper.setProps({ withdrawalAuthority: null })
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('unavailable')
    expect(wrapper.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('withdrawal_authority_unavailable')
    expect(wrapper.html()).not.toContain('Applied Bayesian Statistics')
    expect(wrapper.html()).not.toContain(OER_URL_1)
  })

  it('P1 #2: catches non-array publishedRevisions, duplicate trackId, fork cycle, and > 256 overflow transitioning from ready to unavailable', async () => {
    const root = buildPublished()
    const revisionsRef = ref<unknown>([root])
    const ctrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: () => revisionsRef.value as readonly unknown[],
      draft: buildDraft(), withdrawalAuthority: EMPTY_AUTH, nowMs: NOW_MS,
    })
    const assertWipedUnavailable = () => {
      expect(ctrl.lifecycle.value).toBe('unavailable')
      expect(ctrl.unavailableReason.value).toBe('invalid_envelope')
      expect(ctrl.projectedCatalog.value).toEqual([])
      expect(ctrl.activeTrack.value).toBeNull()
      expect(ctrl.workingDraft.value).toBeNull()
    }

    // 1. Non-null / non-array publishedRevisions
    expect(ctrl.lifecycle.value).toBe('ready')
    expect(() => { revisionsRef.value = { bad: true } }).not.toThrow()
    assertWipedUnavailable()

    // Recover -> 2. Duplicate trackId
    revisionsRef.value = [root]
    expect(ctrl.lifecycle.value).toBe('ready')
    expect(() => { revisionsRef.value = [root, root] }).not.toThrow()
    assertWipedUnavailable()

    // Recover -> 3. Fork cycle between two individually valid revisions
    revisionsRef.value = [root]
    expect(ctrl.lifecycle.value).toBe('ready')
    const [cycleA, cycleB] = buildCyclePair()
    expect(() => { revisionsRef.value = [cycleA, cycleB] }).not.toThrow()
    assertWipedUnavailable()

    // Recover -> 4. > 256 overflow nodes
    revisionsRef.value = [root]
    expect(ctrl.lifecycle.value).toBe('ready')
    const overflowList = Array.from({ length: 257 }, (_, i) => {
      const trackId = `trk_ovf_${i}`
      const manifest = {
        ...root.manifest,
        trackId,
        slug: `ovf-track-${i}`,
        attributionChain: [{ ...root.manifest.attributionChain[0]!, entryId: `attr-${trackId}-r1`, trackId }],
      }
      const base = { schemaVersion: BUDDS_CREATOR_TRACK_SCHEMA_VERSION, trackId, revisionNumber: 1, manifest, forkLineage: null, sourceDependencies: root.sourceDependencies }
      return { ...root, ...base, revisionId: `rev_${trackId}_v1`, canonicalDigest: computeCreatorTrackCanonicalDigest(base) }
    })
    expect(() => { revisionsRef.value = overflowList }).not.toThrow()
    assertWipedUnavailable()
  }, 15_000)

  it('P1 #3: fails closed on omitted/non-finite nowMs for paid entitlement expiry, invalid free clock, and publishWorkingDraft', () => {
    const paidTrack = buildPublished({
      trackId: 'trk_paid_demo_1',
      slug: 'paid-bayesian-studio',
      pricing: { model: 'paid', currency: 'USD', priceCents: 2900 },
      attributionChain: [{
        entryId: 'attr-trk_paid_demo_1-r1', trackId: 'trk_paid_demo_1', revisionNumber: 1,
        creatorDisplayName: 'Dr. Amara Osei', licenseId: 'CC-BY-4.0', licenseVersion: '4.0',
        attributionText: 'Curated under CC-BY-4.0.', sourceCanonicalUrls: [OER_URL_1], inherited: false,
      }],
    })
    const entitlement: CreatorTrackPurchaseEntitlement = {
      entitlementId: 'ent_paid_demo_1', trackId: 'trk_paid_demo_1', serverConfirmed: true,
      status: 'active', confirmedAtMs: NOW_MS - 10_000, refundedAtMs: null, expiresAtMs: NOW_MS + 5_000,
    }
    const nowRef = ref<number | undefined>(undefined)
    const onPublish = vi.fn()
    const paidCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: true },
      publishedRevisions: [paidTrack], draft: buildDraft(), withdrawalAuthority: EMPTY_AUTH,
      billingServiceAvailable: true, purchaseEntitlements: { trk_paid_demo_1: entitlement },
      nowMs: nowRef, onPublish,
    })

    // Omitted nowMs fails closed for paid track enrollment AND publishWorkingDraft
    expect(paidCtrl.activeEnrollment.value?.eligible).toBe(false)
    expect(paidCtrl.activeEnrollment.value?.reason).toBe('billing_unavailable')
    expect(paidCtrl.enrollDisabled.value).toBe(true)
    expect(paidCtrl.publishDisabled.value).toBe(true)
    expect(paidCtrl.publishWorkingDraft()).toBeNull()
    expect(onPublish).not.toHaveBeenCalled()

    // Non-finite / negative nowMs fails closed
    for (const invalidNow of [Number.NaN, -1, Number.POSITIVE_INFINITY, 1.5]) {
      nowRef.value = invalidNow
      expect(paidCtrl.activeEnrollment.value?.eligible).toBe(false)
      expect(paidCtrl.activeEnrollment.value?.reason).toBe('billing_unavailable')
      expect(paidCtrl.publishDisabled.value).toBe(true)
      expect(paidCtrl.publishWorkingDraft()).toBeNull()
    }

    // Authoritative expired clock -> purchase_expired
    nowRef.value = NOW_MS + 10_000
    expect(paidCtrl.activeEnrollment.value?.eligible).toBe(false)
    expect(paidCtrl.activeEnrollment.value?.reason).toBe('purchase_expired')

    // Authoritative unexpired clock -> eligible + publish succeeds with exact nowMs
    nowRef.value = NOW_MS + 1_000
    expect(paidCtrl.activeEnrollment.value?.eligible).toBe(true)
    expect(paidCtrl.activeEnrollment.value?.reason).toBe('eligible_paid_entitlement_confirmed')
    expect(paidCtrl.publishDisabled.value).toBe(false)
    const published = paidCtrl.publishWorkingDraft()
    expect(published?.publishedAtMs).toBe(NOW_MS + 1_000)
    expect(onPublish).toHaveBeenCalledTimes(1)

    // Free public track allows omitted nowMs (uses Date.now()), but fails closed on explicit non-finite nowMs
    const freeNow = ref<number | undefined>(undefined)
    const freeCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [buildPublished()], withdrawalAuthority: EMPTY_AUTH, nowMs: freeNow,
    })
    expect(freeCtrl.activeEnrollment.value?.eligible).toBe(true)
    expect(freeCtrl.activeEnrollment.value?.reason).toBe('eligible_free_public_track')
    freeNow.value = Number.NaN
    expect(freeCtrl.activeEnrollment.value?.eligible).toBe(false)
    expect(freeCtrl.activeEnrollment.value?.reason).toBe('billing_unavailable')
  })

  it('P2 #4: detects withdrawn URLs in source creator/publisher/authorAttestation & attribution creatorDisplayName, and closes/blocks JSON preview on interactive #20 leak', async () => {
    const badUrl = 'https://withdrawn.example.org/takedown/ref'
    const badAuth: CanonicalWithdrawalAuthority = { status: 'complete', withdrawnCanonicalUrls: [badUrl] }

    const draftsWithWithdrawnFields: Array<{ label: string; draft: CreatorTrackDraft; expectInherited: boolean }> = [
      {
        label: 'source.creator',
        expectInherited: false,
        draft: buildDraft({ manifest: buildManifest({ sources: [{ ...buildManifest().sources[0]!, creator: `Collective ${badUrl}` }] }) }),
      },
      {
        label: 'source.publisher',
        expectInherited: false,
        draft: buildDraft({ manifest: buildManifest({ sources: [{ ...buildManifest().sources[0]!, publisher: `Press ${badUrl}` }] }) }),
      },
      {
        label: 'original_work.authorAttestation',
        expectInherited: false,
        draft: buildDraft({
          manifest: buildManifest({
            sources: [{
              sourceAlias: 'src-oer-bayes', origin: 'original_work', title: 'Original Track Notes', creator: 'Dr. Amara Osei',
              canonicalUrl: null, licenseId: 'Budds-Creator-Original-1.0', licenseVersion: '1.0',
              attribution: 'Original authored notes by Dr. Amara Osei.', rightsStatus: 'permitted',
              rightsVerificationStatus: 'verified_original', provenanceTier: 'T0', rightsDependent: false,
              originalWorkAuthorization: { declaration: 'expressly_authorized_original', authorAttestation: `Original work referencing ${badUrl}`, authorizedAtMs: NOW_MS },
            }],
          }),
        }),
      },
      {
        label: 'direct attribution.creatorDisplayName',
        expectInherited: false,
        draft: buildDraft({ manifest: buildManifest({ attributionChain: [{ ...buildManifest().attributionChain[0]!, creatorDisplayName: `Author ${badUrl}` }] }) }),
      },
      {
        label: 'inherited attribution.creatorDisplayName',
        expectInherited: true,
        draft: (() => {
          const forked = deriveForkedTrackDraft(buildPublished(), {
            newDraftId: 'draft_inh_1', newTrackId: 'trk_inh_1', newSlug: 'inh-check',
            newCreatorDisplayName: 'Maren Lindholm', newCreatorHandle: 'maren-lindholm',
            ownerWorkspaceRef: 'ws_private_demo_2', updatedAtMs: NOW_MS, withdrawalAuthority: EMPTY_AUTH,
          })
          const taintedInh = { ...forked.forkLineage!.inheritedAttributionChain[0]!, creatorDisplayName: `Upstream ${badUrl}` }
          return {
            ...forked,
            forkLineage: { ...forked.forkLineage!, inheritedAttributionChain: [taintedInh] },
            manifest: { ...forked.manifest, attributionChain: [taintedInh, forked.manifest.attributionChain[1]!] },
          }
        })(),
      },
    ]

    for (const tc of draftsWithWithdrawnFields) {
      const ctrl = useLearnM5CreatorTracks({
        enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
        draft: tc.draft, withdrawalAuthority: badAuth, initialMode: 'authoring', nowMs: NOW_MS,
      })
      expect(ctrl.lifecycle.value, tc.label).toBe('withdrawn_suppressed')
      expect(ctrl.inheritedWithdrawalTriggered.value, tc.label).toBe(tc.expectInherited)
      expect(ctrl.workingDraft.value, tc.label).toBeNull()
    }

    // showJsonPreview auto-closes and blocks toggleJsonPreview when an interactive edit introduces a #20 leak
    const wrapper = mountMonograph({ initialMode: 'publish_review' })
    await wrapper.get('[data-testid="creator-track-toggle-json"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-json-preview"]').exists()).toBe(true)
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(true)

    await wrapper.get('[data-testid="creator-track-mode-authoring"]').trigger('click')
    await wrapper.get('[data-testid="creator-track-draft-summary"]').setValue('Leaks grading rubric and held-out answer key into public summary.')
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(false)
    expect(wrapper.vm.controller.allowlistedPayloadJson.value).toBe('')

    await wrapper.get('[data-testid="creator-track-mode-publish_review"]').trigger('click')
    expect(wrapper.find('[data-testid="creator-track-json-preview"]').exists()).toBe(false)
    expect(wrapper.get('[data-testid="creator-track-toggle-json"]').attributes('disabled')).toBeDefined()
    // Direct programmatic toggle while #20 violation is active MUST stay false
    wrapper.vm.controller.toggleJsonPreview()
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(false)
  })

  it('preserves direct falsy literal inputs (nowMs: NaN / 0, publishedRevisions: false, withdrawnCanonicalUrls: "", draft: false)', () => {
    // 1. Direct literal nowMs: Number.NaN must fail closed even on a free public track
    const nanCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [buildPublished()], withdrawalAuthority: EMPTY_AUTH,
      nowMs: Number.NaN,
    })
    expect(nanCtrl.activeEnrollment.value?.eligible).toBe(false)
    expect(nanCtrl.activeEnrollment.value?.reason).toBe('billing_unavailable')
    expect(nanCtrl.publishDisabled.value).toBe(true)

    // 2. Direct literal nowMs: 0 is a valid non-negative safe integer timestamp
    const zeroCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      draft: buildDraft(), withdrawalAuthority: EMPTY_AUTH,
      initialMode: 'publish_review', nowMs: 0,
    })
    expect(zeroCtrl.lifecycle.value).toBe('ready')
    expect(zeroCtrl.publishDisabled.value).toBe(false)

    // 3. Direct falsy malformed publishedRevisions / withdrawnCanonicalUrls / draft must fail closed
    const badRevCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: false as unknown as PublishedCreatorTrackRevision[],
      withdrawalAuthority: EMPTY_AUTH, nowMs: NOW_MS,
    })
    expect(badRevCtrl.lifecycle.value).toBe('unavailable')
    expect(badRevCtrl.unavailableReason.value).toBe('invalid_envelope')

    const badUrlCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [buildPublished()],
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [] },
      withdrawnCanonicalUrls: '' as unknown as string[],
      nowMs: NOW_MS,
    })
    expect(badUrlCtrl.lifecycle.value).toBe('unavailable')
    expect(badUrlCtrl.unavailableReason.value).toBe('withdrawal_authority_unavailable')

    const badDraftCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      draft: false as unknown as CreatorTrackDraft,
      withdrawalAuthority: EMPTY_AUTH, nowMs: NOW_MS,
    })
    expect(badDraftCtrl.lifecycle.value).toBe('unavailable')
    expect(badDraftCtrl.unavailableReason.value).toBe('invalid_envelope')
  })
})

describe('M5-02B-UI Astra Fix Cycle 1 regressions (workspace isolation, null withdrawal feed, source re-verification, exact publish JSON)', () => {
  const CREATOR_A = { displayName: 'Creator Alpha', handle: 'creator-alpha', workspaceRef: 'ws_creator_alpha' } as const
  const CREATOR_B = { displayName: 'Creator Beta', handle: 'creator-beta', workspaceRef: 'ws_creator_beta' } as const

  it('P1 #1a: switching creatorIdentity workspace (ws_a -> ws_b and ws_a -> null) synchronously wipes local draft, JSON preview, local published revisions, and local enrollments', async () => {
    const root = buildPublished()
    const wrapper = mountMonograph({
      publishedRevisions: [root],
      draft: null,
      creatorIdentity: CREATOR_A,
      initialMode: 'catalog',
    })

    // Creator A enrolls locally, forks into private draft, edits, inspects JSON, and publishes locally
    await wrapper.get('[data-testid="creator-track-enroll-cta"]').trigger('click')
    expect(wrapper.vm.controller.isSelectedTrackEnrolled.value).toBe(true)
    expect(wrapper.get('[data-testid="creator-track-enroll-cta"]').text()).toContain('Enrolled (Free)')

    await wrapper.get('[data-testid="creator-track-fork-cta"]').trigger('click')
    await wrapper.get('[data-testid="creator-track-draft-title"]').setValue('Creator Alpha Confidential Curriculum')
    await wrapper.get('[data-testid="creator-track-review-publish-cta"]').trigger('click')
    await wrapper.get('[data-testid="creator-track-toggle-json"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-json-preview"]').text()).toContain('Creator Alpha Confidential Curriculum')
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(true)

    await wrapper.get('[data-testid="creator-track-publish-cta"]').trigger('click')
    expect(wrapper.vm.controller.projectedCatalog.value.length).toBe(2)
    expect(wrapper.vm.controller.publishedSuccessRevision.value).toBe(1)
    const epochBeforeSwitch = wrapper.vm.controller.controllerEpoch.value

    // Switch to Creator B while external draft prop remains null -> synchronous wipe of ALL Creator A state
    await wrapper.setProps({ creatorIdentity: CREATOR_B })
    expect(wrapper.vm.controller.controllerEpoch.value).toBeGreaterThan(epochBeforeSwitch)
    expect(wrapper.vm.controller.workingDraft.value).toBeNull()
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(false)
    expect(wrapper.vm.controller.allowlistedPayloadJson.value).toBe('')
    expect(wrapper.vm.controller.publishedSuccessRevision.value).toBeNull()
    expect(wrapper.vm.controller.statusMessage.value).toBe('')
    expect(wrapper.vm.controller.actionError.value).toBeNull()
    expect(wrapper.vm.controller.liveAnnouncement.value).toBe('')
    expect(wrapper.vm.controller.isSelectedTrackEnrolled.value).toBe(false)
    expect(wrapper.vm.controller.projectedCatalog.value.map(t => t.trackId)).toEqual([root.trackId])
    expect(wrapper.vm.controller.lifecycle.value).toBe('empty')
    expect(wrapper.vm.controller.publishWorkingDraft()).toBeNull()
    expect(wrapper.html()).not.toContain('Creator Alpha Confidential Curriculum')
    expect(wrapper.html()).not.toContain('creator-alpha')

    // Creator B switches to catalog (confirming local enrollment was wiped in UI), enrolls & forks, then signs out (creatorIdentity -> null)
    await wrapper.get('[data-testid="creator-track-mode-catalog"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-enroll-cta"]').text()).toContain('Enroll (Free)')
    await wrapper.get('[data-testid="creator-track-enroll-cta"]').trigger('click')
    expect(wrapper.vm.controller.isSelectedTrackEnrolled.value).toBe(true)
    await wrapper.get('[data-testid="creator-track-fork-cta"]').trigger('click')
    expect(wrapper.vm.controller.workingDraft.value?.ownerWorkspaceRef).toBe('ws_creator_beta')
    await wrapper.setProps({ creatorIdentity: null })
    expect(wrapper.vm.controller.workingDraft.value).toBeNull()
    expect(wrapper.vm.controller.isSelectedTrackEnrolled.value).toBe(false)
    expect(wrapper.vm.controller.showJsonPreview.value).toBe(false)
    expect(wrapper.vm.controller.canForkAndPublish.value).toBe(false)
    expect(wrapper.vm.controller.startBlankDraft()).toBeNull()
    expect(wrapper.vm.controller.forkSelectedTrack()).toBeNull()
    expect(wrapper.vm.controller.publishWorkingDraft()).toBeNull()

    // In-place reactive mutation of creatorIdentity.workspaceRef also triggers synchronous wipe
    const reactiveIdentity = reactive({ displayName: 'Creator Alpha', handle: 'creator-alpha', workspaceRef: 'ws_mut_a' })
    const mutCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [root], draft: null, creatorIdentity: reactiveIdentity,
      withdrawalAuthority: EMPTY_AUTH, nowMs: NOW_MS,
    })
    mutCtrl.enrollSelectedTrack()
    mutCtrl.forkSelectedTrack()
    expect(mutCtrl.workingDraft.value?.ownerWorkspaceRef).toBe('ws_mut_a')
    reactiveIdentity.workspaceRef = 'ws_mut_b'
    expect(mutCtrl.workingDraft.value).toBeNull()
    expect(mutCtrl.isSelectedTrackEnrolled.value).toBe(false)
    expect(mutCtrl.showJsonPreview.value).toBe(false)
  })

  it('P1 #1b: rejects external drafts whose ownerWorkspaceRef mismatches active creatorIdentity or when creatorIdentity is null', async () => {
    const alphaDraft = buildDraft({ ownerWorkspaceRef: 'ws_creator_alpha' })

    // Initial mount with mismatched workspace fails closed immediately
    const mismatched = mountMonograph({
      draft: alphaDraft,
      creatorIdentity: CREATOR_B,
      initialMode: 'authoring',
    })
    expect(mismatched.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('unavailable')
    expect(mismatched.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
    expect(mismatched.vm.controller.workingDraft.value).toBeNull()
    expect(mismatched.vm.controller.allowlistedPayloadJson.value).toBe('')
    expect(mismatched.vm.controller.publishWorkingDraft()).toBeNull()
    expect(mismatched.html()).not.toContain('Applied Bayesian Statistics')

    // Explicit null creatorIdentity also rejects any workspace-owned external draft
    const nullIdentity = mountMonograph({
      draft: alphaDraft,
      creatorIdentity: null,
      initialMode: 'authoring',
    })
    expect(nullIdentity.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('disclosure_rejected')
    expect(nullIdentity.vm.controller.workingDraft.value).toBeNull()

    // Matching workspace mounts cleanly, then switching workspace while stale external draft remains fails closed
    const liveSwitch = mountMonograph({
      draft: alphaDraft,
      creatorIdentity: CREATOR_A,
      initialMode: 'publish_review',
    })
    expect(liveSwitch.vm.controller.lifecycle.value).toBe('ready')
    await liveSwitch.get('[data-testid="creator-track-toggle-json"]').trigger('click')
    expect(liveSwitch.vm.controller.showJsonPreview.value).toBe(true)

    await liveSwitch.setProps({ creatorIdentity: CREATOR_B })
    expect(liveSwitch.vm.controller.lifecycle.value).toBe('unavailable')
    expect(liveSwitch.vm.controller.unavailableReason.value).toBe('disclosure_rejected')
    expect(liveSwitch.vm.controller.workingDraft.value).toBeNull()
    expect(liveSwitch.vm.controller.showJsonPreview.value).toBe(false)
    expect(liveSwitch.html()).not.toContain('Applied Bayesian Statistics')
  })

  it('P1 #2: explicit null withdrawnCanonicalUrls fails closed instead of dropping withdrawals and restoring tracks', async () => {
    // 1. Complete empty withdrawalAuthority + supplemental withdrawnCanonicalUrls -> null MUST fail closed
    const wrapper = mountMonograph({
      publishedRevisions: [buildPublished()],
      withdrawalAuthority: EMPTY_AUTH,
      withdrawnCanonicalUrls: [OER_URL_1],
      initialMode: 'catalog',
    })
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('withdrawn_suppressed')

    await wrapper.setProps({ withdrawnCanonicalUrls: null })
    expect(wrapper.get('[data-testid="creator-track-monograph"]').attributes('data-lifecycle')).toBe('unavailable')
    expect(wrapper.get('[data-testid="creator-track-unavailable-panel"]').attributes('data-reason')).toBe('withdrawal_authority_unavailable')
    expect(wrapper.vm.controller.projectedCatalog.value).toEqual([])
    expect(wrapper.vm.controller.activeTrack.value).toBeNull()
    expect(wrapper.vm.controller.enrollSelectedTrack()).toBeNull()
    expect(wrapper.html()).not.toContain('Applied Bayesian Statistics')
    expect(wrapper.html()).not.toContain(OER_URL_1)

    // 2. Initial explicit null supplemental withdrawnCanonicalUrls fails closed immediately
    const urlsRef = ref<readonly string[] | null>(null)
    const ctrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [buildPublished()], withdrawalAuthority: EMPTY_AUTH,
      withdrawnCanonicalUrls: urlsRef, nowMs: NOW_MS,
    })
    expect(ctrl.lifecycle.value).toBe('unavailable')
    expect(ctrl.unavailableReason.value).toBe('withdrawal_authority_unavailable')
    expect(ctrl.projectedCatalog.value).toEqual([])
  })

  it('P1 #3: editing a source URL invalidates verification and blank/replacement drafts cannot publish fabricated starter evidence', async () => {
    // (i) Editing a verified OER source canonicalUrl immediately strips verification & digests and blocks publication
    const wrapper = mountMonograph({
      draft: buildDraft(),
      initialMode: 'authoring',
    })
    expect(wrapper.vm.controller.draftRights.value?.t0Eligible).toBe(true)
    expect(wrapper.vm.controller.publishDisabled.value).toBe(false)

    await wrapper.get('[data-testid="creator-track-draft-source-url"]').setValue('https://oer.example.org/unverified/edited-reference')
    const editedSrc = wrapper.vm.controller.workingDraft.value!.manifest.sources[0]!
    expect(editedSrc.rightsVerificationStatus).toBe('unverified_hold')
    expect(editedSrc.rightsStatus).toBe('unknown')
    expect(editedSrc.provenanceTier).toBe('T1')
    expect(editedSrc.origin === 'oer_t0' ? editedSrc.licenseEvidenceDigest : null).toBe(CREATOR_TRACK_PENDING_EVIDENCE_DIGEST)
    expect(editedSrc.origin === 'oer_t0' ? editedSrc.snapshotContentDigest : undefined).toBeUndefined()
    expect(editedSrc.attribution).toContain('Pending')
    expect(wrapper.vm.controller.workingDraft.value!.manifest.attributionChain[0]!.sourceCanonicalUrls).toEqual([])
    expect(wrapper.vm.controller.draftRights.value?.t0Eligible).toBe(false)
    expect(wrapper.vm.controller.publishDisabled.value).toBe(true)
    expect(wrapper.vm.controller.allowlistedPayloadJson.value).toBe('')
    expect(wrapper.vm.controller.publishWorkingDraft()).toBeNull()
    expect(wrapper.text()).toContain('Held out of T0 · Pending verification')

    // Editing URL back to original URL does NOT manufacture verification client-side
    await wrapper.get('[data-testid="creator-track-draft-source-url"]').setValue(OER_URL_1)
    expect(wrapper.vm.controller.workingDraft.value!.manifest.sources[0]!.rightsVerificationStatus).toBe('unverified_hold')
    expect(wrapper.vm.controller.publishDisabled.value).toBe(true)
    expect(wrapper.vm.controller.publishWorkingDraft()).toBeNull()

    // Editing canonicalUrl on an original_work source also invalidates verified_original -> unverified_hold
    const origDraft = buildDraft({
      manifest: buildManifest({
        sources: [{
          sourceAlias: 'src-oer-bayes', origin: 'original_work', title: 'Original Course Notes', creator: 'Dr. Amara Osei',
          canonicalUrl: OER_URL_1, licenseId: 'Budds-Creator-Original-1.0', licenseVersion: '1.0',
          attribution: 'Original authored notes by Dr. Amara Osei.', rightsStatus: 'permitted',
          rightsVerificationStatus: 'verified_original', provenanceTier: 'T0', rightsDependent: true,
          originalWorkAuthorization: { declaration: 'expressly_authorized_original', authorAttestation: 'Expressly authored original instructional course notes.', authorizedAtMs: NOW_MS },
        }],
      }),
    })
    const origCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      draft: origDraft, withdrawalAuthority: EMPTY_AUTH, initialMode: 'authoring', nowMs: NOW_MS,
    })
    expect(origCtrl.draftRights.value?.t0Eligible).toBe(true)
    origCtrl.updateDraftField({ sourceUrl: 'https://notes.example.org/changed-url' })
    expect(origCtrl.workingDraft.value!.manifest.sources[0]!.rightsVerificationStatus).toBe('unverified_hold')
    expect(origCtrl.draftRights.value?.t0Eligible).toBe(false)
    expect(origCtrl.publishDisabled.value).toBe(true)
    expect(origCtrl.publishWorkingDraft()).toBeNull()

    // (ii) Blank draft starts unverified and CANNOT publish without authoritative verified source evidence
    const blankCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      draft: null, withdrawalAuthority: EMPTY_AUTH, initialMode: 'authoring', nowMs: NOW_MS,
    })
    const blankDraft = blankCtrl.startBlankDraft()
    expect(blankDraft).not.toBeNull()
    expect(blankDraft!.manifest.sources[0]!.rightsVerificationStatus).toBe('unverified_hold')
    expect(blankDraft!.manifest.sources[0]!.origin === 'oer_t0' ? blankDraft!.manifest.sources[0]!.licenseEvidenceDigest : null).toBe(CREATOR_TRACK_PENDING_EVIDENCE_DIGEST)
    expect(blankDraft!.manifest.sources[0]!.origin === 'oer_t0' ? blankDraft!.manifest.sources[0]!.snapshotContentDigest : undefined).toBeUndefined()
    expect(blankCtrl.draftRights.value?.t0Eligible).toBe(false)
    expect(blankCtrl.publishDisabled.value).toBe(true)
    expect(blankCtrl.allowlistedPayloadJson.value).toBe('')
    expect(blankCtrl.publishWorkingDraft()).toBeNull()
    blankCtrl.removeHeldOutSources()
    expect(blankCtrl.publishWorkingDraft()).toBeNull()
    expect(() => publishCreatorTrackDraft(blankDraft, { revisionId: 'rev-blank-v1', revisionNumber: 1, publishedAtMs: NOW_MS, withdrawalAuthority: EMPTY_AUTH })).toThrow()

    // (iii) Replacement draft opened after withdrawal also starts unverified and CANNOT publish
    const replaceCtrl = useLearnM5CreatorTracks({
      enabled: true, checkingAccess: false, capabilities: ENABLED_CAPS,
      publishedRevisions: [buildPublished()],
      withdrawalAuthority: { status: 'complete', withdrawnCanonicalUrls: [OER_URL_1] },
      initialMode: 'catalog', nowMs: NOW_MS,
    })
    expect(replaceCtrl.lifecycle.value).toBe('withdrawn_suppressed')
    const replacementDraft = replaceCtrl.openReplacementDraft()
    expect(replacementDraft).not.toBeNull()
    expect(replacementDraft!.manifest.sources[0]!.rightsVerificationStatus).toBe('unverified_hold')
    expect(replaceCtrl.draftRights.value?.t0Eligible).toBe(false)
    expect(replaceCtrl.publishDisabled.value).toBe(true)
    expect(replaceCtrl.publishWorkingDraft()).toBeNull()
    expect(() => publishCreatorTrackDraft(replacementDraft, { revisionId: 'rev-rep-v1', revisionNumber: 1, publishedAtMs: NOW_MS, withdrawalAuthority: EMPTY_AUTH })).toThrow()
  })

  it('P2 #4: exact JSON preview deep-equals emitted published revision (incl. instructionalMaterials, evidence digests, full forkLineage) and fails closed when unpublishable', async () => {
    const root = buildPublished()
    const wrapper = mountMonograph({
      publishedRevisions: [root],
      draft: null,
      creatorIdentity: CREATOR_A,
      initialMode: 'catalog',
    })

    // Fork verified root track -> edit title -> inspect exact JSON preview -> publish
    await wrapper.get('[data-testid="creator-track-fork-cta"]').trigger('click')
    await wrapper.get('[data-testid="creator-track-draft-title"]').setValue('Exact Preview Parity Fork')
    await wrapper.get('[data-testid="creator-track-review-publish-cta"]').trigger('click')
    await wrapper.get('[data-testid="creator-track-toggle-json"]').trigger('click')

    const previewText = wrapper.get('[data-testid="creator-track-json-preview"]').text()
    const previewParsed = JSON.parse(previewText) as PublishedCreatorTrackRevision
    expect(previewParsed.manifest.instructionalMaterials.length).toBeGreaterThan(0)
    expect(previewParsed.manifest.sources[0]!.origin === 'oer_t0' ? previewParsed.manifest.sources[0]!.licenseEvidenceDigest : null).toBe(DIGEST_A)
    expect(previewParsed.manifest.sources[0]!.origin === 'oer_t0' ? previewParsed.manifest.sources[0]!.snapshotContentDigest : null).toBe(DIGEST_B)
    expect(previewParsed.forkLineage?.inheritedAttributionChain.length).toBeGreaterThan(0)
    expect(previewParsed.forkLineage?.inheritedSourceDependencies.length).toBeGreaterThan(0)
    expect(previewParsed.forkLineage?.rootRevisionId).toBe(root.revisionId)
    expect(previewParsed.sourceDependencies.length).toBeGreaterThan(0)
    expect(previewParsed.canonicalDigest).toMatch(/^[a-f0-9]{64}$/)
    expect('standard20Isolation' in (previewParsed as unknown as Record<string, unknown>)).toBe(false)
    expect('immutable' in (previewParsed as unknown as Record<string, unknown>)).toBe(false)
    expect('nextRevisionNumber' in (previewParsed as unknown as Record<string, unknown>)).toBe(false)
    expect(previewText).not.toContain('ownerWorkspaceRef')
    expect(previewText).not.toContain('ws_creator_alpha')

    await wrapper.get('[data-testid="creator-track-publish-cta"]').trigger('click')
    expect(wrapper.emitted('publish')?.length).toBe(1)
    const emittedRevision = (wrapper.emitted('publish')![0]![0] as { revision: PublishedCreatorTrackRevision }).revision
    expect(previewParsed).toEqual(emittedRevision)

    // Missing authoritative parent revision for a forked draft fails closed on JSON preview and publish
    const orphanForkDraft = deriveForkedTrackDraft(root, {
      newDraftId: 'draft_orphan_fork', newTrackId: 'trk_orphan_fork', newSlug: 'orphan-fork',
      newCreatorDisplayName: CREATOR_A.displayName, newCreatorHandle: CREATOR_A.handle,
      ownerWorkspaceRef: CREATOR_A.workspaceRef, updatedAtMs: NOW_MS, withdrawalAuthority: EMPTY_AUTH,
    })
    const orphanWrapper = mountMonograph({
      publishedRevisions: [],
      draft: orphanForkDraft,
      creatorIdentity: CREATOR_A,
      initialMode: 'publish_review',
    })
    expect(orphanWrapper.get('[data-testid="creator-track-toggle-json"]').attributes('disabled')).toBeDefined()
    expect(orphanWrapper.get('[data-testid="creator-track-json-unavailable"]').text()).toContain('parent published revision')
    expect(orphanWrapper.get('[data-testid="creator-track-publish-cta"]').attributes('disabled')).toBeDefined()

    // Paid track renders truthful paid enrollment label (not hardcoded free)
    const paidTrack = buildPublished({
      trackId: 'trk_paid_label_1', slug: 'paid-label-check',
      pricing: { model: 'paid', currency: 'USD', priceCents: 1900 },
      attributionChain: [{ entryId: 'attr-trk_paid_label_1-r1', trackId: 'trk_paid_label_1', revisionNumber: 1, creatorDisplayName: 'Dr. Amara Osei', licenseId: 'CC-BY-4.0', licenseVersion: '4.0', attributionText: 'Curated under CC-BY-4.0.', sourceCanonicalUrls: [OER_URL_1], inherited: false }],
    })
    const paidWrapper = mountMonograph({
      publishedRevisions: [paidTrack],
      paidCreatorCommerceEnabled: true,
      initialMode: 'catalog',
    })
    expect(paidWrapper.get('[data-testid="creator-track-enroll-cta"]').text()).toContain('Enroll (Paid)')
    expect(paidWrapper.get('[data-testid="creator-track-enroll-cta"]').text()).not.toContain('Free')
  })

  it('Stage 0 Delta regression: fails closed on direct literal creatorIdentity: null/falsy and on ws_a -> undefined sign-out transitions', () => {
    const alphaDraft = buildDraft({ ownerWorkspaceRef: CREATOR_A.workspaceRef })

    // 1. Direct composable call with literal creatorIdentity: null MUST reject external draft & block fork/publish
    const nullLiteralCtrl = useLearnM5CreatorTracks({
      enabled: true,
      checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false },
      withdrawalAuthority: EMPTY_AUTH,
      draft: alphaDraft,
      creatorIdentity: null,
      nowMs: NOW_MS,
    })
    expect(nullLiteralCtrl.lifecycle.value).toBe('unavailable')
    expect(nullLiteralCtrl.unavailableReason.value).toBe('disclosure_rejected')
    expect(nullLiteralCtrl.workingDraft.value).toBeNull()
    expect(nullLiteralCtrl.canForkAndPublish.value).toBe(false)

    // 2. Direct composable call with falsy malformed creatorIdentity: '' MUST fail closed (invalid_envelope)
    const emptyLiteralCtrl = useLearnM5CreatorTracks({
      enabled: true,
      checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false },
      withdrawalAuthority: EMPTY_AUTH,
      draft: null,
      creatorIdentity: '' as unknown as CreatorTrackIdentity,
      nowMs: NOW_MS,
    })
    expect(emptyLiteralCtrl.lifecycle.value).toBe('unavailable')
    expect(emptyLiteralCtrl.unavailableReason.value).toBe('invalid_envelope')
    expect(emptyLiteralCtrl.canForkAndPublish.value).toBe(false)

    // 3. Reactive ws_a -> undefined sign-out with stale external alphaDraft MUST fail closed (disclosure_rejected, zero fallback to DEFAULT_IDENTITY)
    const enabledRef = ref(true)
    const idRef = ref<CreatorTrackIdentity | null | undefined>(CREATOR_A)
    const draftRef = ref<CreatorTrackDraft | null>(alphaDraft)
    const signOutCtrl = useLearnM5CreatorTracks({
      enabled: enabledRef,
      checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false },
      withdrawalAuthority: EMPTY_AUTH,
      draft: draftRef,
      creatorIdentity: idRef,
      initialMode: 'authoring',
      nowMs: NOW_MS,
    })
    expect(signOutCtrl.lifecycle.value).toBe('ready')
    expect(signOutCtrl.canForkAndPublish.value).toBe(true)

    idRef.value = undefined
    expect(signOutCtrl.lifecycle.value).toBe('unavailable')
    expect(signOutCtrl.unavailableReason.value).toBe('disclosure_rejected')
    expect(signOutCtrl.workingDraft.value).toBeNull()
    expect(signOutCtrl.canForkAndPublish.value).toBe(false)

    // Disable -> re-enable while signed out and stale external alphaDraft remains MUST STILL fail closed (never reset identity latch)
    enabledRef.value = false
    expect(signOutCtrl.lifecycle.value).toBe('disabled')
    enabledRef.value = true
    expect(signOutCtrl.lifecycle.value).toBe('unavailable')
    expect(signOutCtrl.unavailableReason.value).toBe('disclosure_rejected')
    expect(signOutCtrl.workingDraft.value).toBeNull()
    expect(signOutCtrl.canForkAndPublish.value).toBe(false)
    expect(signOutCtrl.publishWorkingDraft()).toBeNull()

    // Even once draft clears to null, signed-out undefined identity MUST stay non-forkable/non-publishable (no DEFAULT_IDENTITY fallback)
    draftRef.value = null
    expect(signOutCtrl.canForkAndPublish.value).toBe(false)
    expect(signOutCtrl.publishWorkingDraft()).toBeNull()

    // 4. Reactive undefined -> ws_b transition wipes local state and rejects mismatched alphaDraft
    const omittedIdRef = ref<CreatorTrackIdentity | null | undefined>(undefined)
    const omittedDraftRef = ref<CreatorTrackDraft | null>(null)
    const upgradeCtrl = useLearnM5CreatorTracks({
      enabled: true,
      checkingAccess: false,
      capabilities: { openTrackSchema: true, trackForkAndPublish: true, paidCreatorCommerce: false },
      withdrawalAuthority: EMPTY_AUTH,
      draft: omittedDraftRef,
      creatorIdentity: omittedIdRef,
      nowMs: NOW_MS,
    })
    upgradeCtrl.startBlankDraft()
    expect(upgradeCtrl.workingDraft.value).not.toBeNull()
    omittedIdRef.value = CREATOR_B
    expect(upgradeCtrl.workingDraft.value).toBeNull()
    omittedDraftRef.value = alphaDraft
    expect(upgradeCtrl.lifecycle.value).toBe('unavailable')
    expect(upgradeCtrl.unavailableReason.value).toBe('disclosure_rejected')
  })
})
