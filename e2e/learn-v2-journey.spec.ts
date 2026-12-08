import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import { runLearningJourney } from './helpers/learning-journey'

type ConvexWireFrame = {
  type?: string
  udfPath?: string
  modifications?: Array<{
    type?: string
    udfPath?: string
    queryId?: number
    value?: unknown
  }>
}

test('learner can advance the Learn V2 mastery journey through production UI', async ({ page, request }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  const observedSessionPayloads: Array<{ query: string, raw: string }> = []
  const allReceivedFrames: string[] = []

  page.on('websocket', (socket) => {
    const subscribedQueries = new Map<number, string>()
    socket.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') return
      try {
        const frame = JSON.parse(payload) as ConvexWireFrame
        if (frame.type === 'ModifyQuerySet') {
          for (const mod of frame.modifications ?? []) {
            if (mod.type === 'Add' && typeof mod.queryId === 'number' && typeof mod.udfPath === 'string') {
              subscribedQueries.set(mod.queryId, mod.udfPath.replace(/\.js:/, ':'))
            }
          }
        }
      }
      catch {
        // Ignore non-JSON frames
      }
    })
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload !== 'string') return
      allReceivedFrames.push(payload)
      try {
        const frame = JSON.parse(payload) as ConvexWireFrame
        if (frame.type === 'Transition') {
          for (const mod of frame.modifications ?? []) {
            if (typeof mod.queryId !== 'number' || mod.value === undefined) continue
            const queryName = subscribedQueries.get(mod.queryId)
            if (queryName === 'learnV2SessionContent:getSessionContent' || queryName === 'learnV2Journey:getSessionCandidate') {
              observedSessionPayloads.push({
                query: queryName,
                raw: JSON.stringify(mod.value),
              })
            }
          }
        }
      }
      catch {
        // Ignore non-JSON frames
      }
    })
  })

  await runLearningJourney(page, request)

  // D15 AC2/AC4/AC6: verify real Convex wire projections on this D-capable deployment
  expect(observedSessionPayloads.length, 'expected live serialized session projections over Convex WebSocket').toBeGreaterThan(0)
  for (const frame of allReceivedFrames) {
    expect(frame).not.toContain('referenceSolution')
    expect(frame).not.toContain('scoringSpecPayload')
  }
  // Phase D controls remain default-off in production builds; baseline replay must not emit active Phase D projections
  for (const entry of observedSessionPayloads) {
    expect(entry.raw).not.toContain('"version":"learn.teaching-api.v1"')
  }
  await expect(page.getByTestId('learn-session-flow')).toHaveCount(0)

  // D15 AC1: live rendered Learn V2 session surface meets WCAG 2.1 AA and mobile 390x844 reflow
  const axe = await new AxeBuilder({ page })
    .include('main')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(axe.violations).toEqual([])

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByTestId('learn-v2-next-review-panel')).toBeVisible()
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1)
})
