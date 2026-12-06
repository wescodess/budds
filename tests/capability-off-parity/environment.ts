import { Buffer } from 'node:buffer'
import process from 'node:process'
import type { OutboundRequest, OutboundResponder } from './model'

export const SITE = 'https://budds.parity.invalid'
export const CONVEX = 'https://backend.parity.invalid'
export const CLOCK = Date.UTC(2026, 9, 1, 12)
const TEST_CALENDAR_TOKEN_KEY = Buffer.alloc(32, 0).toString('base64')

// Nitro's locked platform detector probes these even in the in-process
// runtime. Each platform is explicitly absent for the fixture.
const platforms = `
  AC_APPCIRCLE AI_AGENT APPCENTER_BUILD_ID APPVEYOR AUGMENT_AGENT AWS_APP_ID BITBUCKET_COMMIT BITRISE_IO
  BUDDY_WORKSPACE_ID BUILDKITE CF_BUILD_ID CF_PAGES CIRCLECI CIRRUS_CI CI_MERGE_REQUEST_ID CLAUDECODE
  CLAUDE_CODE CLEAVR CLOUD_RUN_JOB CODEBUILD_BUILD_ARN CODESANDBOX_HOST CODESANDBOX_SSE CODESPHERE_APP_ID
  CODEX_SANDBOX CODEX_THREAD_ID COPILOT_AGENT COPILOT_CLI CURSOR_AGENT DENO_DEPLOY DENO_DEPLOYMENT_ID DRONE
  DRONE_BUILD_EVENT DSARI EDITOR EO_PAGES_CI FIREBASE_APP_HOSTING GEMINI_CLI GITHUB_ACTIONS GITLAB_CI GOOSE_PROVIDER
  GO_PIPELINE_LABEL HUDSON_URL INPUT_AZURE_STATIC_WEB_APPS_API_TOKEN JENKINS_URL JUNIE_DATA JUNIE_SHIM_PATH K_SERVICE
  LAYERCI MAGNUM MINIMAL MODE NETLIFY NETLIFY_LOCAL NEVERCODE NOW_BUILDER OPENCODE PATH RAILWAY_PROJECT_ID
  RAILWAY_SERVICE_ID RENDER REPL_ID SAILCI SCREWDRIVER SEMAPHORE SHELL SHIPPABLE STACKBLITZ STORMKIT
  STRIDER SYSTEM_TEAMFOUNDATIONCOLLECTIONURI TDDIUM TRAVIS VERCEL VERCEL_ENV WORKERS_CI ZEABUR bamboo_planKey
`.trim().split(/\s+/u)

