/// <reference types="vite/client" />
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { expect, test, vi } from 'vitest'
import { internal } from './_generated/api'
import { budgetLearnMutation } from './lib/learnV2AuthorityReads'
import schema from './schema'

vi.mock('../shared/learn-v2-measurement-storage-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared/learn-v2-measurement-storage-manifest')>()
  return {
    ...actual,
    LEARN_MEASUREMENT_CAPABILITIES: Object.freeze({
      enrollment: false,
      delivery: false,
      responses: false,
      scoring: false,
      reports: false,
      todayCanvasChecks: false,
    }),
  }
})

const modules = import.meta.glob('./**/*.ts')

test('budgetLearnMutation.internal returns unavailable without running while responses capability is off', async () => {
  const t = convexTest(schema, modules)
  let ran = false
  const guarded = budgetLearnMutation(
    async () => { throw new Error('dispatch must not run') },
    {
      args: { flag: v.boolean() },
      handler: async (ctx) => {
        ran = true
        await ctx.db.query('users').first()
        return { status: 'ok' as const }
      },
    },
    { status: 'unavailable' as const },
  )

  const { value, metrics } = await t.mutation(async ctx => ({
    value: await guarded.internal.handler(ctx, { flag: true }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))

  expect(ran).toBe(false)
  expect(value).toEqual({ status: 'unavailable' })
  expect(metrics.databaseQueries.used).toBe(0)
  expect(metrics.documentsRead.used).toBe(0)
  expect(metrics.documentsWritten.used).toBe(0)
  expect(metrics.functionsScheduled.used).toBe(0)
})

test('budgetLearnMutation.internal honors explicit allowWhileResponsesOff opt-out', async () => {
  const t = convexTest(schema, modules)
  let ran = false
  const optedOut = budgetLearnMutation(
    async () => { throw new Error('dispatch must not run') },
    {
      args: { flag: v.boolean() },
      handler: async () => {
        ran = true
        return { status: 'ok' as const }
      },
    },
    { status: 'unavailable' as const },
    undefined,
    { allowWhileResponsesOff: true },
  )

  const value = await t.mutation(ctx => optedOut.internal.handler(ctx, { flag: true }))

  expect(ran).toBe(true)
  expect(value).toEqual({ status: 'ok' })
})

test('exported budgeted internals return unavailable with zero reads and writes while capabilities are off', async () => {
  const t = convexTest(schema, modules)
  const presentation = await t.mutation(async ctx => ({
    value: await ctx.runMutation(internal.learnV2Today.recordPresentationWithinBudget, {
      assessmentOpportunityId: '99999learnAssessmentOpportunities' as never,
      ledgerRevision: 1,
    }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))

  expect(presentation.value).toEqual({ status: 'unavailable' })
  expect(presentation.metrics.databaseQueries.used).toBe(0)
  expect(presentation.metrics.documentsRead.used).toBe(0)
  expect(presentation.metrics.documentsWritten.used).toBe(0)
  expect(presentation.metrics.functionsScheduled.used).toBe(0)

  const retryAdmissionWithinBudget = makeFunctionReference<'mutation', { userId: string }, null>(
    'learnV2MeasurementDueWork:retryAdmissionWithinBudget',
  )
  const retry = await t.mutation(async ctx => ({
    value: await ctx.runMutation(retryAdmissionWithinBudget, {
      userId: 'https://auth.example.com|owner',
    }),
    metrics: await ctx.meta.getTransactionMetrics(),
  }))

  expect(retry.value).toBeNull()
  expect(retry.metrics.databaseQueries.used).toBe(0)
  expect(retry.metrics.documentsRead.used).toBe(0)
  expect(retry.metrics.documentsWritten.used).toBe(0)
  expect(retry.metrics.functionsScheduled.used).toBe(0)
})
