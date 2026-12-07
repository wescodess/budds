import { LearnAccessError, LearnBlueprintAuthorityError, LearnTeachingScopeError } from '../../shared/learn-v2-errors'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { ConvexError, convexToJson, v, type ObjectType, type PropertyValidators, type Validator, type Value } from 'convex/values'
import type { QueryCtx, MutationCtx } from '../_generated/server'
import type { Id } from '../_generated/dataModel'
import { TEACHING_MUTATION_FAILURE_VERSION, TEACHING_MUTATION_NAMES, teachingMutationDeniedValidator, teachingMutationFailureSchema, type DeniedHelpAdmission, type TeachingMutationDenied, type TeachingMutationFailureV1, type TeachingMutationName } from './learnV2TeachingMutationContract'
import { LEARN_HELP_ADMISSION_VERSION, LEARN_HELP_LIMITS, LEARN_HELP_OPEN_PHASES, helpAdmissionKey, helpAdmissionValidator, type LearnHelpAdmission, type LearnHelpRequest } from './learnV2HelpContract'
import { getOptionalAuthUserId, requireAuth } from './auth'
import { admitLearnHelpForOwner, admitLearnHelpWithObservedDenialsForOwner, hasOpenLearnHelp, inspectLearnHelpForOwner, recordObservedLearnHelpDenialsForOwner, uncancelledLearnCheckPhase } from './learnV2HelpAdmission'
import { isOpenCheckReadIncomplete, resolveOpenCheckDestinationFromRows } from './learnV2OpenCheckDestination'
import type { OpenCheckDestination } from '../../shared/learn-open-check-destination'
import { canonicalPrivacyJson, privacyDigest } from './learnV2ResponsePrivacy'
import { createResponsePrivacyReadContext, responsePrivacyReadContext } from './learnV2PrivacyReadContext'
import { requireAudioOverviewOrchestrationCredential } from './audioOverviewOrchestrationAuth'
import { messageSigningSecret } from './learnV2MessageProvenance'
import { isCurrentTeachingReadScope } from './learnV2TeachingReadScope'

export function unavailableScope(error: unknown): null {
  if (!(error instanceof LearnAccessError) && !(error instanceof LearnBlueprintAuthorityError) && !(error instanceof LearnTeachingScopeError)) throw error
  return null
}

type ReadScope = LearnHelpRequest['scope']
type Definition<Args extends PropertyValidators, Result> = {
  name: string
  args: Args
  returns?: Validator<Result, 'required', string>
  scope: (ctx: QueryCtx, userId: string, args: ObjectType<Args>) => Promise<ReadScope>
  handler: (ctx: QueryCtx, args: ObjectType<Args>) => Promise<Result>
  metadataFallback?: (ctx: QueryCtx, args: ObjectType<Args>) => Promise<Result | null>
  metadataPreparation?: boolean
  anonymousShare?: boolean
  baselineSessionContent?: (ctx: QueryCtx, userId: string, args: ObjectType<Args>) => Promise<Id<'sessionContent'> | null>
}

