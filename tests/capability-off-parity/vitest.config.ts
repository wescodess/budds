import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { defineConfig, type ViteUserConfig } from 'vitest/config'
import type { Plugin } from 'vite'
import { instrumentConvexTest } from './convex-test-adapter'
import { configureNitro } from './nitro-config'
import { environment } from './environment'

const folder = dirname(fileURLToPath(import.meta.url))
const root = resolve(folder, '../..')

export default defineConfig(async (): Promise<ViteUserConfig> => {
  const build = process.env.PARITY_NUXT_BUILD
  const test = process.env.PARITY_MODE !== 'sentinels'
  const nitro = test ? await configureNitro(root, build ?? resolve(root, '.nuxt')) : undefined
  const engine = createRequire(import.meta.url).resolve('convex-test')
  const registry = '#nitro-internal-virtual/server-handlers'
  const data = '#parity-nitro-registry'
  const virtualPrefix = '\0parity-nitro:'
  const fsPlugin: Plugin = {
    name: 'capability-off-parity',
    enforce: 'pre',
    async resolveId(id, importer) {
      if (id === data || nitro?.hasVirtual(id)) return virtualPrefix + id
      if (nitro?.nitro.options.renderer && id === nitro.nitro.options.renderer) return '\0parity-renderer'
      if (nitro && (id.startsWith('nitropack/') || id === 'nitropack' || (importer?.startsWith(virtualPrefix) && /^[a-z@]/u.test(id)))) {
        return await this.resolve(id, nitro.runtime, { skipSelf: true })
      }
    },
    async load(id) {
      if (id === virtualPrefix + data) {
        return `export default ${JSON.stringify(nitro?.registrations)};\nexport const autoImports = ${JSON.stringify(nitro?.autoImports ?? null)};\nexport const runtime = ${JSON.stringify(nitro?.runtime ?? null)};\n`
      }
      if (id === virtualPrefix + registry) return nitro?.code
      if (id === '\0parity-renderer') {
        return `export { unsupportedRenderer as default } from ${JSON.stringify(resolve(folder, 'nitro-runtime.ts'))}`
      }
      if (id.startsWith(virtualPrefix)) {
        const specifier = id.slice(virtualPrefix.length)
        const code = await nitro?.load(specifier)
        if (!code) throw new Error(`Missing Nitro virtual module ${specifier}`)
        return code
      }
    },
    async transform(code, id) {
      if (id === engine) return instrumentConvexTest(code)
      if (nitro && id.endsWith('/nitropack/dist/runtime/internal/config.mjs')) {
        if (!code.includes('process.env.RUNTIME_CONFIG')) throw new Error('Nitro runtime config hook changed')
        return code.replace('process.env.RUNTIME_CONFIG', JSON.stringify(nitro.nitro.options.runtimeConfig))
      }
      if (id.endsWith('/nitropack/dist/runtime/internal/utils.env.mjs')) {
        // Nitro probes all runtimeConfig overrides (including absent ones).
        // Direct handler process.env accesses still use the strict proxy.
        return code.replaceAll('process.env', `(${JSON.stringify(Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== null)))})`)
      }
      if (id.startsWith(resolve(root, 'server') + '/') && nitro?.nitro.unimport) {
        return (await nitro.nitro.unimport.injectImports(code)).code
      }
    },
  }
  const inline = ['convex-test', '@convex-dev/better-auth/test', /nitropack/u, /@nuxt[+/]nitro-server/u, /nuxt[/]dist/u,
    /@onmax[+/]nuxt-better-auth/u, /@nuxtjs[+/]mdc/u]
  const alias = {
    ...nitro?.nitro.options.alias,
    '#shared': resolve(root, 'shared'),
    '#server': resolve(root, 'server'),
    ...(nitro ? { '#parity-nitro-app': nitro.runtime } : {}),
  }
  const fallbackTsconfig = !existsSync(resolve(root, '.nuxt/tsconfig.json'))
    ? resolve(folder, 'tsconfig.parity.json')
    : undefined
  return {
    root,
    ...(fallbackTsconfig ? { tsconfig: fallbackTsconfig } : {}),
    plugins: [fsPlugin],
    envDir: false,
    envPrefix: 'PARITY_UNUSED_PREFIX_',
    resolve: { alias },
    server: { fs: { allow: [root, ...(build ? [build] : []), ...(nitro ? [dirname(engine), dirname(nitro.runtime)] : [])] } },
    ssr: { noExternal: inline },
    test: {
      include: [test ? 'tests/capability-off-parity/run.test.ts' : 'tests/capability-off-parity/sentinels.test.ts'],
      server: { deps: { inline } },
      environment: 'node',
      maxWorkers: 1,
      testTimeout: 600_000,
    },
  }
})
