import { api, internal } from '../../../../convex/_generated/api'
import type { Id } from '../../../../convex/_generated/dataModel'
import { seedOrdinaryCanvas } from '../../../fixtures/learn-v2-ordinary-canvas'
import type { Backend } from '../../convex-test-adapter'
import { CLOCK } from '../../environment'
import type { Input } from '../../model'

const identity = {
  name: 'Ordinary learner',
  tokenIdentifier: 'https://fixture.invalid|teaching-mutation-parity-learner',
}

const settings = {
  shuffleQuestions: false,
  showAllQuestions: false,
  immediateFeedback: true,
} as const

function missingId<Table extends 'quizzes' | 'quizQuestions' | 'quizAttempts' | 'studySessions'>(table: Table): Id<Table> {
  return `19999${table}` as Id<Table>
}

async function seedQuiz(t: Backend) {
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  const folderId = await owner.mutation(api.folders.createFolder, { name: 'Parity quiz folder' })
  return await t.run(async (ctx) => {
    const documentId = await ctx.db.insert('documents', {
      userId: identity.tokenIdentifier,
      folderId,
      filename: 'biology.pdf',
      status: 'success',
      fileSize: 128,
      contentHash: 'a'.repeat(64),
      sourceRevision: 'rev-1',
    })
    const quizId = await ctx.db.insert('quizzes', {
      userId: identity.tokenIdentifier,
      folderId,
      title: 'Cell Biology',
      difficulty: 'medium',
      questionCount: 1,
      status: 'ready',
    })
    const questionId = await ctx.db.insert('quizQuestions', {
      quizId,
      userId: identity.tokenIdentifier,
      order: 0,
      type: 'multiple-choice',
      question: 'What do mitochondria produce?',
      options: ['ATP', 'DNA'],
      correctAnswer: 'ATP',
      explanation: 'Mitochondria produce ATP.',
      sourceDocumentId: documentId,
      sourceFilename: 'biology.pdf',
    })
    return { folderId, documentId, quizId, questionId }
  })
}

async function seedQuizWithAttempt(t: Backend) {
  const base = await seedQuiz(t)
  const attemptId = await t.run(async (ctx) => {
    const id = await ctx.db.insert('quizAttempts', {
      userId: identity.tokenIdentifier,
      quizId: base.quizId,
      score: 0,
      total: 1,
      status: 'in_progress',
      settingsSnapshot: settings,
      currentQuestionIndex: 0,
      startedAt: CLOCK,
      questionOrder: [base.questionId],
    })
    await ctx.db.patch(base.quizId, { latestAttemptStatus: 'in_progress' })
    return id
  })
  return { ...base, attemptId }
}

async function seedStartedSession(t: Backend) {
  const owner = t.withIdentity(identity)
  await owner.mutation(api.users.upsertUser, {})
  await t.mutation(internal.learnV2Access.setCohortEntitlement, { tokenIdentifier: identity.tokenIdentifier, enabled: true })
  return await t.run(async (ctx) => {
    const graph = await seedOrdinaryCanvas(ctx, identity.tokenIdentifier)
    await ctx.db.patch(graph.studySessionId, {
      status: 'in_progress',
      startedSessionContentId: graph.sessionContentId,
      startedSessionContentRevision: 1,
    })
    return { studySessionId: graph.studySessionId, revision: 2 }
  })
}

