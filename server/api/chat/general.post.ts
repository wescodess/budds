import { definePilotRoute } from '../../utils/pilot-space-route'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../../shared/learn-v2-measurement-storage-manifest'
import type { ChatMessage } from '../../utils/ai-gateway'
import { createHelpAdmissionGuard } from '../../utils/learn-v2-help-admission'
import { messageProvenance } from '../../utils/message-provenance'
import { normalizeAssistantCitations } from '../../../shared/assistant-citations'
import type { LearnHelpReference } from '../../../convex/lib/learnV2HelpContract'

const SYSTEM_PROMPT = `You are Budds, a warm, encouraging study companion.
You help students think through problems, learn new concepts, and draft ideas.
Be concise, friendly, and honest about uncertainty.
When asked something that would benefit from course materials, mention the student can open one of their course folders to get sourced answers.`

export default definePilotRoute(async (event) => {
  const userId = getConvexTokenIdentifier(event)

  const body = await readBody<{
    query: string
    model: string
    history?: ChatMessage[]
    temperature?: number
    max_tokens?: number
    target?: Extract<LearnHelpReference, { kind: 'folder' | 'learning_void' }>
  }>(event)

  if (!body.query?.trim()) {
    throw createError({ statusCode: 400, message: 'query is required' })
  }

  if (!body.model?.trim()) {
    throw createError({ statusCode: 400, message: 'model is required' })
  }

  // Client history/session assertions cannot establish unrelated context.
  const target = body.target
  if (target !== undefined && (!target || !['folder', 'learning_void'].includes(target.kind) || typeof target.id !== 'string')) {
    throw createError({ statusCode: 400, message: 'Invalid chat target' })
  }
  const authorizeHelp = createHelpAdmissionGuard(event, { kind: 'chat', scope: null, ...(target ? { pilotTarget: target } : {}) })
  await authorizeHelp()

  const requestedModel = body.model
  let modelFallback: { requested: string; actual: string } | undefined
  if (!isAllowedModel(requestedModel)) {
    body.model = SERVER_DEFAULT_MODEL
    modelFallback = { requested: requestedModel, actual: SERVER_DEFAULT_MODEL }
  }

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
  ]

  if (body.history?.length) {
    const safeHistory = body.history.filter(
      (m): m is ChatMessage => m.role === 'user' || m.role === 'assistant',
    )
    messages.push(...safeHistory)
  }

  messages.push({ role: 'user', content: body.query })

  const completionParams = {
    messages,
    redactUpstreamErrorBody: LEARN_MEASUREMENT_CAPABILITIES.responses,
    temperature: body.temperature,
    max_tokens: body.max_tokens,
  }

  let completion: Awaited<ReturnType<typeof generateCompletion>>
  try {
    completion = await generateCompletion({ model: body.model, ...completionParams })
  }
  catch (err) {
    if (body.model !== SERVER_DEFAULT_MODEL) {
      await authorizeHelp()
      modelFallback = { requested: body.model, actual: SERVER_DEFAULT_MODEL }
      completion = await generateCompletion({ model: SERVER_DEFAULT_MODEL, ...completionParams })
    }
    else {
      throw err
    }
  }

  const rawAnswer = completion.choices[0]?.message?.content ?? ''
  const answer = LEARN_MEASUREMENT_CAPABILITIES.responses ? normalizeAssistantCitations(rawAnswer) : rawAnswer
  const provenance = await messageProvenance(event, userId, answer, [], Boolean(body.history?.length), false)
  await authorizeHelp(Boolean(answer))
  return {
    answer,
    ...(provenance ? { provenance } : {}),
    model: completion.model,
    usage: completion.usage,
    ...(modelFallback && { modelFallback }),
  }
})
