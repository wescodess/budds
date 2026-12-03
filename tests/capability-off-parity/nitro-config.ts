import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { environment, withPinnedEnvironment } from './environment'

export type NitroRegistration = {
  id: string
  kind: 'nitro' | 'middleware'
  source: string
  route: string
  method: string
  lazy: boolean
} | {
  id: string
  kind: 'nitro-plugin' | 'nitro-module' | 'nitro-error-handler'
  source: string
}
export type NitroAutoImport = {
  name: string
  as?: string
  from: string
  type?: boolean
  disabled?: boolean
  priority?: number
}
export type ServerUnimport = {
  injectImports: (code: string) => Promise<{ code: string }>
}
type NitroVirtual = {
  name: string
  resolveId: (id: string) => string | null
  load: (id: string) => Promise<{ code: string } | null>
}
type Nitro = {
  options: {
    alias: Record<string, string>
    renderer?: string
    runtimeConfig: Record<string, unknown>
    plugins?: string[]
    modules?: unknown[]
    errorHandler?: string | string[]
  }
  hooks: { callHook: (event: string, ...args: unknown[]) => Promise<void> }
  unimport?: {
    getImports: () => Promise<NitroAutoImport[]>
    injectImports: (code: string) => Promise<{ code: string }>
  }
}

const handlerRegistry = '#nitro-internal-virtual/server-handlers'

function nitroServerRequire() {
  const nitroServer = createRequire(import.meta.resolve('nuxt')).resolve('@nuxt/nitro-server/package.json')
  return createRequire(nitroServer)
}

export function resolveNitroRuntime() {
  const requireNitro = nitroServerRequire()
  const nitroRoot = dirname(requireNitro.resolve('nitropack/package.json'))
  return resolve(nitroRoot, 'dist/runtime/internal/app.mjs')
}

export async function createServerUnimport(imports: NitroAutoImport[]): Promise<ServerUnimport> {
  const requireNitro = nitroServerRequire()
  const { createUnimport } = await import(pathToFileURL(requireNitro.resolve('unimport')).href) as {
    createUnimport: (options: { imports: NitroAutoImport[] }) => ServerUnimport & { init: () => Promise<void> }
  }
  const instance = createUnimport({ imports })
  await instance.init()
  return instance
}

export async function createServerUnimportFromDirs(dirs: string[]): Promise<ServerUnimport> {
  const requireNitro = nitroServerRequire()
  const { createUnimport } = await import(pathToFileURL(requireNitro.resolve('unimport')).href) as {
    createUnimport: (options: { dirs: string[] }) => ServerUnimport & { init: () => Promise<void> }
  }
  const instance = createUnimport({ dirs })
  await instance.init()
  return instance
}

export function sourceName(root: string, path: string) {
  const dependency = path.lastIndexOf('/node_modules/')
  return dependency >= 0 ? `npm:${path.slice(dependency + '/node_modules/'.length)}` : relative(root, path)
}

function resolveNitroSource(root: string, specifier: string, aliases: Record<string, string>, hasVirtual: (id: string) => boolean) {
  const alias = Object.keys(aliases).sort((a, b) => b.length - a.length)
    .find(key => specifier === key || specifier.startsWith(key + '/'))
  const path = alias ? aliases[alias] + specifier.slice(alias.length) : specifier
  const source = isAbsolute(path)
    ? sourceName(root, path)
    : hasVirtual(path)
      ? `virtual:${path}`
      : existsSync(resolve(root, path))
        ? sourceName(root, resolve(root, path))
        : undefined
  if (!source) throw new Error(`Unresolved Nitro registration source: ${specifier}`)
  return source
}

