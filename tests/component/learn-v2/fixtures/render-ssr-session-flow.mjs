import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { createSSRApp, h } from 'vue'
import { renderToString } from 'vue/server-renderer'

const LEARN_RICH_CONTENT_VERSION = 'learn.rich-content.v1'
const ROOT = process.cwd()
const req = createRequire(import.meta.url)

const result = await build({
  root: ROOT,
  configFile: false,
  logLevel: 'silent',
  ssr: {
    noExternal: true,
    external: ['vue', 'vue/server-renderer', '@lucide/vue', 'dompurify', 'zod', 'convex', 'convex/server'],
  },
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'import.meta.client': 'false',
    'import.meta.server': 'true',
  },
  resolve: {
    alias: {
      '~': resolve(ROOT, 'app'),
      '@': resolve(ROOT, 'app'),
      '~~': ROOT,
      '#shared': resolve(ROOT, 'shared'),
      '#convex/api': resolve(ROOT, 'convex/_generated/api.js'),
    },
  },
  plugins: [vue()],
  build: {
    ssr: resolve(ROOT, 'app/components/learn/RichContent.vue'),
    write: false,
    minify: false,
    rollupOptions: {
      external: ['vue', 'vue/server-renderer', '@lucide/vue', 'dompurify', 'zod', 'convex', 'convex/server'],
      output: { format: 'cjs' },
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const chunk = outputs[0]?.output?.find(item => item.type === 'chunk')
if (!chunk || chunk.type !== 'chunk') throw new Error('Failed to build SSR RichContent chunk')

const mod = { exports: {} }
const evaluator = new Function('require', 'exports', 'module', chunk.code)
evaluator(req, mod.exports, mod)
const RichContent = mod.exports.default ?? mod.exports

const app = createSSRApp({
  render: () => h(RichContent, {
    body: {
      version: LEARN_RICH_CONTENT_VERSION,
      segments: [
        { kind: 'markdown', source: 'Momentum stays constant in an isolated collision.', claimOrders: [0] },
        {
          kind: 'mermaid',
          source: 'flowchart LR\n  A["Cart 1"] --> B["Cart 2"]',
          description: 'Accessible no-JS equivalent description for isolated collision carts.',
          claimOrders: [0],
        },
      ],
    },
    claims: [
      {
        order: 0,
        claim: 'Total linear momentum is conserved in isolated collisions.',
        provenanceTier: 'T0_accepted_evidence',
        sourceCount: 2,
        t1Attribution: null,
      },
    ],
    allowedClaimOrders: [0],
    surfaceId: 'surface:explanation_body:ssr',
    contentRevision: 1,
  }),
})

const html = await renderToString(app)
process.stdout.write(html)
