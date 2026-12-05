import type { LearnV2AssessmentContract } from '../../shared/learn-v2-blueprint'
import { LEARN_V2_MASTERY_LOOP_BLOCKS, LEARN_V2_SESSION_CONTENT_VERSION, type LearnV2SessionContentCandidate } from '../../shared/learn-v2-session-content'

export const EQUAL_GROUPS_PACK = 'learn-v2.equal-groups.fixture.v1'
export const EQUAL_GROUPS_RENDERER = 'learn-v2.equal-groups.renderer.v1'
export const EQUAL_GROUPS_LOSS_RENDERER = 'learn-v2.equal-groups.loss-fixture.v1'
export const EQUAL_GROUPS_SOURCE = Object.freeze({
  origin: 'user_url',
  externalKey: EQUAL_GROUPS_PACK,
  revision: 'equal-groups.source.v1',
  locator: 'Equal groups rule',
  text: 'Multiply the number of equal groups by the number in each group. Two baskets with three apples each contain six items.',
} as const)

type GroupCase = Readonly<{ seed: string, groups: number, size: number, container: string, containers: string, items: string }>
const teachingCases = Object.freeze({
  example: Object.freeze({ seed: 'teach-baskets', groups: 2, size: 3, container: 'basket', containers: 'baskets', items: 'apples' }),
  practice: Object.freeze({ seed: 'teach-rows', groups: 4, size: 8, container: 'row', containers: 'rows', items: 'chairs' }),
  application: Object.freeze({ seed: 'teach-parcels', groups: 7, size: 11, container: 'parcel', containers: 'parcels', items: 'parts' }),
} satisfies Record<string, GroupCase>)

const checkCases = Object.freeze({
  A: Object.freeze({ seed: 'cold-trays', groups: 3, size: 9, container: 'tray', containers: 'trays', items: 'seedlings' }),
  B: Object.freeze({ seed: 'day-seven-shelves', groups: 5, size: 6, container: 'shelf', containers: 'shelves', items: 'jars' }),
  C: Object.freeze({ seed: 'day-thirty-crates', groups: 10, size: 12, container: 'crate', containers: 'crates', items: 'tiles' }),
  D: Object.freeze({ seed: 'reserve-racks', groups: 13, size: 6, container: 'rack', containers: 'racks', items: 'towels' }),
} satisfies Record<string, GroupCase>)

export function equalGroupsCheckCase(label: string) {
  switch (label) {
    case 'A': case 'B': case 'C': case 'D': return checkCases[label]
    default: return null
  }
}

function givens(value: GroupCase) {
  return `${value.groups} ${value.containers} each hold ${value.size} ${value.items}.`
}

function steps(value: GroupCase) {
  return {
    addition: Array.from({ length: value.groups }, () => value.size).join(' + '),
    expression: `${value.groups} × ${value.size}`,
    total: value.groups * value.size,
  }
}

function teachingPrompt(value: GroupCase) {
  return `${givens(value)} How many ${value.items} are there in all?`
}

const teachingCriterion = { key: 'accuracy', description: 'Multiply the group count by the number in each group.', weightPercent: 100 }
export function renderEqualGroupsSession(sourceSnapshotId: string): LearnV2SessionContentCandidate {
  const rubric: LearnV2AssessmentContract = {
    version: 'learn-v2.assessment.v1', kind: 'machine_checkable', responseFormat: 'short_text',
    instructions: 'Show the product and give the total in items.', passingScorePercent: 80, criteria: [{ ...teachingCriterion }],
  }
  const example = steps(teachingCases.example)
  const content = [
    'Recall what it means for every group to have the same size.',
    'Find the total number of items in equal groups.',
    'Explain why adding equal groups gives a total.',
    'Multiply the number of groups by the size of each group.',
    `${givens(teachingCases.example)} Add ${example.addition} or multiply ${example.expression}. The total is ${example.total} items.`,
    teachingPrompt(teachingCases.practice),
    teachingPrompt(teachingCases.application),
    'Explain how you chose the quantities to multiply.',
    'Use the number of items in a single group for the group size.',
    'Next time, distinguish the group count from the group size.',
  ]
  return {
    version: LEARN_V2_SESSION_CONTENT_VERSION, generatorVersion: EQUAL_GROUPS_RENDERER, assessmentRubric: rubric,
    blocks: LEARN_V2_MASTERY_LOOP_BLOCKS.map((kind, order) => ({ kind, order, content: content[order]!, claimOrders: [0] })),
    claims: [{ order: 0, claim: 'Multiplication counts the items in equal groups.', supportSourceSnapshotIds: [sourceSnapshotId] }],
  }
}

export function equalGroupsTeachingSolution(generatorVersion: string | undefined, prompt: string) {
  if (generatorVersion === EQUAL_GROUPS_RENDERER) {
    const value = [teachingCases.practice, teachingCases.application].find(value => teachingPrompt(value) === prompt)
    if (value) return `${steps(value).total} items`
  }
  return prompt
}

export function renderEqualGroupsQuiz() {
  const question = teachingPrompt(teachingCases.application)
  return {
    title: 'Equal groups practice', order: 0, type: 'free-response',
    question, correctAnswer: equalGroupsTeachingSolution(EQUAL_GROUPS_RENDERER, question),
  } as const
}

export function isEqualGroupsRenderer(version: string) {
  return version === EQUAL_GROUPS_RENDERER || version === EQUAL_GROUPS_LOSS_RENDERER
}

export function renderEqualGroupsCheck(label: string, lossFixture = false) {
  const value = equalGroupsCheckCase(label)
  if (!value) return null
  const solution = steps(value)
  const claims = [
    { part: 'stimulus' as const, claim: 'The stimulus specifies the count and size of equal groups.' },
    { part: lossFixture ? 'rubric' as const : 'key' as const, claim: 'The total is the product of those quantities.' },
    { part: 'solution' as const, claim: 'Repeated addition and multiplication give the same total.' },
  ].map((entry, order) => ({ ...entry, order, revision: 1 }))
  return {
    formLabel: label, reserve: label === 'D',
    prompt: `Find the total number of ${value.items} in the ${value.containers}. ${lossFixture ? 'Show the multiplication step and give the total in items.' : 'Give the total in items.'}`,
    declaredStimulus: givens(value),
    responseSpec: lossFixture ? { kind: 'bounded_rubric' as const, version: 'equal-groups.response.v1', maxCodeUnits: 12000 as const }
      : { kind: 'numeric' as const, version: 'equal-groups.response.v1', unit: 'items' },
    privateScoring: lossFixture ? { kind: 'bounded_rubric' as const, keyInsufficientReason: 'Synthetic loss exercise also requests the multiplication step.',
      criteria: [{ ...teachingCriterion }] }
      : { kind: 'numeric' as const, expected: solution.total, unit: 'items', absoluteTolerance: 0, relativeTolerance: 0, normalizationVersion: 'equal-groups.exact.v1' },
    referenceSolution: `${solution.expression} = ${solution.total} items.`,
    derivation: `${solution.addition} = ${solution.total} items.`,
    claims,
  }
}
