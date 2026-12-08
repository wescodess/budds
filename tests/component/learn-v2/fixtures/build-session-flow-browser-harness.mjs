import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'

const ROOT = process.cwd()
const CSS_SPEC = 'virtual:session-flow-tailwind.css'
const VIRTUAL_CSS = '\0virtual:session-flow-tailwind.css'

const appDir = resolve(ROOT, 'app').replace(/\\/g, '/')
const rawCss = readFileSync(resolve(ROOT, 'app/assets/css/tailwind.css'), 'utf8')
  .replace(/@import\s+url\([^)]*\);?/g, '')
  .replace(/@import\s+"tailwindcss"\s+source\("[^"]*"\);/, `@import "tailwindcss" source("${appDir}");`)

const result = await build({
  root: ROOT,
  configFile: false,
  logLevel: 'silent',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    'import.meta.client': 'true',
    'import.meta.server': 'false',
    '__VUE_OPTIONS_API__': true,
    '__VUE_PROD_DEVTOOLS__': false,
    '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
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
  plugins: [
    tailwindcss(),
    vue(),
    {
      name: 'learn-session-flow-browser-harness',
      enforce: 'pre',
      resolveId(id) {
        if (id === CSS_SPEC) return VIRTUAL_CSS
        if (id === 'mermaid') return '\0real-mermaid-global'
        if (id === '~/composables/useOnlineStatus' || id.endsWith('/composables/useOnlineStatus')) {
          return '\0harness-online-status'
        }
        return null
      },
      load(id) {
        if (id === VIRTUAL_CSS) return rawCss
        if (id === '\0real-mermaid-global') return 'export default globalThis.__mermaidRealModule'
        if (id === '\0harness-online-status') {
          return 'export function useOnlineStatus() { return globalThis.useOnlineStatus() }'
        }
        return null
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: resolve(ROOT, 'tests/component/learn-v2/fixtures/session-flow-browser-harness.ts'),
      output: {
        format: 'iife',
        name: 'LearnSessionFlowBrowserHarness',
      },
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const bundle = outputs[0]?.output ?? []
const jsChunk = bundle.find(item => item.type === 'chunk')
const cssAsset = bundle.find(item => item.type === 'asset' && item.fileName.endsWith('.css'))

if (!jsChunk || jsChunk.type !== 'chunk') {
  throw new Error('Failed to build session-flow browser harness JS chunk')
}
if (!cssAsset || cssAsset.type !== 'asset' || typeof cssAsset.source !== 'string') {
  throw new Error('Failed to build session-flow browser harness CSS asset')
}

process.stdout.write(JSON.stringify({ js: jsChunk.code, css: cssAsset.source }))