export const environment: Readonly<Record<string, string | null>> = Object.freeze({
  ...Object.fromEntries(platforms.map(key => [key, null])),
  NODE_ENV: 'production',
  TZ: 'UTC',
  CI: null,
  SITE_URL: SITE,
  CONVEX_SITE_URL: CONVEX,
  CONVEX_URL: CONVEX,
  CONVEX_CLOUD_URL: CONVEX,
  NUXT_PUBLIC_CONVEX_URL: CONVEX,
  NUXT_PUBLIC_SITE_URL: SITE,
  AUTH_PROXY_TARGET_URL: CONVEX,
  // The runtime and the Nuxt integration consume different keys.
  BETTER_AUTH_SECRET: 'parity-fixture/' + 'a'.repeat(32),
  NUXT_BETTER_AUTH_SECRET: 'parity-fixture/' + 'a'.repeat(32),
  BETTER_AUTH_SECRETS: null,
  BETTER_AUTH_TELEMETRY_DEBUG: null,
  BETTER_AUTH_TELEMETRY_ENDPOINT: null,
  BETTER_AUTH_TRUSTED_ORIGINS: null,
  AWS_AUTH_SCHEME_PREFERENCE: null,
  AWS_CONFIG_FILE: null,
  AWS_DEFAULTS_MODE: null,
  AWS_EXECUTION_ENV: null,
  AWS_LAMBDA_BENCHMARK_MODE: null,
  AWS_LAMBDA_FUNCTION_NAME: null,
  AWS_LAMBDA_MAX_CONCURRENCY: null,
  AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA: null,
  AWS_MAX_ATTEMPTS: null,
  AWS_PROFILE: null,
  AWS_REQUEST_CHECKSUM_CALCULATION: null,
  AWS_RESPONSE_CHECKSUM_VALIDATION: null,
  AWS_RETRY_MODE: null,
  AWS_S3_DISABLE_EXPRESS_SESSION_AUTH: null,
  AWS_S3_USE_ARN_REGION: null,
  AWS_SDK_JS_TYPESCRIPT_DETECTION_DISABLED: null,
  AWS_SDK_UA_APP_ID: null,
  AWS_SHARED_CREDENTIALS_FILE: null,
  AWS_USE_DUALSTACK_ENDPOINT: null,
  AWS_USE_FIPS_ENDPOINT: null,
  HOME: null,
  HOMEDRIVE: null,
  HOMEPATH: null,
  NODE_TLS_REJECT_UNAUTHORIZED: null,
  USERPROFILE: null,
  _X_AMZN_TRACE_ID: null,
  SMITHY_NEW_RETRIES_2026: null,
  GOOGLE_CLIENT_ID: 'fixture-google-client',
  GOOGLE_CLIENT_SECRET: 'fixture-google-value',
  LEARN_V2_ENABLED: 'true',
  LEARN_V2_CALENDAR_ENABLED: 'true',
  LEARN_V2_BLUEPRINT_PROVIDER_ENABLED: 'false',
  LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED: 'false',
  LEARN_V2_TAVILY_SEARCH_ENABLED: 'true',
  TAVILY_API_KEY: 'ci-only-tavily-api-key',
  TAVILY_PROJECT_ID: null,
  LEARN_V2_CALIBRATION_MODEL: 'ci-only-calibration-model',
  LEARN_V2_MASTERY_MODEL: null,
  LEARN_V2_SESSION_CONTENT_MODEL: null,
  LEARN_V2_BLUEPRINT_MODEL: null,
  LEARN_V2_CALENDAR_WEBHOOK_URL: `${CONVEX}/learn-v2/calendar/webhook`,
  ADAPTIVE_ROUTING_EXPERIMENT_ENABLED: 'false',
  LEARN_ADAPTIVE_V2_PILOT_MANIFEST: 'adaptive-v2-pilot.v1',
  BUDDS_E2E_MODE: 'false',
  BUDDS_E2E_AUTH_TOKEN: null,
  NUXT_TELEMETRY_DISABLED: '1',
  NUXT_AUTH_PROXY_TARGET_URL: null,
  CF_PAGES_URL: null,
  NUXT_APPLICATION_ENVIRONMENT: null,
  CF_PAGES_ENVIRONMENT: null,
  CF_PAGES_BRANCH: null,
  NUXT_LEARNING_DECISION_MODE: null,
  NUXT_QUIZ_SEMANTIC_ACTIVATION_MANIFEST: null,
  NUXT_CLOUDFLARE_ACCOUNT_ID: 'ci-only-cf-account-000000000000',
  CF_ACCOUNT_ID: 'ci-only-cf-account-000000000000',
  NUXT_CLOUDFLARE_AI_GATEWAY_ID: 'ci-only-ai-gateway',
  CLOUDFLARE_AI_GATEWAY_ID: 'ci-only-ai-gateway',
  NUXT_CLOUDFLARE_AI_GATEWAY_API_KEY: null,
  CLOUDFLARE_AI_GATEWAY_API_KEY: null,
  NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE: 'ci-only-ai-search',
  CLOUDFLARE_AI_SEARCH_INSTANCE: 'ci-only-ai-search',
  NUXT_CLOUDFLARE_AI_SEARCH_TOKEN: 'ci-only-ai-search-token-00000000',
  CLOUDFLARE_AI_SEARCH_TOKEN: 'ci-only-ai-search-token-00000000',
  NUXT_CLOUDFLARE_WORKERS_AI_TOKEN: null,
  CLOUDFLARE_WORKERS_AI_TOKEN: null,
  NUXT_OPENROUTER_API_KEY: 'ci-only-openrouter-key-0000000000',
  OPENROUTER_API_KEY: 'ci-only-openrouter-key-0000000000',
  NUXT_R2_ENDPOINT: 'https://r2.parity.invalid',
  R2_ENDPOINT: 'https://r2.parity.invalid',
  NUXT_R2_ACCESS_KEY_ID: 'ci-only-r2-access-key-00000000',
  R2_ACCESS_KEY_ID: 'ci-only-r2-access-key-00000000',
  NUXT_R2_SECRET_ACCESS_KEY: 'ci-only-r2-secret-key-0000000000',
  R2_SECRET_ACCESS_KEY: 'ci-only-r2-secret-key-0000000000',
  NUXT_R2_BUCKET_NAME: 'ci-only-r2-bucket',
  R2_BUCKET_NAME: 'ci-only-r2-bucket',
  NUXT_CALENDAR_TOKEN_ENCRYPTION_KEY: TEST_CALENDAR_TOKEN_KEY,
  CALENDAR_TOKEN_ENCRYPTION_KEY: TEST_CALENDAR_TOKEN_KEY,
  NUXT_AUDIO_OVERVIEW_JOB_SECRET: 'ci-only-audio-job-secret-000000000000',
  AUDIO_OVERVIEW_JOB_SECRET: 'ci-only-audio-job-secret-000000000000',
  NUXT_AUDIO_OVERVIEW_WORKER_TOKEN: 'ci-only-worker-token-0000000000000000',
  AUDIO_OVERVIEW_WORKER_TOKEN: 'ci-only-worker-token-0000000000000000',
  NUXT_QUIZ_ASSESSMENT_WRITE_SECRET: 'ci-only-quiz-assessment-write-secret-0000',
  QUIZ_ASSESSMENT_WRITE_SECRET: 'ci-only-quiz-assessment-write-secret-0000',
  QUIZ_GRADING_MODE: null,
  NUXT_DIA_SERVER_URL: null,
  DIA_SERVER_URL: null,
  NUXT_DIA_START_FUNCTION_URL: null,
  DIA_START_FUNCTION_URL: null,
  NUXT_AUDIO_OVERVIEW_WORKER_URL: null,
  AUDIO_OVERVIEW_WORKER_URL: null,
  NUXT_LEARNING_DECISION_PROVIDER: null,
  NUXT_QUIZ_SEMANTIC_LLM_MODEL: null,
  NUXT_LAYA_EVALUATOR_URL: null,
  // Framework and Node diagnostics also get a stable value.
  DEBUG: null,
  FORCE_COLOR: null,
  FORCE_NODE_FETCH: null,
  NITRO_ENV_EXPANSION: null,
  NITRO_ENV_PREFIX: null,
  NODE_DEBUG: null,
  NODE_V8_COVERAGE: null,
  WATCH_REPORT_DEPENDENCIES: null,
  NODE_DISABLE_COLORS: null,
  ARM_VERSION: null,
  ELECTRON_RUN_AS_NODE: null,
  LIBC: null,
  PREBUILDS_ONLY: null,
  WS_NO_BUFFER_UTIL: null,
  npm_config_arch: null,
  npm_config_platform: null,
  COLORTERM: null,
  TEAMCITY_VERSION: null,
  TERM_PROGRAM: null,
  TF_BUILD: null,
  TMUX: null,
  NODE_NO_WARNINGS: null,
  NO_COLOR: null,
  TERM: null,
  TEST: null,
  VITEST: null,
})