function readOnlyTeachingContext(ctx: MutationCtx): QueryCtx {
  const writes = new Set(['insert', 'patch', 'replace', 'delete'])
  const db = new Proxy(ctx.db, {
    has: (target, property) => !writes.has(String(property)) && Reflect.has(target, property),
    get(target, property) {
      if (writes.has(String(property))) throw new Error('Teaching read is unavailable')
      const value: unknown = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return new Proxy(ctx, { get: (target, key) => key === 'db' ? db : Reflect.get(target, key) })
}

function reject(admission: LearnHelpAdmission, revision?: string, checkDestination?: OpenCheckDestination | null): never {
  throw new ConvexError({
    admission,
    ...(revision ? { code: 'help_delivery_required', revision } : {}),
    ...(checkDestination ? { checkDestination } : {}),
  })
}

async function resolveOpenCheckDestination(ctx: QueryCtx | MutationCtx, userId: string, pilotScoped?: true): Promise<OpenCheckDestination | null> {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses || !userId) return null
  try {
    const rows = await uncancelledLearnCheckPhase(ctx, userId, 'test_open', pilotScoped)
      .take(LEARN_HELP_LIMITS.openOpportunities)
    return await resolveOpenCheckDestinationFromRows(ctx, userId, rows, LEARN_HELP_LIMITS.openOpportunities)
  }
  catch (error) {
    if (isOpenCheckReadIncomplete(error)) return null
    throw error
  }
}

async function deliveryRevision(ctx: QueryCtx, userId: string, name: string, args: unknown, scope: ReadScope, value: unknown, pilotScoped?: true) {
  const secret = messageSigningSecret()
  if (!secret) reject({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
  const opportunities: Array<[string, number, string]> = []
  for (const phase of LEARN_HELP_OPEN_PHASES) {
    const rows = await uncancelledLearnCheckPhase(ctx, userId, phase, pilotScoped)
      .take(LEARN_HELP_LIMITS.openOpportunities + 1 - opportunities.length)
    rows.sort((left, right) => left._creationTime - right._creationTime)
    opportunities.push(...rows.map(row => [row._id, row.revision, row.phase] as [string, number, string]))
    if (opportunities.length > LEARN_HELP_LIMITS.openOpportunities) reject({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
  }
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new TextEncoder().encode(canonicalPrivacyJson(convexToJson(['learn-v2.teaching-read.v1', name, args, scope, opportunities, value ?? null] as Value)))
  const signature = await crypto.subtle.sign('HMAC', key, bytes)
  return `hmac-sha256:${Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('')}`
}

export function defineTeachingRead<Args extends PropertyValidators, Result>(definition: Definition<Args, Result>,
  options: { hasContent?: (result: Result) => boolean, metadataBeforeAdmission?: boolean } = {}) {
  const readArgs = (input: ObjectType<Args> & { idempotencyKey: string }) => {
    const values: Record<string, unknown> = input
    return Object.fromEntries(Object.keys(definition.args).filter(key => values[key] !== undefined).map(key => [key, values[key]])) as ObjectType<Args>
  }
  const content = options.hasContent ?? ((result: Result) => result !== null && result !== undefined && (!Array.isArray(result) || result.length > 0))
  const metadata = async (ctx: QueryCtx, args: ObjectType<Args>) => {
    const value = await definition.metadataFallback?.(ctx, args) ?? null
    return value !== null && !content(value) ? value : null
  }
  const request = async (ctx: QueryCtx, args: ObjectType<Args>, key: string, resolve = true) => {
    const userId = await getOptionalAuthUserId(ctx)
    if (!userId) {
      if (definition.anonymousShare && resolve) return { userId: null, scope: await definition.scope(ctx, '', args).catch(unavailableScope), input: null, baselineSessionContent: null }
      return { userId: null, scope: null, input: null, baselineSessionContent: null }
    }
    const scope = resolve ? await definition.scope(ctx, userId, args).catch(unavailableScope) : null
    const baselineSessionContent = await definition.baselineSessionContent?.(ctx, userId, args) ?? null
    return { userId, scope, baselineSessionContent, input: { version: LEARN_HELP_ADMISSION_VERSION, kind: 'replay' as const, scope: scope?.references.length ? scope : null,
      idempotencyKey: await helpAdmissionKey(`${definition.name}:${await privacyDigest(args)}`, key) } }
  }
  const read = {
    args: definition.args,
    ...(definition.returns ? { returns: definition.returns } : {}),
    handler: async (ctx: QueryCtx, args: ObjectType<Args>, pilotScoped?: true) => {
      if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await definition.handler(ctx, args)
      const owner = await getOptionalAuthUserId(ctx)
      ctx = createResponsePrivacyReadContext(ctx, owner ?? 'anonymous_teaching_share').ctx
      const verifiedMetadata = options.metadataBeforeAdmission && await metadata(ctx, args)
      if (verifiedMetadata) return verifiedMetadata

      const contextual = Boolean(owner && await hasOpenLearnHelp(ctx, owner, pilotScoped))
      let authorization = await request(ctx, args, 'query_read_admission', contextual)
      const admission = contextual && authorization.userId && authorization.input
        ? await inspectLearnHelpForOwner(ctx, authorization.userId, authorization.input, authorization.baselineSessionContent)
        : { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' as const }
      if (admission.status === 'denied') {
        const fallback = await metadata(ctx, args)
        if (fallback !== null) return fallback
        const checkDestination = authorization.userId && admission.reasonCode === 'test_open'
          ? await resolveOpenCheckDestination(ctx, authorization.userId, pilotScoped)
          : null
        return reject(admission, undefined, checkDestination)
      }
      let value: Result
      try { value = await definition.handler(ctx, args) }
      catch (error) {
        if (error instanceof LearnTeachingScopeError) {
          return await metadata(ctx, args)
            ?? reject({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
        }
        throw error
      }
      if (content(value) && !contextual) authorization = await request(ctx, args, 'query_read_admission')
      if (content(value) && !isCurrentTeachingReadScope(authorization.scope)) return await metadata(ctx, args)
        ?? reject({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
      if (admission.status !== 'ordinary' && authorization.userId) {
        return await metadata(ctx, args) ?? reject(admission, await deliveryRevision(ctx, authorization.userId, definition.name, args, authorization.scope, value, pilotScoped))
      }
      return value

    },
  }
  const deliver = async (ctx: MutationCtx, args: ObjectType<Args>, key: string, delivery: boolean, pilotScoped?: true) => {
    const ordinary = { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' as const }
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return { admission: ordinary, value: await definition.handler(readOnlyTeachingContext(ctx), args) }
    const owner = await getOptionalAuthUserId(ctx)
    const readCtx = readOnlyTeachingContext(definition.metadataFallback && owner ? responsePrivacyReadContext(ctx, owner) : ctx)
    const verifiedMetadata = options.metadataBeforeAdmission && await metadata(readCtx, args)
    if (verifiedMetadata) return { admission: ordinary, value: verifiedMetadata }
    const contextual = Boolean(owner && await hasOpenLearnHelp(ctx, owner, pilotScoped))
    let authorization = await request(ctx, args, key, contextual)
    const admission = contextual && authorization.userId && authorization.input
      ? await admitLearnHelpForOwner(ctx, authorization.userId, authorization.input, false, authorization.baselineSessionContent)
      : { version: LEARN_HELP_ADMISSION_VERSION, status: 'ordinary' as const }
    const withhold = async (denied: LearnHelpAdmission) => {
      const value = await metadata(readCtx, args)
      if (value !== null) return { admission: ordinary, value }
      const checkDestination = owner && denied.status === 'denied' && denied.reasonCode === 'test_open'
        ? await resolveOpenCheckDestination(readCtx, owner, pilotScoped)
        : null
      return { admission: denied, value, ...(checkDestination ? { checkDestination } : {}) }
    }
    if (admission.status === 'denied') return await withhold(admission)
    let result: Result
    try { result = await definition.handler(readCtx, args) }
    catch (error) {
      if (error instanceof LearnTeachingScopeError) {
        return await withhold({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
      }
      throw error
    }
    if (content(result) && !contextual) authorization = await request(ctx, args, key)
    const { userId, input } = authorization
    if (content(result) && !isCurrentTeachingReadScope(authorization.scope)) return await withhold({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
    if (contextual && delivery && content(result) && LEARN_MEASUREMENT_CAPABILITIES.responses && userId && input) {
      const delivered = await admitLearnHelpForOwner(ctx, userId, input, true, authorization.baselineSessionContent)
      if (delivered.status === 'denied') return await withhold(delivered)
      return { admission: delivered, value: result }
    }
    return { admission, value: result }
  }

  const destinationValidator = v.object({
    href: v.string(),
    topicLabel: v.optional(v.union(v.string(), v.null())),
  })
  const delivery = {
    args: { ...definition.args, idempotencyKey: v.string(), orchestrationToken: v.optional(v.string()) },
    ...(definition.returns ? { returns: v.object({ admission: helpAdmissionValidator, value: v.union(definition.returns, v.null()), checkDestination: v.optional(v.union(destinationValidator, v.null())) }) } : {}),
    handler: async (ctx: MutationCtx, input: ObjectType<Args> & { idempotencyKey: string, orchestrationToken?: string }, pilotScoped?: true) => {
      if (LEARN_MEASUREMENT_CAPABILITIES.responses && definition.metadataPreparation
        && (!definition.anonymousShare || await getOptionalAuthUserId(ctx))) requireAudioOverviewOrchestrationCredential(input.orchestrationToken ?? '')
      return await deliver(ctx, readArgs(input), input.idempotencyKey, true, pilotScoped)
    },
  }
  const preparation = {
    args: { ...definition.args, idempotencyKey: v.string() },
    ...(definition.returns ? { returns: v.object({ admission: helpAdmissionValidator, value: v.union(definition.returns, v.null()), checkDestination: v.optional(v.union(destinationValidator, v.null())) }) } : {}),
    handler: async (ctx: MutationCtx, input: ObjectType<Args> & { idempotencyKey: string }) => {
      if (!definition.metadataPreparation) throw new Error('Content preparation is unavailable')
      return await deliver(ctx, readArgs(input), input.idempotencyKey, false)
    },
  }
  return { query: read, delivery, preparation }
}

function isTeachingMutationFailureData(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (value as Record<string, unknown>).version === TEACHING_MUTATION_FAILURE_VERSION
}

function isTeachingMutationFailureError(error: unknown): boolean {
  return error instanceof ConvexError && isTeachingMutationFailureData(error.data)
}

function parseTeachingMutationFailure(error: unknown): TeachingMutationFailureV1 | null {
  if (!isTeachingMutationFailureError(error)) return null
  const parsed = teachingMutationFailureSchema.safeParse((error as ConvexError<Value>).data)
  if (!parsed.success) throw new Error('Teaching mutation denial proof is invalid')
  return parsed.data
}

function deniedReceipt(admission: DeniedHelpAdmission): TeachingMutationDenied {
  return { admission, value: null }
}

type TeachingMutationWithReturns<Args extends PropertyValidators, Result> = {
  args: Args
  returns: Validator<Result | TeachingMutationDenied, 'required', string>
  handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result | TeachingMutationDenied>
  public: {
    args: Args
    returns: Validator<Result | TeachingMutationDenied, 'required', string>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result | TeachingMutationDenied>
  }
  internal: {
    args: Args
    returns: Validator<Result, 'required', string>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
  }
}

type TeachingMutationWithoutReturns<Args extends PropertyValidators, Result> = {
  args: Args
  returns?: Validator<Result | TeachingMutationDenied, 'required', string>
  handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result | TeachingMutationDenied>
  public: {
    args: Args
    returns?: Validator<Result | TeachingMutationDenied, 'required', string>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result | TeachingMutationDenied>
  }
  internal: {
    args: Args
    returns?: Validator<Result, 'required', string>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
  }
}

export function defineTeachingMutation<Args extends PropertyValidators, Result>(
  definition: Omit<Definition<Args, Result>, 'handler' | 'name' | 'returns'> & {
    name: TeachingMutationName
    returns: Validator<Result, 'required', string>
    subtransaction: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
  },
  options?: { hasContent?: (result: Result) => boolean },
): TeachingMutationWithReturns<Args, Result>
export function defineTeachingMutation<Args extends PropertyValidators, Result>(
  definition: Omit<Definition<Args, Result>, 'handler'> & {
    subtransaction?: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
  },
  options?: { hasContent?: (result: Result) => boolean },
): TeachingMutationWithoutReturns<Args, Result>
export function defineTeachingMutation<Args extends PropertyValidators, Result>(
  definition: Omit<Definition<Args, Result>, 'handler'> & {
    subtransaction?: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
    handler: (ctx: MutationCtx, args: ObjectType<Args>) => Promise<Result>
  },
  options: { hasContent?: (result: Result) => boolean } = {},
): TeachingMutationWithoutReturns<Args, Result> {
  const publicReturns: Validator<Result | TeachingMutationDenied, 'required', string> | undefined = definition.returns
    ? v.union(definition.returns, teachingMutationDeniedValidator)
    : undefined
  const internalHandler = async (ctx: MutationCtx, args: ObjectType<Args>): Promise<Result> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) throw new Error('Teaching mutation subtransaction is unavailable')
    if (!(TEACHING_MUTATION_NAMES as readonly string[]).includes(definition.name)) throw new Error('Teaching mutation subtransaction is unavailable')
    const command = definition.name as TeachingMutationName
    const userId = await requireAuth(ctx)
    const argsDigest = await privacyDigest(convexToJson(args as Value))
    let value: Result
    try {
      value = await definition.handler(ctx, args)
    } catch (error) {
      if (isTeachingMutationFailureError(error)) throw new Error('Teaching mutation failed', { cause: error })
      throw error
    }
    const hasContent = options.hasContent ? options.hasContent(value) : value !== null && value !== undefined
    if (!hasContent) return value
    let current: ReadScope
    try {
      current = await definition.scope(ctx, userId, args).catch(unavailableScope)
    } catch (error) {
      if (isTeachingMutationFailureError(error)) throw new Error('Teaching mutation failed', { cause: error })
      throw error
    }
    if (!isCurrentTeachingReadScope(current)) {
      const admission: DeniedHelpAdmission = { version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' }
      throw new ConvexError<TeachingMutationFailureV1>({
        version: TEACHING_MUTATION_FAILURE_VERSION,
        command,
        argsDigest,
        stage: 'current_scope',
        admission,
        denials: [],
      })
    }
    const delivered = await admitLearnHelpWithObservedDenialsForOwner(ctx, userId, {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'replay',
      scope: current?.references.length ? current : null,
      idempotencyKey: await helpAdmissionKey(command, argsDigest),
    }, true)
    if (delivered.admission.status === 'denied') {
      throw new ConvexError<TeachingMutationFailureV1>({
        version: TEACHING_MUTATION_FAILURE_VERSION,
        command,
        argsDigest,
        stage: 'delivery',
        admission: delivered.admission,
        denials: delivered.denials,
      })
    }
    return value
  }
  const publicHandler = async (ctx: MutationCtx, args: ObjectType<Args>): Promise<Result | TeachingMutationDenied> => {
    if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return await definition.handler(ctx, args)
    if (!(TEACHING_MUTATION_NAMES as readonly string[]).includes(definition.name) || !definition.subtransaction) {
      throw new Error('Teaching mutation subtransaction is unavailable')
    }
    const command = definition.name as TeachingMutationName
    const userId = await requireAuth(ctx)
    const scope = await definition.scope(ctx, userId, args).catch(unavailableScope)
    const argsDigest = await privacyDigest(convexToJson(args as Value))
    const idempotencyKey = await helpAdmissionKey(command, argsDigest)
    const input = {
      version: LEARN_HELP_ADMISSION_VERSION,
      kind: 'replay' as const,
      scope: scope?.references.length ? scope : null,
      idempotencyKey,
    }
    const admission = await admitLearnHelpForOwner(ctx, userId, input)
    if (admission.status === 'denied') return deniedReceipt(admission)
    try {
      return await definition.subtransaction(ctx, args)
    } catch (error) {
      const failure = parseTeachingMutationFailure(error)
      if (!failure) throw error
      if (failure.command !== command
        || failure.argsDigest !== argsDigest
        || (failure.stage === 'current_scope' && (failure.denials.length > 0 || failure.admission.reasonCode !== 'unavailable'))) {
        throw new Error('Teaching mutation denial proof is invalid', { cause: error })
      }
      if (failure.denials.length > 0) {
        await recordObservedLearnHelpDenialsForOwner(ctx, userId, {
          idempotencyKey,
          kind: input.kind,
          reasonCode: failure.admission.reasonCode,
          denials: failure.denials,
        })
      }
      return deniedReceipt(failure.admission)
    }
  }
  const publicDefinition = {
    args: definition.args,
    ...(publicReturns ? { returns: publicReturns } : {}),
    handler: publicHandler,
  }
  const internalDefinition = {
    args: definition.args,
    ...(definition.returns ? { returns: definition.returns } : {}),
    handler: internalHandler,
  }
  return {
    ...publicDefinition,
    public: publicDefinition,
    internal: internalDefinition,
  }
}

export async function assertOrdinaryTeachingRead(ctx: QueryCtx, userId: string, scope: () => Promise<ReadScope>) {
  if (!LEARN_MEASUREMENT_CAPABILITIES.responses) return
  const resolved = await scope()
  if (!isCurrentTeachingReadScope(resolved)) reject({ version: LEARN_HELP_ADMISSION_VERSION, status: 'denied', reasonCode: 'unavailable' })
  const admission = await inspectLearnHelpForOwner(ctx, userId, { version: LEARN_HELP_ADMISSION_VERSION,
    kind: 'replay', scope: resolved, ordinaryOnly: true, idempotencyKey: 'server_teaching_input_read' })
  if (admission.status !== 'ordinary') {
    const checkDestination = admission.status === 'denied' && admission.reasonCode === 'test_open'
      ? await resolveOpenCheckDestination(ctx, userId)
      : null
    reject(admission, undefined, checkDestination)
  }
}
