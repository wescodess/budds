import type {
  DiscoveryLaneState,
  DiscoveryPhase,
  EmptyKbEntryMode,
  EmptyKbWorkspaceStage,
  ExploratoryPracticeModel,
  LessonSourceItem,
  LessonTeachingBlock,
  RecoveryContentModel,
  RecoveryScenario,
  T2TeachingBlock,
  VoidIntentState,
} from '~~/app/utils/learn-empty-kb-provenance'

export const EMPTY_KB_HARNESS_STATES = [
  'lesson',
  'lesson-tray-open',
  'lesson-promoted',
  'lesson-intent-edit',
  'empty',
  'empty-direct',
  'discovery-searching',
  'discovery-auto-opened',
  'discovery-paused',
  'not-measurable',
  'recovery-budget',
  'recovery-timeout',
  'recovery-rights',
  'break-ui',
] as const

export type EmptyKbHarnessState = typeof EMPTY_KB_HARNESS_STATES[number]

export type EmptyKbHarnessDataset = {
  state: EmptyKbHarnessState
  initialStage: EmptyKbWorkspaceStage
  initialEntryMode: EmptyKbEntryMode
  initialIntent: VoidIntentState
  initialDiscoveryPhase: DiscoveryPhase
  initialAutoOpenPaused: boolean
  discoveryLanes: readonly DiscoveryLaneState[]
  exploratoryBridge: T2TeachingBlock
  sources: readonly LessonSourceItem[]
  blocks: readonly LessonTeachingBlock[]
  initialPromotedSourceIds: readonly string[]
  initialSourceTrayOpen: boolean
  initialIntentEditorOpen: boolean
  practice: ExploratoryPracticeModel
  recovery: RecoveryContentModel
  initialRecoveryScenario: RecoveryScenario
  showDiscoveryPhaseToggle: boolean
  showRecoveryScenarioToggle: boolean
}

const STANDARD_INTENT: VoidIntentState = {
  title: 'CRISPR-Cas9 target recognition, PAM-dependent cleavage, and repair pathways',
  familiarity: 'Heard the terms',
  focus: 'Why Cas9 requires a PAM sequence before unwinding DNA, and when cells choose NHEJ vs. HDR',
}

const WORST_CASE_INTENT: VoidIntentState = {
  title: 'CRISPR-Cas9_ribonucleoprotein_PAM-dependent_endonuclease_recognition_and_homology-directed_repair_pathways_overview_2026',
  familiarity: 'First time seeing this',
  focus: 'Compare 5\'-NGG-3\' PAM-recognition kinetics against SpCas9-NG/xCas9 variants and clarify NHEJ vs. HDR template requirements in mammalian primary T cells without losing sight of off-target cleavage',
}

const STANDARD_LANES: readonly DiscoveryLaneState[] = [
  {
    id: 'shared_packs',
    label: '1. Shared packs',
    status: 'completed',
    detail: '0 matches',
  },
  {
    id: 'open_oer',
    label: '2. Open OER',
    status: 'active',
    detail: '1 source indexing…',
    searchingDetail: 'Checking open libraries…',
  },
  {
    id: 'citations',
    label: '3. Citations',
    status: 'pending',
    detail: 'Next if needed',
  },
  {
    id: 'web_search',
    label: '4. Web search',
    status: 'held_back',
    detail: 'Held back',
  },
]

const STANDARD_EXPLORATORY_BRIDGE: T2TeachingBlock = {
  id: 'discovery-exploratory-bridge',
  tier: 'T2',
  useKind: 'prerequisite_bridge',
  label: 'Not source-checked · model bridge',
  boundaryNote: 'Upgrades automatically when sources land',
  heading: 'Exploratory overview: PAM scanning, cleavage, and repair choices',
  paragraphs: [
    'While Budds indexes your study sources, here is an unverified orientation shaped around your intent. In Streptococcus pyogenes Cas9, the complex scans DNA for a short 5\'-NGG-3\' PAM motif before testing whether the guide RNA matches the adjacent strand—avoiding wasted unwinding across the genome.',
    'After a double-strand break occurs, cells usually rely on rapid non-homologous end joining (NHEJ), which often introduces small insertions or deletions, or switch to homology-directed repair (HDR) when a matching DNA template is supplied.',
  ],
  footerLeft: 'Exploratory orientation only · never awards mastery',
  footerRight: 'Will replace with cited passages automatically',
}