export async function withPinnedEnvironment<T>(run: () => Promise<T>, pins = environment, toolingRoot?: string): Promise<T> {
  const previous = process.env
  const unknown = new Set<string>()
  const fixture = Object.fromEntries(Object.entries(pins).filter((entry): entry is [string, string] => entry[1] !== null))
  function check(key: string | symbol) {
    if (typeof key !== 'string' || Object.hasOwn(pins, key)) return
    if (toolingRoot) {
      // Framework platform/terminal probes resolve to absent. The nearest
      // caller still has to pin any key the project's config actually reads.
      const caller = new Error().stack?.split('\n')[3]
      if (!caller?.includes(toolingRoot) || caller.includes('/node_modules/')) return
    }
    unknown.add(key)
  }
  process.env = new Proxy(fixture, {
    get(target, key, receiver) {
      check(key)
      return Reflect.get(target, key, receiver)
    },
    has(target, key) {
      check(key)
      return Reflect.has(target, key)
    },
    getOwnPropertyDescriptor(target, key) {
      check(key)
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
    set(_target, key) {
      if (toolingRoot && key === 'DEBUG') return true
      unknown.add(`write to ${String(key)}`)
      return false
    },
    deleteProperty(_target, key) {
      if (toolingRoot && key === 'DEBUG') return true
      unknown.add(`delete ${String(key)}`)
      return false
    },
    defineProperty(_target, key) {
      unknown.add(`define ${String(key)}`)
      return false
    },
  })
  const guarded = process.env
  const result = await Promise.resolve().then(run).then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error: error as unknown }),
  )
  const replaced = process.env !== guarded
  process.env = previous
  if (replaced) throw new Error('Application replaced the pinned environment')
  if (unknown.size) throw new Error(`Unpinned environment access: ${[...unknown].sort().join(', ')}`,
    result.ok ? undefined : { cause: result.error })
  if (!result.ok) throw result.error
  return result.value
}

