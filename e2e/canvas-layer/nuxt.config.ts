import { fileURLToPath } from 'node:url'

// Selected only by the disposable E2E runner's build overrides.
// Normal Nuxt builds never load this layer or its fixture routes.
const baseUrl = new URL(process.env.BUDDS_E2E_BASE_URL ?? 'http://127.0.0.1:3102')
const convexUrl = new URL(process.env.NUXT_PUBLIC_CONVEX_URL ?? 'http://127.0.0.1:3210')
if (process.env.NODE_ENV === 'production' || process.env.BUDDS_E2E_MODE !== 'true'
  || process.env.CONVEX_DEPLOY_KEY || process.env.CF_PAGES_ENVIRONMENT
  || baseUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(baseUrl.hostname)
  || convexUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(convexUrl.hostname)) {
  throw new Error('Canvas browser harness requires disposable loopback E2E mode')
}

const renderers = new Set([
  'ReadySessionCanvas.vue', 'DiagnosticCanvas.vue', 'ArtifactWorkspace.vue', 'ReflectionNextMove.vue',
].map(name => fileURLToPath(new URL(`../../app/components/learn-adaptive/${name}`, import.meta.url))))
const stubModule = fileURLToPath(new URL('./projection-stubs', import.meta.url))
const reportSidebar = fileURLToPath(new URL('../../app/components/learn/measurement-report/SidebarItem.vue', import.meta.url))
const reportSidebarGrant = 'const hasGrant = computed(() => status.value === \'active\')'

export default defineNuxtConfig({
  hooks: {
    'pages:extend'(pages) {
      pages.push({
        name: 'canvas-browser-harness',
        path: '/__e2e/canvas-browser-harness',
        file: fileURLToPath(new URL('../canvas-harness.vue', import.meta.url)),
      })
      pages.push({
        name: 'delayed-check-harness',
        path: '/__e2e/delayed-check-harness',
        file: fileURLToPath(new URL('../delayed-check-harness.vue', import.meta.url)),
      })
      pages.push({
        name: 'baseline-report-harness',
        path: '/__e2e/learn/baseline-report-harness',
        file: fileURLToPath(new URL('../baseline-report-harness.vue', import.meta.url)),
      })
      pages.push({
        name: 'how-youre-learning-harness',
        path: '/__e2e/learn/how-youre-learning-harness',
        file: fileURLToPath(new URL('../how-youre-learning-harness.vue', import.meta.url)),
      })
      pages.push({
        name: 'map-editor-harness',
        path: '/__e2e/map-editor-harness',
        file: fileURLToPath(new URL('../map-editor-harness.vue', import.meta.url)),
      })
      pages.push({
        name: 'empty-kb-provenance-harness',
        path: '/__e2e/learn/empty-kb-provenance-harness',
        file: fileURLToPath(new URL('../empty-kb-provenance-harness.vue', import.meta.url)),
      })
    },
    'vite:extendConfig'(config) {
      config.plugins ||= []
      config.plugins.push({
        name: 'canvas-browser-projection-only',
        enforce: 'pre',
        transform(code, id) {
          if (id === reportSidebar) {
            if (!code.includes(reportSidebarGrant)) throw new Error(`Unexpected report sidebar shape: ${id}`)
            return code.replace(reportSidebarGrant, 'const hasGrant = computed(() => status.value === \'active\' || useRoute().path === \'/__e2e/learn/baseline-report-harness\')')
          }
          if (!renderers.has(id)) return
          if (!code.includes('<script setup lang="ts">')) throw new Error(`Unexpected Canvas renderer shape: ${id}`)
          const transformed = code
            .replace('<script setup lang="ts">', `<script setup lang="ts">\nimport { useHarnessMutation, useHarnessAction, useHarnessQuery } from '${stubModule}'`)
            .replaceAll('useConvexMutation(', 'useHarnessMutation(')
            .replaceAll('useConvexAction(', 'useHarnessAction(')
            .replaceAll('useConvexQuery(', 'useHarnessQuery(')
          if (/\buseConvex(?:Mutation|Action|Query)\s*(?:<[^>]+>)?\s*\(/u.test(transformed)) {
            throw new Error(`Canvas renderer has an unstubbed Convex transport: ${id}`)
          }
          return transformed
        },
      })
    },
  },
})