const STANDARD_SOURCES: readonly LessonSourceItem[] = [
  {
    id: 'src-openstax-bio',
    tier: 'T0',
    citationLabel: '[1]',
    title: 'OpenStax Biology 2e, Ch. 17.2',
    shortTitle: 'OpenStax Biology 2e',
    displayHost: 'openstax.org/books/biology-2e/pages/17-2',
    url: 'https://openstax.org/details/books/biology-2e',
    license: 'CC BY 4.0',
    statusNote: 'Accepted study source · CC BY 4.0 · counts toward checks',
  },
  {
    id: 'src-nih-crispr',
    tier: 'T1',
    citationLabel: '[Web 1]',
    promotedCitationLabel: '[2]',
    title: 'NIH NHGRI Talking Glossary',
    shortTitle: 'NIH NHGRI Talking Glossary',
    displayHost: 'genome.gov/genetics-glossary/CRISPR',
    url: 'https://www.genome.gov/genetics-glossary/CRISPR',
    statusNote: 'genome.gov/genetics-glossary/CRISPR · web candidate, not yet accepted',
    promotedStatusNote: 'genome.gov/genetics-glossary/CRISPR · accepted study source',
  },
]

const WORST_CASE_SOURCES: readonly LessonSourceItem[] = [
  {
    id: 'src-openstax-bio',
    tier: 'T0',
    citationLabel: '[1]',
    title: 'OpenStax_Biology_2e_Chapter_17_2_Molecular_Genetics_and_Biotechnology_Reference.pdf',
    shortTitle: 'OpenStax_Biology_2e_Ch17_2_Molecular_Genetics_Reference.pdf',
    displayHost: 'openstax.org/books/biology-2e/pages/17-2-molecular-genetics-biotechnology-reference',
    url: 'https://openstax.org/details/books/biology-2e',
    license: 'CC BY 4.0',
    statusNote: 'Accepted study source · CC BY 4.0 · counts toward checks',
  },
  {
    id: 'src-nih-crispr',
    tier: 'T1',
    citationLabel: '[Web 1]',
    promotedCitationLabel: '[2]',
    title: 'genome.gov/genetics-glossary/CRISPR_Ribonucleoprotein_Endonuclease_Talking_Glossary_2026',
    shortTitle: 'genome.gov/genetics-glossary/CRISPR_Ribonucleoprotein_Endonuclease_Talking_Glossary_2026',
    displayHost: 'https://www.genome.gov/genetics-glossary/CRISPR-ribonucleoprotein-endonuclease-reference-2026-extended-path',
    url: 'https://www.genome.gov/genetics-glossary/CRISPR',
    statusNote: 'https://www.genome.gov/genetics-glossary/CRISPR-ribonucleoprotein-endonuclease-reference-2026-extended-path · web candidate, not yet accepted',
    promotedStatusNote: 'https://www.genome.gov/genetics-glossary/CRISPR-ribonucleoprotein-endonuclease-reference-2026-extended-path · accepted study source',
  },
]

const STANDARD_BLOCKS: readonly LessonTeachingBlock[] = [
  {
    id: 'block-t0-pam',
    tier: 'T0',
    sourceId: 'src-openstax-bio',
    heading: 'PAM recognition comes before DNA unwinding',
    bodyBeforeCitation: 'Before Cas9 cuts double-stranded DNA, the ribonucleoprotein scans for a short protospacer adjacent motif (PAM)—5\'-NGG-3\' in Streptococcus pyogenes Cas9—directly downstream of the target site. Only after PAM binding does the guide RNA unwind and pair with the complementary DNA strand, positioning HNH and RuvC nuclease domains to generate a blunt double-strand break three base pairs upstream of the',
    citedAnchorWord: 'PAM.',
    passage: 'SpCas9 requires a 5\'-NGG-3\' PAM directly 3\' of the 20-nucleotide protospacer; upon R-loop formation, HNH cleaves the complementary strand and RuvC cleaves the non-complementary strand 3 bp upstream of the PAM.',
    verifiedLabel: 'Verified passage',
  },
  {
    id: 'block-t1-repair',
    tier: 'T1',
    sourceId: 'src-nih-crispr',
    heading: 'Cellular repair pathways after cleavage',
    bodyBeforeCitation: 'Once Cas9 creates a double-strand break, eukaryotic cells typically repair it through non-homologous end joining (NHEJ), which frequently introduces small insertions or deletions that disrupt a gene, or through homology-directed repair (HDR) when a matching repair template is',
    citedAnchorWord: 'present.',
    passage: 'Cells repair Cas9-induced double-strand breaks mainly via error-prone NHEJ or template-guided HDR, determining whether the outcome is a knockout or a targeted edit.',
    fetchedLabel: 'Fetched web excerpt (not yet accepted)',
    acceptedLabel: 'Accepted study source',
    inlineAcceptCopy: 'Add this page to your study sources for source-checked practice (also in Inspect sources above).',
  },
  {
    id: 'block-t2-analogy',
    tier: 'T2',
    useKind: 'analogy',
    label: 'Not source-checked · model bridge',
    boundaryNote: 'Analogy only · never awards mastery',
    paragraphs: [
      'Think of the PAM sequence as a street address and the guide RNA as the apartment key: Cas9 checks the address before trying the key, saving time across millions of base pairs.',
    ],
  },
]