const nullBodyStatuses = new Set([204, 205, 304])

export function validateOutboundResponders(responders: OutboundResponder[] | undefined) {
  if (!responders) return
  if (!Array.isArray(responders)) throw new Error('Outbound responders must be an array')
  for (const responder of responders) {
    const hasUrl = responder.url !== undefined
    const hasPrefix = responder.urlPrefix !== undefined
    if (hasUrl === hasPrefix) throw new Error('Outbound responder must specify exactly one of url or urlPrefix')
    const target = hasUrl ? responder.url : responder.urlPrefix
    if (typeof target !== 'string' || !target.length) throw new Error('Outbound responder url/urlPrefix must be a non-empty string')
    const parsed = new URL(target)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`Unsupported outbound URL protocol: ${target}`)
    if (parsed.origin === CONVEX) throw new Error('Outbound responders cannot intercept Convex backend requests')
    if (!Number.isInteger(responder.status) || responder.status < 200 || responder.status > 599) {
      throw new Error(`Invalid outbound HTTP status: ${responder.status}`)
    }
    if (responder.body !== undefined && responder.bodyBase64 !== undefined) {
      throw new Error('Outbound responder cannot specify both body and bodyBase64')
    }
    if (responder.bodyIncludes !== undefined && (typeof responder.bodyIncludes !== 'string' || !responder.bodyIncludes.length)) {
      throw new Error('Outbound responder bodyIncludes must be a non-empty string')
    }
    if (responder.once !== undefined && typeof responder.once !== 'boolean') {
      throw new Error('Outbound responder once must be a boolean')
    }
  }
}

const AWS_SDK_JS_USER_AGENT = /^aws-sdk-js\/\S+/u
const AWS_SDK_HOST_USER_AGENT_TOKENS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<=^|\s)os\/\S+/gu, 'os/<parity>'],
  [/(?<=^|\s)md\/nodejs#\S+/gu, 'md/nodejs#<parity>'],
  [/(?<=^|\s)md\/arch#\S+/gu, 'md/arch#<parity>'],
  [/(?<=^|\s)exec-env\/\S+/gu, 'exec-env/<parity>'],
]

function normalizeOutboundHeaderValue(key: string, value: string): string {
  if (key.toLowerCase() !== 'user-agent' || !AWS_SDK_JS_USER_AGENT.test(value)) return value
  let normalized = value
  for (const [pattern, replacement] of AWS_SDK_HOST_USER_AGENT_TOKENS) {
    normalized = normalized.replace(pattern, replacement)
  }
  return normalized
}

export async function serializeOutboundRequest(request: Request): Promise<OutboundRequest> {
  const headers = [...request.headers.entries()]
    .map(([key, value]) => {
      const normalizedKey = key.toLowerCase()
      return [normalizedKey, normalizeOutboundHeaderValue(normalizedKey, value)] as [string, string]
    })
    .sort(([leftKey, leftVal], [rightKey, rightVal]) =>
      leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : leftVal < rightVal ? -1 : leftVal > rightVal ? 1 : 0)
  const body = Buffer.from(await request.arrayBuffer()).toString('base64')
  return {
    method: request.method.toUpperCase(),
    url: request.url,
    headers,
    body,
  }
}

export type OutboundMatchOptions = {
  bodyText?: string
  consumed?: Set<number>
}

export function matchOutboundResponse(
  request: Request,
  responders: OutboundResponder[] | undefined,
  options?: OutboundMatchOptions,
): Response | undefined {
  if (!responders?.length) return
  const method = request.method.toUpperCase()
  const requestOrigin = new URL(request.url).origin
  for (let index = 0; index < responders.length; index += 1) {
    if (options?.consumed?.has(index)) continue
    const responder = responders[index]!
    if (responder.method && responder.method.toUpperCase() !== method) continue
    const matches = responder.url !== undefined
      ? request.url === responder.url
      : requestOrigin === new URL(responder.urlPrefix!).origin && request.url.startsWith(responder.urlPrefix!)
    if (!matches) continue
    if (responder.bodyIncludes !== undefined) {
      if (options?.bodyText === undefined || !options.bodyText.includes(responder.bodyIncludes)) continue
    }
    if (responder.once) options?.consumed?.add(index)
    const body = nullBodyStatuses.has(responder.status)
      ? null
      : responder.bodyBase64 !== undefined
        ? Buffer.from(responder.bodyBase64, 'base64')
        : (responder.body ?? null)
    return new Response(body, { status: responder.status, headers: responder.headers })
  }
}