function collectExtraNitroRegistrations(
  root: string,
  nitro: Nitro,
  scannedPlugins: string[],
  scannedModules: string[],
  hasVirtual: (id: string) => boolean,
): NitroRegistration[] {
  const extras: NitroRegistration[] = []
  const seen = new Set<string>()
  const add = (kind: 'nitro-plugin' | 'nitro-module' | 'nitro-error-handler', source: string) => {
    const id = `${kind}:${source}`
    if (seen.has(id)) return
    seen.add(id)
    extras.push({ id, kind, source })
  }
  for (const plugin of [...(nitro.options.plugins ?? []), ...scannedPlugins]) {
    add('nitro-plugin', resolveNitroSource(root, plugin, nitro.options.alias, hasVirtual))
  }
  const modules = [...(nitro.options.modules ?? []), ...scannedModules]
  for (const [index, mod] of modules.entries()) {
    const source = typeof mod === 'string'
      ? resolveNitroSource(root, mod, nitro.options.alias, hasVirtual)
      : `inline:${typeof mod === 'function' ? (mod.name || `fn-${index}`) : ((mod as { name?: string } | null)?.name || `object-${index}`)}`
    add('nitro-module', source)
  }
  const errorHandlers = Array.isArray(nitro.options.errorHandler)
    ? nitro.options.errorHandler
    : nitro.options.errorHandler ? [nitro.options.errorHandler] : []
  for (const handler of errorHandlers) {
    add('nitro-error-handler', resolveNitroSource(root, handler, nitro.options.alias, hasVirtual))
  }
  return extras
}

function parseRegisteredHandlers(root: string, contents: string, aliases: Record<string, string>, hasVirtual: (id: string) => boolean) {
  const file = ts.createSourceFile('handlers.mjs', contents, ts.ScriptTarget.Latest, true)
  const sources = new Map<string, string>()
  let handlers: ts.ArrayLiteralExpression | undefined
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node) && node.importClause?.name && ts.isStringLiteral(node.moduleSpecifier)) {
      sources.set(node.importClause.name.text, node.moduleSpecifier.text)
    }
    if (!ts.isVariableStatement(node)) continue
    for (const declaration of node.declarationList.declarations) {
      const { name, initializer } = declaration
      if (!ts.isIdentifier(name) || !initializer) throw new Error('Unsupported Nitro virtual declaration')
      if (name.text === 'handlers' && ts.isArrayLiteralExpression(initializer)) {
        handlers = initializer
      } else if (ts.isArrowFunction(initializer) && ts.isCallExpression(initializer.body)
        && initializer.body.expression.kind === ts.SyntaxKind.ImportKeyword && initializer.body.arguments.length === 1
        && ts.isStringLiteral(initializer.body.arguments[0]!)) {
        sources.set(name.text, initializer.body.arguments[0]!.text)
      } else {
        throw new Error(`Unsupported Nitro handler binding ${name.text}`)
      }
    }
  }
  if (!handlers) throw new Error('Nitro did not emit its runtime handler registry')
  const wrappers: Array<{ expression: ts.Expression, handler: string, registration: Extract<NitroRegistration, { lazy: boolean }> }> = []
  for (const node of handlers.elements) {
    if (!ts.isObjectLiteralExpression(node)) throw new Error('Unsupported Nitro handler registration')
    const fields = Object.fromEntries(node.properties.map((property) => {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) throw new Error('Unsupported Nitro handler field')
      return [property.name.text, property.initializer] as const
    }))
    const { route, handler, lazy, middleware, method } = fields
    if (!route || !ts.isStringLiteral(route) || !handler || !ts.isIdentifier(handler) || !lazy || !middleware
      || ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(lazy.kind)
      || ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(middleware.kind)
      || !method || (!ts.isStringLiteral(method) && method.getText(file) !== 'undefined')
      || Object.keys(fields).length !== 5) {
      throw new Error('Nitro handler metadata shape changed')
    }
    const specifier = sources.get(handler.text)
    if (!specifier) throw new Error(`Missing Nitro handler source for ${handler.text}`)
    const source = resolveNitroSource(root, specifier, aliases, hasVirtual)
    const kind = middleware.kind === ts.SyntaxKind.TrueKeyword || !route.text ? 'middleware' : 'nitro'
    const verb = ts.isStringLiteral(method) ? method.text.toUpperCase() : 'ANY'
    const id = kind === 'middleware' ? `middleware:${route.text || '/'}:${source}` : `nitro:${verb} ${route.text}`
    wrappers.push({ expression: handler, handler: handler.text, registration: { id, kind, source, route: route.text, method: verb, lazy: lazy.kind === ts.SyntaxKind.TrueKeyword } })
  }
  for (const { expression, handler, registration } of wrappers.toReversed()) {
    const wrapped = registration.lazy
      ? `async () => parityWrap(${JSON.stringify(registration.id)}, (await ${handler}()).default)`
      : `parityWrap(${JSON.stringify(registration.id)}, ${handler})`
    contents = contents.slice(0, expression.getStart(file)) + wrapped + contents.slice(expression.end)
  }
  return {
    registrations: wrappers.map(wrapper => wrapper.registration),
    code: `import { markNitroHandler as parityWrap } from ${JSON.stringify(resolve(root, 'tests/capability-off-parity/nitro-runtime.ts'))};\n${contents}`,
  }
}

