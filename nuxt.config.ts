import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import type { NuxtConfig, NuxtPage } from 'nuxt/schema'
import { LEARN_MEASUREMENT_CAPABILITIES } from './shared/learn-v2-measurement-storage-manifest'
import { HAS_PHASE_G_CAPABILITIES, LEARN_PHASE_G_CAPABILITIES } from './shared/learn-phase-g-capabilities'
import { isQuizSemanticShadowEnabled, quizSemanticActivationDecision } from './server/utils/learning-decisions/activation'

function readConfiguredValue(...names: string[]) {
  for (const name of names) {
    const value = process.env[name]
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim()
    }
  }

  return ''
}

function toConvexSiteUrl(url: string) {
  if (!url) return ''
  return url.replace(/\.convex\.cloud(?=\/|$)/, '.convex.site')
}

const convexUrl = readConfiguredValue('NUXT_PUBLIC_CONVEX_URL', 'CONVEX_URL')
const siteUrl = readConfiguredValue('SITE_URL', 'NUXT_PUBLIC_SITE_URL', 'CF_PAGES_URL')
const publicSiteUrl = siteUrl || readConfiguredValue('NUXT_PUBLIC_SITE_URL', 'CF_PAGES_URL')
const authProxyTargetUrl = readConfiguredValue('AUTH_PROXY_TARGET_URL', 'NUXT_AUTH_PROXY_TARGET_URL') || toConvexSiteUrl(convexUrl)
const applicationEnvironment = readConfiguredValue('NUXT_APPLICATION_ENVIRONMENT')
const pagesEnvironment = readConfiguredValue('CF_PAGES_ENVIRONMENT')
const pagesBranch = readConfiguredValue('CF_PAGES_BRANCH')
const quizSemanticActivation = quizSemanticActivationDecision(
  readConfiguredValue('NUXT_LEARNING_DECISION_MODE'),
  readConfiguredValue('NUXT_QUIZ_SEMANTIC_ACTIVATION_MANIFEST'),
  { applicationEnvironment, pagesEnvironment, pagesBranch, convexUrl },
)
const quizSemanticShadowEnabled = isQuizSemanticShadowEnabled(
  readConfiguredValue('NUXT_LEARNING_DECISION_MODE'),
  { applicationEnvironment, pagesEnvironment, pagesBranch, convexUrl },
)
const serverAuthEnabled = process.env.NODE_ENV !== 'development'
const reportsEnabled: boolean = LEARN_MEASUREMENT_CAPABILITIES.reports
const phaseGEmptyKbEnabled: boolean = HAS_PHASE_G_CAPABILITIES && LEARN_PHASE_G_CAPABILITIES.discoveryWaterfall
const REPORT_PAGE = '/pages/app/learn/internal/baseline-report.vue'
const withoutReportPage = (pages: NuxtPage[]) => {
  for (let index = pages.length - 1; index >= 0; index--) {
    if (pages[index]!.file?.endsWith(REPORT_PAGE)) pages.splice(index, 1)
    else if (pages[index]!.children) withoutReportPage(pages[index]!.children!)
  }
}
const routeRules = {
  '/': { auth: serverAuthEnabled ? 'user' as const : undefined },
  '/chat': { auth: serverAuthEnabled ? 'user' as const : undefined },
  '/app': { auth: serverAuthEnabled ? 'user' as const : undefined },
  '/app/**': { auth: serverAuthEnabled ? 'user' as const : undefined },
  ...(reportsEnabled ? { '/app/learn/internal/baseline-report': { auth: serverAuthEnabled ? 'user' as const : undefined, ssr: false } } : {}),
  '/login': { auth: serverAuthEnabled ? 'guest' as const : undefined },
  '/audio/**': { swr: 300 },
} as unknown as NonNullable<NuxtConfig['routeRules']>

