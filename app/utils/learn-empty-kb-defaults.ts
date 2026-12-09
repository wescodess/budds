import type {
  DiscoveryLaneState,
  ExploratoryPracticeModel,
  RecoveryContentModel,
  T2TeachingBlock,
  VoidIntentState,
} from './learn-empty-kb-provenance'

export const DEFAULT_EMPTY_KB_DISCOVERY_LANES: readonly DiscoveryLaneState[] = Object.freeze([
  { id: 'shared_packs', label: '1. Shared packs', status: 'completed', detail: '0 matches' },
  { id: 'open_oer', label: '2. Open OER', status: 'active', detail: '1 source indexing…', searchingDetail: 'Checking open libraries…' },
  { id: 'citations', label: '3. Citations', status: 'pending', detail: 'Next if needed' },
  { id: 'web_search', label: '4. Web search', status: 'held_back', detail: 'Held back' },
])

export const DEFAULT_EMPTY_KB_EXPLORATORY_BRIDGE: T2TeachingBlock = Object.freeze({
  id: 'default-exploratory-bridge',
  tier: 'T2',
  useKind: 'prerequisite_bridge',
  label: 'Not source-checked · model bridge',
  boundaryNote: 'Upgrades automatically when sources land',
  heading: 'Exploratory orientation',
  paragraphs: [
    'While Budds checks open libraries for study sources, this unverified overview helps orient you around your stated Void intent.',
  ],
  footerLeft: 'Exploratory orientation only · never awards mastery',
  footerRight: 'Will replace with cited passages automatically',
})

export const DEFAULT_EMPTY_KB_PRACTICE: ExploratoryPracticeModel = Object.freeze({
  heading: 'Exploratory practice (ungraded)',
  description: 'Because no study source is accepted yet, Budds will not grade this answer as passed or failed. Use it to test your recall, or accept a candidate source (or upload your own file) to enable source-backed checks.',
  prompt: 'Summarize the core idea you want to test yourself on in your own words.',
  placeholder: 'Write your thoughts…',
  savedLabel: 'Not source-checked · saved as exploratory note',
  savedBody: 'Stored in your personal notes without recording a mastery pass or failure.',
})

export const DEFAULT_EMPTY_KB_RECOVERY: RecoveryContentModel = Object.freeze({
  removedSourceName: 'Previously accepted source',
})

export function createInitialEmptyKbIntent(initialTitle = ''): VoidIntentState {
  return {
    title: initialTitle,
    familiarity: 'Heard the terms',
    focus: '',
  }
}