const STANDARD_PRACTICE: ExploratoryPracticeModel = {
  heading: 'Exploratory practice (ungraded)',
  description: 'Because no study source is accepted yet, Budds will not grade this answer as passed or failed. Use it to test your recall, or accept the web candidate above (or upload your own file) to enable source-backed checks.',
  prompt: 'Explain why NHEJ and HDR lead to different editing outcomes after Cas9 cuts DNA.',
  placeholder: 'Write your thoughts…',
  savedLabel: 'Not source-checked · saved as exploratory note',
  savedBody: 'Stored in your personal notes without recording a mastery pass or failure.',
}

const STANDARD_RECOVERY: RecoveryContentModel = {
  removedSourceName: 'NIH NHGRI Talking Glossary',
}

const WORST_CASE_RECOVERY: RecoveryContentModel = {
  removedSourceName: 'National Human Genome Research Institute Talking Glossary of Genetic Terms — CRISPR',
}

export function buildEmptyKbProvenanceDataset(state: EmptyKbHarnessState): EmptyKbHarnessDataset {
  const isWorst = state === 'break-ui'
  const base: EmptyKbHarnessDataset = {
    state,
    initialStage: 'lesson',
    initialEntryMode: 'scope',
    initialIntent: isWorst ? { ...WORST_CASE_INTENT } : { ...STANDARD_INTENT },
    initialDiscoveryPhase: 'auto-opened',
    initialAutoOpenPaused: false,
    discoveryLanes: STANDARD_LANES.map(lane => ({ ...lane })),
    exploratoryBridge: { ...STANDARD_EXPLORATORY_BRIDGE, paragraphs: [...STANDARD_EXPLORATORY_BRIDGE.paragraphs] },
    sources: (isWorst ? WORST_CASE_SOURCES : STANDARD_SOURCES).map(source => ({ ...source })),
    blocks: STANDARD_BLOCKS.map(block => block.tier === 'T2'
      ? { ...block, paragraphs: [...block.paragraphs] }
      : { ...block }),
    initialPromotedSourceIds: [],
    initialSourceTrayOpen: false,
    initialIntentEditorOpen: false,
    practice: { ...STANDARD_PRACTICE },
    recovery: isWorst ? { ...WORST_CASE_RECOVERY } : { ...STANDARD_RECOVERY },
    initialRecoveryScenario: 'budget',
    showDiscoveryPhaseToggle: false,
    showRecoveryScenarioToggle: false,
  }

  switch (state) {
    case 'lesson':
      return base
    case 'lesson-tray-open':
      return { ...base, initialSourceTrayOpen: true }
    case 'lesson-promoted':
      return { ...base, initialPromotedSourceIds: ['src-nih-crispr'], initialSourceTrayOpen: true }
    case 'lesson-intent-edit':
      return { ...base, initialIntentEditorOpen: true }
    case 'empty':
      return { ...base, initialStage: 'empty', initialEntryMode: 'scope' }
    case 'empty-direct':
      return { ...base, initialStage: 'empty', initialEntryMode: 'direct' }
    case 'discovery-searching':
      return { ...base, initialStage: 'discovery', initialDiscoveryPhase: 'searching', initialAutoOpenPaused: false }
    case 'discovery-auto-opened':
      return { ...base, initialStage: 'discovery', initialDiscoveryPhase: 'auto-opened', initialAutoOpenPaused: false }
    case 'discovery-paused':
      return { ...base, initialStage: 'discovery', initialDiscoveryPhase: 'searching', initialAutoOpenPaused: true }
    case 'not-measurable':
      return {
        ...base,
        initialStage: 'not-measurable',
        sources: [STANDARD_SOURCES[1]!].map(source => ({ ...source })),
      }
    case 'recovery-budget':
      return { ...base, initialStage: 'recovery', initialRecoveryScenario: 'budget' }
    case 'recovery-timeout':
      return { ...base, initialStage: 'recovery', initialRecoveryScenario: 'timeout' }
    case 'recovery-rights':
      return { ...base, initialStage: 'recovery', initialRecoveryScenario: 'rights' }
    case 'break-ui':
      return { ...base, initialStage: 'lesson', initialSourceTrayOpen: true }
  }
}