export default defineNuxtConfig({
  alias: {
    '#learn-empty-kb-create-entry': fileURLToPath(
      new URL(
        phaseGEmptyKbEnabled
          ? './app/lib/learn-empty-kb-create-entry.on.ts'
          : './app/lib/learn-empty-kb-create-entry.off.ts',
        import.meta.url,
      ),
    ),
  },
  css: ['~/assets/css/tailwind.css'],
  compatibilityDate: '2025-01-01',
  ...(reportsEnabled ? { app: { head: { title: 'Budds' } } } : {}),
  hooks: {
    'pages:extend'(pages) {
      if (!reportsEnabled) withoutReportPage(pages)
    },
  },
  vite: {
    plugins: [tailwindcss()],
  },
  nitro: {
    preset: 'cloudflare_pages',
    cloudflare: {
      nodeCompat: true,
    },
    externals: {
      inline: [
        fileURLToPath(new URL('./convex/_generated/', import.meta.url)),
        fileURLToPath(new URL('./shared/quiz-semantic-calibration.mjs', import.meta.url)),
      ],
    },
  },
  modules: ['shadcn-nuxt', 'nuxt-convex', '@onmax/nuxt-better-auth', '@nuxtjs/mdc'],
  convex: {
    url: convexUrl,
  },
  components: [
    { path: '~/components/global', global: true },
    '~/components',
  ],
  mdc: {
    highlight: {
      theme: {
        default: 'github-dark-default',
        dark: 'github-dark-default',
      },
      langs: ['ts', 'js', 'jsx', 'tsx', 'vue', 'bash', 'shell', 'json', 'md', 'python', 'sql', 'html', 'css', 'diff', 'yaml'],
    },
    components: {
      prose: false,
      map: {
        citation: 'Citation',
        pre: 'ProsePre',
      },
    },
  },
  shadcn: {
    prefix: 'Ui',
    componentDir: '@/components/ui',
  },
  auth: {
    // The hosted Convex auth proxy can stall Better Auth's SSR bootstrap in
    // local development. Existing client auth plugins establish the session
    // after hydration; production keeps server-side auth and route guards.
    clientOnly: !serverAuthEnabled,
    redirects: {
      login: '/login',
      guest: '/',
      logout: '/login',
    },
  },
  devServer: {
    port: 3002,
  },
  runtimeConfig: {
    // Read from process.env in Cloudflare Pages and from .env/.env.local locally.
    authProxyTargetUrl,
    siteUrl,
    cloudflareAccountId: readConfiguredValue('NUXT_CLOUDFLARE_ACCOUNT_ID', 'CF_ACCOUNT_ID'),
    cloudflareAiGatewayId: readConfiguredValue('NUXT_CLOUDFLARE_AI_GATEWAY_ID', 'CLOUDFLARE_AI_GATEWAY_ID'),
    cloudflareAiGatewayApiKey: '',
    cloudflareAiSearchInstance: readConfiguredValue('NUXT_CLOUDFLARE_AI_SEARCH_INSTANCE', 'CLOUDFLARE_AI_SEARCH_INSTANCE'),
    cloudflareAiSearchToken: '',
    openrouterApiKey: '',
    cloudflareWorkersAiToken: '',
    r2Endpoint: readConfiguredValue('NUXT_R2_ENDPOINT', 'R2_ENDPOINT'),
    r2AccessKeyId: '',
    r2SecretAccessKey: '',
    r2BucketName: readConfiguredValue('NUXT_R2_BUCKET_NAME', 'R2_BUCKET_NAME'),
    diaServerUrl: readConfiguredValue('NUXT_DIA_SERVER_URL', 'DIA_SERVER_URL'),
    diaServerApiKey: '',
    diaStartFunctionUrl: readConfiguredValue('NUXT_DIA_START_FUNCTION_URL', 'DIA_START_FUNCTION_URL'),
    audioOverviewJobSecret: '',
    audioOverviewWorkerUrl: readConfiguredValue('NUXT_AUDIO_OVERVIEW_WORKER_URL', 'AUDIO_OVERVIEW_WORKER_URL'),
    audioOverviewWorkerToken: '',
    // Private-only evaluator pilot. It is off unless mode is `shadow` or `advisory` and
    // a configured provider is selected; neither value is public runtime config.
    learningDecisionMode: readConfiguredValue('NUXT_LEARNING_DECISION_MODE'),
    learningDecisionProvider: readConfiguredValue('NUXT_LEARNING_DECISION_PROVIDER'),
    quizSemanticLlmModel: readConfiguredValue('NUXT_QUIZ_SEMANTIC_LLM_MODEL'),
    layaEvaluatorUrl: readConfiguredValue('NUXT_LAYA_EVALUATOR_URL'),
    layaEvaluatorToken: '',
    quizAssessmentWriteSecret: '',
    quizSemanticActivationManifest: readConfiguredValue('NUXT_QUIZ_SEMANTIC_ACTIVATION_MANIFEST'),
    quizSemanticApplicationEnvironment: applicationEnvironment,
    quizSemanticPagesEnvironment: pagesEnvironment,
    quizSemanticPagesBranch: pagesBranch,
    calendarTokenEncryptionKey: '',
    public: {
      siteUrl: publicSiteUrl,
      convex: {
        url: convexUrl,
      },
      quizSemanticReviewEnabled: quizSemanticActivation.enabled,
      quizSemanticAssessmentEnabled: quizSemanticActivation.enabled || quizSemanticShadowEnabled,
    },
  },
  routeRules,
})
