import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import {
  BUDDS_CREATOR_TRACK_SCHEMA_VERSION,
  CREATOR_TRACK_PENDING_EVIDENCE_DIGEST,
  CREATOR_TRACK_WITHDRAWAL_AUTHORITY_UNAVAILABLE_NOTICE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSED_TITLE,
  CREATOR_TRACK_WITHDRAWN_SUPPRESSION_NOTICE,
  LEARN_M5_CREATOR_TRACK_CAPABILITIES,
  deriveForkedTrackDraft,
  publishCreatorTrackDraft,
  type CanonicalWithdrawalAuthority,
  type CreatorTrackDraft,
  type CreatorTrackManifest,
  type PublishedCreatorTrackRevision,
} from '~~/shared/learn-m5-creator-tracks'
import CreatorTrackMonograph from '~/components/learn-v2/creator-tracks/CreatorTrackMonograph.vue'
import {
  useLearnM5CreatorTracks,
  type CreatorTrackCapabilityFlags,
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

    // Inspect exact allowlisted JSON manifest — verify ZERO private fields leak
    await wrapper.get('[data-testid="creator-track-toggle-json"]').trigger('click')
    const jsonText = wrapper.get('[data-testid="creator-track-json-preview"]').text()
    expect(jsonText).toContain('"schemaVersion": "budds.track.v1"')
    expect(jsonText).toContain('Applied Bayesian Statistics (Revised Edition)')
    expect(jsonText).not.toContain('ownerWorkspaceRef')
    expect(jsonText).not.toContain('ws_private_demo_1')
    expect(jsonText).not.toContain('privateAuthorNotes')
    expect(jsonText).not.toContain('Private workspace reminder')
    expect(jsonText).not.toContain(OER_URL_CANDIDATE)

    // Strip unverified candidate -> publish enables and freezes immutable v2
    await wrapper.get('[data-testid="creator-track-strip-held-out"]').trigger('click')
    expect(wrapper.get('[data-testid="creator-track-publish-cta"]').attributes('disabled')).toBeUndefined()
    await wrapper.get('[data-testid="creator-track-publish-cta"]').trigger('click')

    expect(wrapper.get('[data-testid="creator-track-published-banner"]').text()).toContain('Immutable revision v2')
    expect(wrapper.emitted('publish')?.length).toBe(1)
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
