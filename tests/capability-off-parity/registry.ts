import { basename } from 'node:path'
import { convexTest } from 'convex-test'
import { type FunctionReference, makeFunctionReference } from 'convex/server'
import { convexToJson, type JSONValue } from 'convex/values'
import authComponent from '@convex-dev/better-auth/convex.config'
import authTest from '@convex-dev/better-auth/test'
import app from '../../convex/convex.config'
import crons from '../../convex/crons'
import http from '../../convex/http'
import schema from '../../convex/schema'
import { LEARN_MEASUREMENT_CAPABILITIES } from '../../shared/learn-v2-measurement-storage-manifest'
import { fingerprint } from './compare'
import { markHandler } from './convex-test-adapter'
import type { FunctionKind, RegisteredFunction, Registration } from './model'
import { schemaExport } from './schema'
import type { NitroRegistration } from './nitro-config'

// The same module registry handed to convex-test is used to enumerate handlers.
// Importing modules inspects the Convex registration flags, including wrappers,
// re-exports and generated component adapters.
type Loaders = Record<string, () => Promise<unknown>>
const rootModules = import.meta.glob('../../convex/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}')
const generated = '_generated/'
const extensions = /\.(?:[cm]?[jt]s|[jt]sx)$/u

function loadersForRuntime(modules: Loaders): Loaders {
  return Object.fromEntries(Object.entries(modules).filter(([name]) =>
    name.includes(generated) || (!/^[.#]/u.test(basename(name)) && !/\..+\./u.test(basename(name))
      && !name.endsWith('/schema.ts') && !name.endsWith('/schema.js'))))
}

function nameOf(file: string, component: string) {
  const prefix = component ? './component/' : '../../convex/'
  if (!file.startsWith(prefix)) throw new Error(`Unknown Convex module registry path: ${file}`)
  return file.slice(prefix.length).replace(extensions, '')
}

export function functionId(component: string, path: string) {
  return component ? `component:${component}/${path}` : `convex:${path}`
}

function discoverFunction(value: unknown, source: string, component: string, path: string): RegisteredFunction | undefined {
  if (typeof value !== 'function') return
  const flag = (key: string) => Reflect.get(value, key) === true
  const kinds = (['query', 'mutation', 'action'] as const)
    .filter(kind => flag(`is${kind.charAt(0).toUpperCase()}${kind.slice(1)}`))
  if (!kinds.length && !flag('isPublic') && !flag('isInternal')) return
  if (kinds.length !== 1 || flag('isPublic') === flag('isInternal')) throw new Error(`Unknown Convex registration flags: ${path}`)
  const args = Reflect.get(value, 'exportArgs'), returns = Reflect.get(value, 'exportReturns')
  if (typeof args !== 'function' || typeof returns !== 'function') throw new Error(`Unrecognized Convex validators: ${path}`)
  return {
    id: functionId(component, path), kind: component ? 'component' : 'convex', source, path, component,
    functionKind: kinds[0]!, visibility: flag('isPublic') ? 'public' : 'internal', argsDigest: fingerprint(args()), returnsDigest: fingerprint(returns()),
  }
}

function wrapHttp(router: typeof http) {
  return new Proxy(router, {
    get(target, property, receiver) {
      if (property !== 'lookup') return Reflect.get(target, property, receiver)
      return (...args: Parameters<typeof router.lookup>) => {
        const match = target.lookup(...args)
        if (!match) return match
        const [handler, method, route] = match
        return [markHandler(handler, `convex-http:${method} ${route}`), method, route]
      }
    },
  })
}

async function discoverModules(modules: Loaders, component: string, validators: Map<string, JSONValue>) {
  const registered: RegisteredFunction[] = []
  const measured = await Promise.all(Object.entries(loadersForRuntime(modules)).map(async ([file, load]) => {
    if (file.includes(generated)) return [file, load] as const
    const module = nameOf(file, component)
    const source = component ? `npm:@convex-dev/better-auth/src/${file.slice(2)}` : file.slice('../../'.length)
    const exports = await load() as Record<string, unknown>
    const instrumented = Object.entries(exports).map(([name, value]) => {
      const path = `${module}:${name}`
      const registration = discoverFunction(value, source, component, path)
      if (!registration) {
        return [name, value === http ? wrapHttp(http) : value]
      }
      registered.push(registration)
      validators.set(registration.id, JSON.parse(Reflect.apply(Reflect.get(value as object, 'exportArgs') as () => string, value, [])) as JSONValue)
      return [name, markHandler(value as object, registration.id)]
    })
    return [file, async () => Object.fromEntries(instrumented)] as const
  }))
  return { registered, loaders: Object.fromEntries(measured) }
}

export function reference<Kind extends FunctionKind>(registration: RegisteredFunction) {
  if (!registration.component) return makeFunctionReference<Kind>(registration.path)
  return `function://${registration.component};${registration.path}` as unknown as FunctionReference<Kind>
}

function registrationMap(registrations: Registration[]) {
  const entries = new Map<string, Registration>()
  for (const entry of registrations) {
    if (entries.has(entry.id)) throw new Error(`Duplicate runtime registration ${entry.id}`)
    entries.set(entry.id, entry)
  }
  return entries
}

function productionAuthModules(modules: Loaders): Loaders {
  return Object.fromEntries(Object.entries(modules).filter(([file]) =>
    !/^\.\/component\/(?:testProfiles\/|testTriggerHandlers\.[cm]?[jt]s$)/u.test(file)))
}

export async function discover(nitro: NitroRegistration[], options: { allowActiveCapabilities?: boolean } = {}) {
  if (!options.allowActiveCapabilities && (!Object.keys(LEARN_MEASUREMENT_CAPABILITIES).length ||
    Object.values(LEARN_MEASUREMENT_CAPABILITIES).some(value => value !== false))) {
    throw new Error('Capability-off parity requires every measurement capability to be false')
  }
  const children = Reflect.get(app, '_childComponents') as [string, object, unknown, string | undefined][] | undefined
  if (!children?.length) throw new Error('Missing Convex installed component registry')
  const validators = new Map<string, JSONValue>()
  const installed = await Promise.all(children.map(async ([name, component, , prefix]) => {
    if (component !== authComponent || prefix || Reflect.get(component, '_childComponents')?.length !== 0) {
      throw new Error(`Add a parity adapter for the registered Convex component ${name}`)
    }
    return { name, ...await discoverModules(productionAuthModules(authTest.modules), name, validators) }
  }))
  const root = await discoverModules(rootModules, '', validators)
  const functions = [...root.registered, ...installed.flatMap(component => component.registered)]
  const targets = new Map(functions.map(entry => [entry.id, entry]))
  // Scheduled jobs run without user identity; only internal mutations and
  // actions are valid scheduled targets (runtime scheduling of any other
  // target fails closed in execution.ts).
  const scheduled: Registration[] = functions
    .filter(fn => fn.functionKind !== 'query' && fn.visibility === 'internal')
    .map(fn => ({
      id: `scheduled:${fn.id}`, kind: 'scheduled', target: fn.id, source: fn.source,
    }))
  const cronEntries: Registration[] = Object.entries(crons.crons).map(([name, cron]) => {
    const target = functionId('', cron.name.includes(':') ? cron.name : `${cron.name}:default`)
    const fn = targets.get(target)
    if (!fn || fn.functionKind === 'query') throw new Error(`Unresolved cron target: ${name} -> ${target}`)
    if (!Array.isArray(cron.args) || cron.args.length !== 1) throw new Error(`Unsupported arguments for cron ${name}`)
    return {
      id: `cron:${name}`, kind: 'cron', source: 'convex/crons.ts', target,
      args: cron.args, schedule: convexToJson(cron.schedule),
    }
  })
  const routes: Registration[] = http.getRoutes().map(([route, method]) => ({
    kind: 'convex-http', id: `convex-http:${method} ${route}`, source: 'convex/http.ts', route, method,
  }))
  for (const group of [root.registered, cronEntries, routes, nitro, scheduled, ...installed.map(component => component.registered)]) {
    if (!group.length) throw new Error('A runtime registry unexpectedly has no entries')
  }
  const entries = registrationMap([...functions, ...scheduled, ...cronEntries, ...routes, ...nitro])
  const schemas = Object.fromEntries([
    ['', schemaExport(schema)],
    ...installed.map(component => [component.name, schemaExport(authTest.schema)]),
  ])
  return {
    entries, schemas, http, nitro, validators,
    backend(probe?: Record<string, unknown>) {
      const modules = probe ? { ...root.loaders, '../../convex/parityProbe.ts': async () => probe } : root.loaders
      const t = convexTest({ schema, modules, transactionLimits: true })
      for (const component of installed) t.registerComponent(component.name, authTest.schema, component.loaders)
      return t
    },
  }
}