const disabledUpdateQuiz = async (): Promise<Input> => ({
  identity,
  args: { quizId: missingId('quizzes'), title: 'Disabled rename' },
})
const disabledUpdateQuestion = async (): Promise<Input> => ({
  identity,
  args: { questionId: missingId('quizQuestions'), question: 'Disabled edit' },
})
const disabledStartAttempt = async (): Promise<Input> => ({
  identity,
  args: { quizId: missingId('quizzes'), settings },
})
const disabledSubmitAnswer = async (): Promise<Input> => ({
  identity,
  args: { attemptId: missingId('quizAttempts'), questionId: missingId('quizQuestions'), userAnswer: 'ATP' },
})
const disabledSubmitAllAnswers = async (): Promise<Input> => ({
  identity,
  args: { attemptId: missingId('quizAttempts'), answers: [{ questionId: missingId('quizQuestions'), userAnswer: 'ATP' }] },
})
const disabledSubmitAttempt = async (): Promise<Input> => ({
  identity,
  args: { quizId: missingId('quizzes'), answers: [{ questionId: missingId('quizQuestions'), response: 'ATP' }] },
})
const disabledRecordAssistance = async (): Promise<Input> => ({
  identity,
  args: { studySessionId: missingId('studySessions'), expectedSessionRevision: 1, kind: 'substantive_hint' },
})

const scheduled = (fn: () => Promise<Input>) => async (): Promise<Input> => {
  const { identity: _identity, ...rest } = await fn()
  return rest
}

export const setup = {
  async 'quizzes-update-quiz'(t) {
    const { quizId } = await seedQuiz(t)
    return { identity, args: { quizId, title: 'Updated Cell Biology', description: 'Cellular energy overview' } }
  },
  async 'quizzes-update-question'(t) {
    const { questionId } = await seedQuiz(t)
    return { identity, args: { questionId, explanation: 'Mitochondria synthesize ATP.' } }
  },
  async 'quizzes-start-attempt'(t) {
    const { quizId } = await seedQuiz(t)
    return { identity, args: { quizId, settings } }
  },
  async 'quizzes-submit-answer'(t) {
    const { attemptId, questionId } = await seedQuizWithAttempt(t)
    return { identity, args: { attemptId, questionId, userAnswer: 'ATP' } }
  },
  async 'quizzes-submit-all-answers'(t) {
    const { attemptId, questionId } = await seedQuizWithAttempt(t)
    return { identity, args: { attemptId, answers: [{ questionId, userAnswer: 'ATP' }] } }
  },
  async 'quizzes-submit-attempt'(t) {
    const { quizId, questionId } = await seedQuiz(t)
    return { identity, args: { quizId, answers: [{ questionId, response: 'ATP' }] } }
  },
  async 'mastery-record-assistance-use'(t) {
    const { studySessionId, revision } = await seedStartedSession(t)
    return { identity, args: { studySessionId, expectedSessionRevision: revision, kind: 'substantive_hint' } }
  },

  'quizzes-update-quiz-subtx-disabled': disabledUpdateQuiz,
  'scheduled-quizzes-update-quiz-subtx-disabled': scheduled(disabledUpdateQuiz),
  'quizzes-update-question-subtx-disabled': disabledUpdateQuestion,
  'scheduled-quizzes-update-question-subtx-disabled': scheduled(disabledUpdateQuestion),
  'quizzes-start-attempt-subtx-disabled': disabledStartAttempt,
  'scheduled-quizzes-start-attempt-subtx-disabled': scheduled(disabledStartAttempt),
  'quizzes-submit-answer-subtx-disabled': disabledSubmitAnswer,
  'scheduled-quizzes-submit-answer-subtx-disabled': scheduled(disabledSubmitAnswer),
  'quizzes-submit-all-answers-subtx-disabled': disabledSubmitAllAnswers,
  'scheduled-quizzes-submit-all-answers-subtx-disabled': scheduled(disabledSubmitAllAnswers),
  'quizzes-submit-attempt-subtx-disabled': disabledSubmitAttempt,
  'scheduled-quizzes-submit-attempt-subtx-disabled': scheduled(disabledSubmitAttempt),
  'mastery-record-assistance-subtx-disabled': disabledRecordAssistance,
  'scheduled-mastery-record-assistance-subtx-disabled': scheduled(disabledRecordAssistance),
} satisfies Record<string, (t: Backend) => Promise<Input>>
