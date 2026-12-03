import process from 'node:process'

export const SITE = 'https://budds.parity.invalid'
export const CONVEX = 'https://backend.parity.invalid'
export const CLOCK = Date.UTC(2026, 9, 1, 12)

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
  AWS_LAMBDA_BENCHMARK_MODE: null,
  AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA: null,
  SMITHY_NEW_RETRIES_2026: null,
  GOOGLE_CLIENT_ID: 'fixture-google-client',
  GOOGLE_CLIENT_SECRET: 'fixture-google-value',
  LEARN_V2_ENABLED: 'true',
  LEARN_V2_CALENDAR_ENABLED: 'true',
  LEARN_V2_BLUEPRINT_PROVIDER_ENABLED: 'false',
  LEARN_V2_SESSION_CONTENT_PROVIDER_ENABLED: 'false',
  LEARN_V2_TAVILY_SEARCH_ENABLED: 'false',
  ADAPTIVE_ROUTING_EXPERIMENT_ENABLED: 'false',
  LEARN_ADAPTIVE_V2_PILOT_MANIFEST: null,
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
  NUXT_CLOUDFLARE_ACCOUNT_ID: null,
  CF_ACCOUNT_ID: null,
  NUXT_CLOUDFLARE_AI_GATEWAY_ID: null,
  CLOUDFLARE_AI_GATEWAY_ID: null,
  NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE: null,
  CLOUDFLARE_AI_SEARCH_INSTANCE: null,
  NUXT_R2_ENDPOINT: null,
  R2_ENDPOINT: null,
  NUXT_R2_BUCKET_NAME: null,
  R2_BUCKET_NAME: null,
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
