import { currentTrace, enter } from './convex-test-adapter'

type SyntheticCloudflareEvent = {
  context?: {
    cloudflare?: {
      env?: Record<string, unknown>
    }
  }
}

export function createSyntheticCloudflarePlatform() {
  return {
    cloudflare: {
      env: {
        AUDIO_OVERVIEW_WORKFLOW: {
          fetch: (incoming: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(incoming, init),
        },
      },
    },
  }
}

export function attachSyntheticCloudflareBindings(event: unknown) {
  if (!event || typeof event !== 'object') return
  const carrier = event as SyntheticCloudflareEvent
  if (!carrier.context || typeof carrier.context !== 'object') return
  const cloudflare = carrier.context.cloudflare && typeof carrier.context.cloudflare === 'object'
    ? carrier.context.cloudflare
    : (carrier.context.cloudflare = {})
  const env = cloudflare.env && typeof cloudflare.env === 'object'
    ? cloudflare.env
    : (cloudflare.env = {})
  if (env.AUDIO_OVERVIEW_WORKFLOW === undefined) {
    env.AUDIO_OVERVIEW_WORKFLOW = createSyntheticCloudflarePlatform().cloudflare.env.AUDIO_OVERVIEW_WORKFLOW
  }
}

export function markNitroHandler(id: string, handler: (event: unknown) => unknown) {
  if (typeof handler !== 'function') throw new Error(`Nitro registration has no callable handler: ${id}`)
  return async (event: unknown) => {
    enter(id)
    attachSyntheticCloudflareBindings(event)
    try {
      return await handler(event)
    } catch (error) {
      if (error instanceof ReferenceError || error instanceof SyntaxError) currentTrace()?.unsupported.push(`${id}: ${error.message}`)
      throw error
    }
  }
}

export function unsupportedRenderer(): never {
  currentTrace()?.unsupported.push('Nuxt page rendering requires a compiled client and server application')
  throw new Error('Nuxt page rendering is outside the server parity harness')
}