export async function configureNitro(root: string, buildDir: string) {
  const requireNitro = nitroServerRequire()
  const nitroRoot = dirname(requireNitro.resolve('nitropack/package.json'))
  const nuxt = await withPinnedEnvironment(async () => {
    const { loadNuxt } = await import('nuxt')
    return await loadNuxt({
      cwd: root,
      dev: false,
      dotenv: false,
      overrides: {
        _prepare: true, buildDir, typesDir: buildDir, telemetry: false,
        nitro: { output: { dir: resolve(buildDir, 'output'), publicDir: resolve(buildDir, 'public') } },
      },
    })
  }, environment, root)
  const nitro = Reflect.get(nuxt, '_nitro') as Nitro | undefined
  if (!nitro) throw new Error('Nuxt did not initialise Nitro')
  try {
    return await withPinnedEnvironment(async () => {
      const { buildNuxt, writeTypes } = await import(pathToFileURL(requireNitro.resolve('@nuxt/kit')).href)
      await buildNuxt(nuxt)
      if (buildDir === resolve(root, '.nuxt') && !existsSync(resolve(buildDir, 'tsconfig.json'))) await writeTypes(nuxt)
      const { scanHandlers, scanModules, scanPlugins } = await import(pathToFileURL(resolve(nitroRoot, 'dist/core/index.mjs')).href) as {
        scanHandlers: (n: Nitro) => Promise<unknown>
        scanModules: (n: Nitro) => Promise<string[]>
        scanPlugins: (n: Nitro) => Promise<string[]>
      }
      const { getRollupConfig } = await import(pathToFileURL(resolve(nitroRoot, 'dist/rollup/index.mjs')).href)
      await Reflect.apply(nuxt.callHook, nuxt, ['nitro:build:before', nitro])
      await nitro.hooks.callHook('build:before', nitro)
      const rollup = getRollupConfig(nitro)
      await nitro.hooks.callHook('rollup:before', nitro, rollup)
      await scanHandlers(nitro)
      const scannedPlugins = await scanPlugins(nitro)
      const scannedModules = await scanModules(nitro)
      const virtual = (rollup.plugins as NitroVirtual[]).filter(plugin => plugin.name === 'virtual')
      const hasVirtual = (id: string) => virtual.some(plugin => !!plugin.resolveId(id))
      async function load(id: string) {
        for (const plugin of virtual) {
          const resolved = plugin.resolveId(id)
          if (resolved) return (await plugin.load(resolved))?.code
        }
      }
      const code = await load(handlerRegistry)
      if (!code) throw new Error('Missing Nitro runtime handler module')
      if (!nitro.unimport) throw new Error('Nitro auto-import map (unimport) is unavailable')
      const autoImports: NitroAutoImport[] = (await nitro.unimport.getImports()).map(({ name, as, from, type, disabled, priority }) => ({
        name,
        ...(as !== undefined ? { as } : {}),
        from,
        ...(type !== undefined ? { type } : {}),
        ...(disabled !== undefined ? { disabled } : {}),
        ...(priority !== undefined ? { priority } : {}),
      }))
      const registry = parseRegisteredHandlers(root, code, nitro.options.alias, hasVirtual)
      const extras = collectExtraNitroRegistrations(root, nitro, scannedPlugins, scannedModules, hasVirtual)
      return {
        ...registry,
        registrations: [...registry.registrations, ...extras],
        autoImports,
        nitro,
        load,
        hasVirtual,
        runtime: resolve(nitroRoot, 'dist/runtime/internal/app.mjs'),
      }
    }, environment, root)
  } finally {
    await nuxt.close()
  }
}
