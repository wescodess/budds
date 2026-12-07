import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'

const result = await build({
  configFile: false,
  logLevel: 'silent',
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    '__VUE_OPTIONS_API__': true,
    '__VUE_PROD_DEVTOOLS__': false,
    '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
  },
  resolve: {
    alias: {
      '~': resolve('app'),
      '@': resolve('app'),
      '#shared': resolve('shared'),
    },
  },
  plugins: [
    vue(),
    {
      name: 'learn-rich-browser-harness',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'mermaid') return '\0real-mermaid-global'
        return null
      },
      load(id) {
        if (id === '\0real-mermaid-global') return 'export default globalThis.__mermaidRealModule'
        return null
      },
    },
  ],
  build: {
    write: false,
    minify: false,
    lib: {
      entry: resolve('tests/component/learn-v2/fixtures/rich-content-browser-harness.ts'),
      name: 'LearnRichBrowserHarness',
      formats: ['iife'],
    },
  },
})

const outputs = Array.isArray(result) ? result : [result]
const chunk = outputs[0]?.output.find(item => item.type === 'chunk')
if (!chunk || chunk.type !== 'chunk') {
  throw new Error('Failed to build browser harness')
}
process.stdout.write(chunk.code)
